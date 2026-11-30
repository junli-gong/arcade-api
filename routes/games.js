import {
  createRandomBoard,
  isValidShot,
  updateBoard,
  isGameComplete
} from '@junli-gong/arcade-core';
import { RequestError, coordinates, gameId, readFields } from '../lib/input.js';
import { gameView, summary } from '../lib/game-view.js';
import { requireUser } from './auth.js';

export function registerGames(app, db) {
  const games = db.collection('games');

  async function loadGame(c) {
    const game = await games.findOne({ _id: gameId(c) });
    if (!game) throw new RequestError(404, 'Game not found.');
    return game;
  }

  async function change(game, changes) {
    const updated = await games.findOneAndUpdate(
      { _id: game._id, revision: game.revision },
      { $set: { ...changes, updatedAt: new Date() }, $inc: { revision: 1 } },
      { returnDocument: 'after', includeResultMetadata: false }
    );
    if (!updated) throw new RequestError(409, 'The game changed. Refresh to see the latest turn.');
    return updated;
  }

  app.get('/api/games', async (c) => {
    const userId = c.get('user')?.id;
    const visible = [{ status: { $in: ['waiting', 'finished'] } }];
    if (userId) visible.push({ 'players.id': userId });
    const records = await games
      .find({ $or: visible }, { projection: { boards: 0 } })
      .sort({ updatedAt: -1 })
      .toArray();
    const items = records.map((game) => summary(game, userId));
    return c.json(
      {
        waiting: items.filter((game) => game.status === 'waiting'),
        mine: items.filter((game) => game.you !== null),
        finished: items.filter((game) => game.status === 'finished')
      },
      200
    );
  });

  app.post('/api/games', async (c) => {
    const user = requireUser(c);
    await readFields(c, []);
    const now = new Date();
    const game = {
      players: [user],
      boards: [createRandomBoard(), createRandomBoard()],
      status: 'waiting',
      turn: null,
      winner: null,
      lastShot: null,
      revision: 0,
      createdAt: now,
      updatedAt: now
    };
    const { insertedId } = await games.insertOne(game);
    return c.json({ game: gameView({ ...game, _id: insertedId }, user.id) }, 201);
  });

  app.get('/api/games/:id', async (c) => {
    const game = await loadGame(c);
    const user = c.get('user');
    if (!user && game.status !== 'finished')
      throw new RequestError(401, 'Log in to view this game.');
    if (game.status === 'active' && !game.players.some((p) => p.id === user?.id)) {
      throw new RequestError(403, 'Only the players can view a game in progress.');
    }
    return c.json({ game: gameView(game, user?.id) }, 200);
  });

  app.post('/api/games/:id/players', async (c) => {
    const user = requireUser(c);
    await readFields(c, []);
    const game = await loadGame(c);
    if (game.status !== 'waiting' || game.players.some((p) => p.id === user.id)) {
      throw new RequestError(409, 'You cannot join this game.');
    }
    const updated = await change(game, {
      players: [...game.players, user],
      status: 'active',
      turn: 0
    });
    return c.json({ game: gameView(updated, user.id) }, 201);
  });

  app.post('/api/games/:id/shots', async (c) => {
    const user = requireUser(c);
    const { x, y } = coordinates(await readFields(c, ['x', 'y']));
    const game = await loadGame(c);
    const seat = game.players.findIndex((p) => p.id === user.id);
    if (seat < 0) throw new RequestError(403, 'Only the players can take a turn.');
    if (game.status !== 'active' || game.turn !== seat)
      throw new RequestError(409, 'It is not your turn.');
    const target = 1 - seat;
    const before = game.boards[target];
    if (!isValidShot(before, x, y)) throw new RequestError(409, 'That square was already tried.');
    const board = updateBoard(before, x, y);
    const result = board.shots[y][x];
    const ship = board.ships.find((s) => s.cells.some((p) => p.x === x && p.y === y));
    const sunk =
      ship && ship.cells.every((p) => board.shots[p.y][p.x] === 'hit') ? ship.name : null;
    const gameOver = isGameComplete(board);
    const boards = game.boards.slice();
    boards[target] = board;
    const lastShot = { by: seat, x, y, result, sunk };
    const updated = await change(game, {
      boards,
      lastShot,
      status: gameOver ? 'finished' : 'active',
      turn: gameOver ? null : target,
      winner: gameOver ? seat : null
    });
    return c.json({ result, sunk, gameOver, game: gameView(updated, user.id) }, 201);
  });
}
