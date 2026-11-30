import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { createApp } from '../app.js';
import { ensureIndexes } from '../db.js';

let mongo, client, db, app;
before(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: '8.0.16' } });
  client = await MongoClient.connect(mongo.getUri());
  db = client.db('arcade_integration');
  await ensureIndexes(db);
  app = createApp(db);
});
after(async () => {
  await client?.close();
  await mongo?.stop();
});

async function request(path, method = 'GET', token, body) {
  const headers = {};
  if (token) headers.authorization = 'Bearer ' + token;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await app.request('/api' + path, {
    method,
    headers,
    body: JSON.stringify(body)
  });
  assert.match(response.headers.get('cache-control'), /no-store/);
  return { status: response.status, data: await response.json() };
}

async function account(name) {
  const email = name + '@example.test',
    password = randomBytes(16).toString('hex');
  const signup = await request('/auth/signup', 'POST', null, { username: name, email, password });
  assert.equal(signup.status, 201);
  const login = await request('/auth/login', 'POST', null, { email, password });
  assert.equal(login.status, 200);
  return { email, password, ...login.data };
}

test('Mongo enforces unique normalized accounts; session revocation and expiry reject old logins', async () => {
  const a = await account('Harbor');
  assert.deepEqual(Object.keys(a.user).sort(), ['id', 'username']);
  const row = await db.collection('users').findOne({ email: a.email.toLowerCase() });
  assert.ok(await bcrypt.compare(a.password, row.passwordHash));
  assert.equal(row.password, undefined);
  assert.equal(
    (
      await request('/auth/signup', 'POST', null, {
        email: a.email.toUpperCase(),
        username: 'Skipper',
        password: a.password
      })
    ).status,
    409
  );
  assert.equal(
    (
      await request('/auth/signup', 'POST', null, {
        email: 'other@example.test',
        username: 'harbor',
        password: a.password
      })
    ).status,
    409
  );
  assert.equal(
    (await request('/auth/login', 'POST', null, { email: a.email, password: 'wrong' })).status,
    401
  );
  assert.equal((await request('/auth/me', 'GET', a.token)).data.user.username, 'Harbor');
  assert.equal((await request('/auth/logout', 'POST', a.token)).status, 200);
  assert.equal((await request('/auth/me', 'GET', a.token)).status, 401);
  const second = await request('/auth/login', 'POST', null, {
    email: a.email,
    password: a.password
  });
  await db
    .collection('sessions')
    .updateOne({ userId: row._id }, { $set: { expiresAt: new Date(0) } });
  assert.equal((await request('/auth/me', 'GET', second.data.token)).status, 401);
});

test('requests validate body, coordinates, IDs, session and resource existence', async () => {
  assert.equal((await request('/auth/me')).status, 401);
  assert.equal((await request('/games', 'POST')).status, 401);
  assert.equal((await request('/games/no-game-id')).status, 400);
  assert.equal((await request('/games/' + new ObjectId())).status, 404);
  assert.equal((await request('/games?extra=true')).status, 400);
  assert.equal((await request('/unknown')).status, 404);
  assert.equal((await request('/auth/signup', 'POST', null, { email: 5 })).status, 400);
  const a = await account('Input');
  assert.equal((await request('/games', 'POST', a.token, { status: 'finished' })).status, 400);
  assert.equal(
    (await request('/games/' + new ObjectId() + '/shots', 'POST', a.token, { x: 10, y: 1 })).status,
    400
  );
});

function assertHidden(view, boardIndex) {
  for (const ship of view.boards[boardIndex].ships) {
    if (ship.sunk)
      assert.ok(ship.cells.every(({ x, y }) => view.boards[boardIndex].shots[y][x] === 'hit'));
    else assert.equal(Object.hasOwn(ship, 'cells'), false);
  }
  assert.equal(JSON.stringify(view).includes('passwordHash'), false);
  assert.equal(JSON.stringify(view).includes('@example.test'), false);
}

test('two players play through sinking and victory; guest and spectator views hide all afloat ships', async () => {
  const [a, b, outsider] = await Promise.all(['North', 'South', 'Observer'].map(account));
  const created = await request('/games', 'POST', a.token);
  assert.equal(created.status, 201);
  const path = '/games/' + created.data.game.id;
  assert.equal(created.data.game.boards.length, 1);
  assert.equal((await request(path)).status, 401);
  assert.deepEqual((await request(path, 'GET', outsider.token)).data.game.boards, []);
  assert.equal((await request(path + '/players', 'POST', a.token)).status, 409);
  assert.equal((await request(path + '/shots', 'POST', a.token, { x: 0, y: 0 })).status, 409);
  const joins = await Promise.all([b, b].map((p) => request(path + '/players', 'POST', p.token)));
  assert.deepEqual(joins.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, 'GET', outsider.token)).status, 403);
  assert.equal(
    (await request(path + '/shots', 'POST', outsider.token, { x: 0, y: 0 })).status,
    403
  );
  assert.equal((await request('/games', 'GET', outsider.token)).data.mine.length, 0);
  assert.ok(
    (await request('/games', 'GET', a.token)).data.mine.some((g) => g.id === created.data.game.id)
  );
  assert.equal((await request(path + '/shots', 'POST', b.token, { x: 0, y: 0 })).status, 409);
  const av = (await request(path, 'GET', a.token)).data.game,
    bv = (await request(path, 'GET', b.token)).data.game;
  assertHidden(av, 1);
  assertHidden(bv, 0);
  const targets = bv.boards[1].ships.flatMap((s) => s.cells);
  const occupied = new Set(
    av.boards[0].ships.flatMap((s) => s.cells).map(({ x, y }) => y * 10 + x)
  );
  const misses = Array.from({ length: 100 }, (_, n) => n).filter((n) => !occupied.has(n));
  let sunk = 0;
  for (const [i, cell] of targets.entries()) {
    if (i === 1)
      assert.equal((await request(path + '/shots', 'POST', a.token, targets[0])).status, 409);
    let shot;
    if (i === 0) {
      const race = await Promise.all(
        [1, 2].map(() => request(path + '/shots', 'POST', a.token, cell))
      );
      assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
      shot = race.find((r) => r.status === 201);
    } else shot = await request(path + '/shots', 'POST', a.token, cell);
    assert.equal(shot.status, 201);
    assert.equal(shot.data.result, 'hit');
    if (shot.data.sunk) sunk++;
    assertHidden(shot.data.game, 1);
    assert.equal(shot.data.gameOver, i === targets.length - 1);
    if (!shot.data.gameOver) {
      const n = misses[i];
      const reply = await request(path + '/shots', 'POST', b.token, {
        x: n % 10,
        y: Math.floor(n / 10)
      });
      assert.equal(reply.status, 201);
      assert.equal(reply.data.result, 'miss');
      assertHidden(reply.data.game, 0);
    }
  }
  assert.equal(sunk, 5);
  const finished = await request(path);
  assert.equal(finished.status, 200);
  assert.equal(finished.data.game.winner, 0);
  assert.equal(finished.data.game.turn, null);
  assertHidden(finished.data.game, 0);
  assertHidden(finished.data.game, 1);
  assert.equal((await request(path + '/shots', 'POST', a.token, { x: 0, y: 0 })).status, 409);
  const lobby = (await request('/games')).data;
  assert.ok(lobby.finished.some((g) => g.id === created.data.game.id));
  assert.equal(Object.hasOwn(lobby.finished[0], 'boards'), false);
});
