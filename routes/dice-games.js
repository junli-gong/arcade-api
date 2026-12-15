import { ObjectId } from 'mongodb';
import { RequestError, gameId, readFields } from '../lib/input.js';
import { diceSummary } from '../lib/dice-view.js';
import { requireUser } from './auth.js';

export function registerDiceGames(app, db, rooms) {
  const games = db.collection('diceGames');

  app.get('/api/dice-games', async (c) => {
    const userId = c.get('user')?.id;
    const visible = [{ status: { $in: ['waiting', 'finished'] } }];
    if (userId) visible.push({ 'players.userId': userId });
    const records = await games.find({ $or: visible }).sort({ updatedAt: -1 }).limit(100).toArray();
    const items = records.map(diceSummary);
    return c.json({
      waiting: items.filter((game) => game.status === 'waiting'),
      mine: items.filter((game) => game.players.some((player) => player.userId === userId)),
      finished: items.filter((game) => game.status === 'finished')
    }, 200);
  });

  app.post('/api/dice-games', async (c) => {
    const user = requireUser(c);
    await readFields(c, []);
    const now = new Date();
    const game = {
      hostId: user.id,
      players: [{ userId: user.id, username: user.username, dice: [], forfeited: false }],
      status: 'waiting',
      round: 0,
      turn: null,
      bid: null,
      lastReveal: null,
      graceDeadline: null,
      winnerId: null,
      revision: 0,
      createdAt: now,
      updatedAt: now,
      finishedAt: null
    };
    const { insertedId } = await games.insertOne(game);
    return c.json({ game: diceSummary({ ...game, _id: insertedId }) }, 201);
  });

  app.get('/api/dice-games/:id', async (c) => {
    const game = await games.findOne({ _id: gameId(c) });
    if (!game) throw new RequestError(404, 'Room not found.');
    return c.json({ game: diceSummary(game) }, 200);
  });

  app.post('/api/dice-games/:id/players', async (c) => {
    const user = requireUser(c);
    await readFields(c, []);
    const id = gameId(c);
    const current = await games.findOne({ _id: id });
    if (!current) throw new RequestError(404, 'Room not found.');
    if (current.players.some((player) => player.userId === user.id)) {
      return c.json({ game: diceSummary(current) }, 200);
    }
    if (current.status !== 'waiting' || current.players.length >= 6) {
      throw new RequestError(409, 'This room has started or is full.');
    }
    const updated = await games.findOneAndUpdate(
      {
        _id: id,
        status: 'waiting',
        'players.userId': { $ne: user.id },
        'players.5': { $exists: false },
        revision: current.revision
      },
      {
        $push: { players: { userId: user.id, username: user.username, dice: [], forfeited: false } },
        $inc: { revision: 1 },
        $set: { updatedAt: new Date() }
      },
      { returnDocument: 'after', includeResultMetadata: false }
    );
    if (!updated) throw new RequestError(409, 'The room changed. Refresh and try again.');
    await rooms?.refresh(id.toHexString());
    return c.json({ game: diceSummary(updated) }, 201);
  });

  app.get('/api/high-scores', async (c) => {
    const winners = await games.aggregate([
      { $match: { status: 'finished', winnerId: { $type: 'string' } } },
      { $group: { _id: '$winnerId', wins: { $sum: 1 } } },
      { $sort: { wins: -1, _id: 1 } },
      { $limit: 50 }
    ]).toArray();
    const ids = winners.filter((item) => ObjectId.isValid(item._id))
      .map((item) => new ObjectId(item._id));
    const users = await db.collection('users').find({ _id: { $in: ids } },
      { projection: { username: 1 } }).toArray();
    const names = new Map(users.map((user) => [user._id.toHexString(), user.username]));
    return c.json({ players: winners.map((item) => ({
      userId: item._id,
      username: names.get(item._id) ?? 'Former player',
      wins: item.wins
    })) }, 200);
  });
}
