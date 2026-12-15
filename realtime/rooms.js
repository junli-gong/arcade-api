import { ObjectId } from 'mongodb';
import { startGame, placeBid, challenge, forfeit } from '@junli-gong/arcade-core';
import { diceView } from '../lib/dice-view.js';

export function createRooms(db, { random = Math.random, graceMs = 30_000 } = {}) {
  const games = db.collection('diceGames');
  const rooms = new Map();
  const loading = new Map();

  const send = (conn, type, payload) => {
    if (conn.ws.readyState === 1) conn.ws.send(JSON.stringify({ type, payload }));
  };
  const online = (room) => new Set([...room.conns].map((conn) => conn.user.id));

  function broadcastState(room) {
    const present = online(room);
    for (const conn of room.conns) {
      send(conn, 'state', diceView(room.state, conn.user.id, present));
    }
  }

  function broadcastEvent(room, payload) {
    for (const conn of room.conns) send(conn, 'event', payload);
  }

  function enqueue(room, task) {
    const running = room.queue.then(task);
    room.queue = running.catch(() => {});
    return running;
  }

  async function getRoom(gameId) {
    if (rooms.has(gameId)) return rooms.get(gameId);
    if (loading.has(gameId)) return loading.get(gameId);
    const pending = games.findOne({ _id: new ObjectId(gameId) }).then((state) => {
      if (!state) return null;
      const room = { state, conns: new Set(), queue: Promise.resolve(), timer: null };
      rooms.set(gameId, room);
      return room;
    });
    loading.set(gameId, pending);
    try {
      return await pending;
    } finally {
      loading.delete(gameId);
    }
  }

  async function commit(room, next) {
    const now = new Date();
    const updated = await games.findOneAndUpdate(
      { _id: room.state._id, revision: room.state.revision },
      {
        $set: {
          players: next.players,
          status: next.status,
          round: next.round,
          turn: next.turn,
          bid: next.bid,
          lastReveal: next.lastReveal,
          graceDeadline: next.graceDeadline,
          winnerId: next.winnerId,
          updatedAt: now,
          finishedAt: next.status === 'finished' ? now : null
        },
        $inc: { revision: 1 }
      },
      { returnDocument: 'after', includeResultMetadata: false }
    );
    if (!updated) {
      room.state = await games.findOne({ _id: room.state._id });
      broadcastState(room);
      throw new Error('The room changed. Refresh and try again.');
    }
    room.state = updated;
    broadcastState(room);
  }

  function clearTimer(room) {
    if (room.timer) clearTimeout(room.timer);
    room.timer = null;
  }

  function cleanIdle(gameId, room) {
    if (!room.conns.size && !room.timer) rooms.delete(gameId);
  }

  async function reconcile(gameId, room) {
    clearTimer(room);
    const state = room.state;
    if (state.status !== 'active') {
      cleanIdle(gameId, room);
      return;
    }
    const current = state.players[state.turn];
    const present = online(room);
    const deadline = state.graceDeadline && new Date(state.graceDeadline).getTime();

    if (deadline && deadline <= Date.now()) {
      await commit(room, forfeit(state, state.turn, random));
      broadcastEvent(room, { kind: 'forfeit', username: current.username });
      if (room.state.status === 'finished') {
        broadcastEvent(room, { kind: 'gameOver', winnerId: room.state.winnerId });
      }
      return reconcile(gameId, room);
    }
    if (present.has(current.userId)) {
      if (deadline) await commit(room, { ...state, graceDeadline: null });
      cleanIdle(gameId, room);
      return;
    }
    const expiresAt = deadline || Date.now() + graceMs;
    if (!deadline) await commit(room, { ...state, graceDeadline: new Date(expiresAt) });
    room.timer = setTimeout(() => {
      void enqueue(room, () => reconcile(gameId, room)).catch((error) => {
        console.error('Could not expire a disconnected player:', error.name);
      });
    }, Math.max(0, expiresAt - Date.now()));
    room.timer.unref?.();
  }

  async function join(conn, gameId) {
    const room = await getRoom(gameId);
    if (!room) throw new Error('Room not found.');
    if (!room.state.players.some((player) => player.userId === conn.user.id)) {
      throw new Error('Only room members can connect.');
    }
    if (conn.gameId && conn.gameId !== gameId) leave(conn);
    conn.gameId = gameId;
    room.conns.add(conn);
    await enqueue(room, async () => {
      await reconcile(gameId, room);
      broadcastState(room);
    });
  }

  function leave(conn) {
    const gameId = conn.gameId;
    if (!gameId) return;
    const room = rooms.get(gameId);
    conn.gameId = null;
    if (!room) return;
    room.conns.delete(conn);
    broadcastState(room);
    void enqueue(room, () => reconcile(gameId, room)).catch((error) => {
      console.error('Could not update room presence:', error.name);
    });
  }

  async function action(conn, message) {
    const gameId = conn.gameId;
    const room = gameId && rooms.get(gameId);
    if (!room) throw new Error('Join a room first.');
    await enqueue(room, async () => {
      const state = room.state;
      const seat = state.players.findIndex((player) => player.userId === conn.user.id);
      if (seat < 0) throw new Error('Only room members can play.');
      let next;
      let event;
      if (message.type === 'start') {
        if (state.status !== 'waiting' || state.players.length < 3 || online(room).size < 3) {
          throw new Error('At least three members must be online to start.');
        }
        next = { ...state, ...startGame(state.players, random) };
        event = { kind: 'start', username: conn.user.username };
      } else if (message.type === 'bid') {
        next = placeBid(state, seat, message.payload);
        event = { kind: 'bid', username: conn.user.username, bid: next.bid };
      } else if (message.type === 'challenge') {
        const outcome = challenge(state, seat, random);
        next = outcome.state;
        event = { kind: 'reveal', ...outcome.reveal };
      } else {
        throw new Error('Unknown room action.');
      }
      await commit(room, next);
      broadcastEvent(room, event);
      if (room.state.status === 'finished') {
        broadcastEvent(room, { kind: 'gameOver', winnerId: room.state.winnerId });
      }
      await reconcile(gameId, room);
    });
  }

  async function refresh(gameId) {
    const room = rooms.get(gameId);
    if (!room) return;
    await enqueue(room, async () => {
      room.state = await games.findOne({ _id: room.state._id });
      broadcastState(room);
      await reconcile(gameId, room);
    });
  }

  function close() {
    for (const room of rooms.values()) clearTimer(room);
    rooms.clear();
  }

  return { join, leave, action, refresh, close, send };
}
