import { parseMessage } from './messages.js';

export function socketEvents(rooms, tickets, { authTimeoutMs = 5000 } = {}) {
  let conn;
  let authTimer;
  let heartbeat;
  let missedPongs = 0;

  async function handle(data) {
    const message = parseMessage(data);
    if (!message) {
      if (!conn.user) conn.ws.close(4001, 'Invalid authentication');
      else rooms.send(conn, 'error', { code: 'BAD_MESSAGE', message: 'Invalid message.' });
      return;
    }
    if (!conn.user) {
      if (message.type !== 'auth') {
        conn.ws.close(4001, 'Authenticate first');
        return;
      }
      const user = await tickets.consume(message.payload.ticket);
      if (!user) {
        conn.ws.close(4001, 'Invalid ticket');
        return;
      }
      conn.user = user;
      clearTimeout(authTimer);
      rooms.send(conn, 'ready', { user });
      return;
    }
    if (message.type === 'auth') {
      rooms.send(conn, 'error', { code: 'BAD_MESSAGE', message: 'Already authenticated.' });
      return;
    }
    try {
      if (message.type === 'join') await rooms.join(conn, message.payload.gameId);
      else await rooms.action(conn, message);
    } catch (error) {
      rooms.send(conn, 'error', { code: 'INVALID_ACTION', message: error.message });
    }
  }

  function cleanup() {
    clearTimeout(authTimer);
    clearInterval(heartbeat);
    if (conn) rooms.leave(conn);
  }

  return {
    onOpen(_event, ws) {
      conn = { ws, user: null, gameId: null, queue: Promise.resolve() };
      authTimer = setTimeout(() => ws.close(4008, 'Authentication timeout'), authTimeoutMs);
      authTimer.unref?.();
      ws.raw.on('pong', () => { missedPongs = 0; });
      heartbeat = setInterval(() => {
        if (ws.readyState !== 1) return;
        if (missedPongs >= 2) {
          ws.close(4000, 'Connection lost');
          return;
        }
        missedPongs += 1;
        ws.raw.ping();
      }, 25_000);
      heartbeat.unref?.();
    },
    onMessage(event) {
      if (!conn) return;
      const running = conn.queue.then(() => handle(event.data));
      conn.queue = running.catch((error) => {
        if (conn.ws.readyState === 1) {
          rooms.send(conn, 'error', { code: 'SERVER_ERROR', message: 'Try again.' });
        }
        console.error('Socket message failed:', error.name);
      });
    },
    onClose: cleanup,
    onError: cleanup
  };
}
