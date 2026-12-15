import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { WebSocket, WebSocketServer } from 'ws';
import { sign } from 'hono/jwt';
import { createApp } from '../app.js';
import { ensureIndexes } from '../db.js';

let mongo, client, db, app, server, wss, port;
const sockets = [];
const ticketSecret = 'test-secret-with-enough-entropy-for-local-use';

async function githubFetch(url, options) {
  const json = (value) => new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json' }
  });
  if (url.includes('access_token')) {
    const { code } = JSON.parse(options.body);
    return json({ access_token: `test-${code}` });
  }
  const token = options.headers.authorization.slice('Bearer test-'.length);
  if (url.endsWith('/user')) return json({
    id: token === 'linked-code' ? 101 : token === 'new-user-code' ? 103 : 102,
    login: 'OAuthLink'
  });
  if (url.endsWith('/user/emails')) return json([{
    email: token === 'linked-code' ? 'oauthlink@example.test' :
      token === 'new-user-code' ? 'newgithub@example.test' : 'unverified@example.test',
    primary: true,
    verified: token !== 'unverified-code'
  }]);
  throw new Error(`Unexpected GitHub URL: ${url}`);
}

before(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: '8.0.16' } });
  client = await MongoClient.connect(mongo.getUri());
  db = client.db('realtime_integration');
  await ensureIndexes(db);
  app = createApp(db, {
    ticketSecret,
    siteOrigin: 'http://127.0.0.1:5174',
    random: () => 0.5,
    graceMs: 400,
    authTimeoutMs: 50,
    githubClientId: 'local-client',
    githubClientSecret: 'local-secret',
    githubRedirectUri: 'http://127.0.0.1:5174/login/github/callback',
    githubFetch
  });
  wss = new WebSocketServer({ noServer: true });
  server = serve({
    fetch: app.fetch,
    websocket: { server: wss },
    hostname: '127.0.0.1',
    port: 0
  });
  if (!server.listening) await once(server, 'listening');
  port = server.address().port;
});

after(async () => {
  for (const socket of sockets) socket.terminate();
  app?.realtime.close();
  await new Promise((resolve) => server?.close(resolve));
  await client?.close();
  await mongo?.stop();
});

async function request(path, method = 'GET', token, body) {
  const headers = {};
  if (token) headers.authorization = 'Bearer ' + token;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await app.request('/api' + path, {
    method, headers, body: JSON.stringify(body)
  });
  return { status: response.status, data: await response.json() };
}

async function account(name) {
  const email = name.toLowerCase() + '@example.test';
  const password = randomBytes(16).toString('hex');
  assert.equal((await request('/auth/signup', 'POST', null, {
    username: name, email, password
  })).status, 201);
  return { ...(await request('/auth/login', 'POST', null, { email, password })).data, email, password };
}

function connect() {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
    headers: { origin: 'http://127.0.0.1:5174' }
  });
  sockets.push(socket);
  const messages = [];
  const waiters = [];
  socket.on('close', (code, reason) => {
    for (const waiter of waiters.splice(0)) {
      waiter.reject(new Error(`Socket closed ${code}: ${String(reason)}`));
    }
  });
  socket.on('message', (data) => {
    const message = JSON.parse(String(data));
    const index = waiters.findIndex((waiter) => waiter.type === message.type);
    if (index < 0) messages.push(message);
    else waiters.splice(index, 1)[0].resolve(message.payload);
  });
  const take = (type) => {
    const index = messages.findIndex((message) => message.type === type);
    if (index >= 0) return Promise.resolve(messages.splice(index, 1)[0].payload);
    return new Promise((resolve, reject) => {
      const waiter = { type, resolve, reject };
      waiters.push(waiter);
      setTimeout(() => {
        const position = waiters.indexOf(waiter);
        if (position >= 0) {
          waiters.splice(position, 1);
          reject(new Error(`Timed out waiting for ${type}`));
        }
      }, 3000).unref();
    });
  };
  return { socket, take, send: (type, payload) => socket.send(JSON.stringify({ type, payload })) };
}

async function join(user, gameId) {
  const issued = await request('/auth/tickets', 'POST', user.token);
  assert.equal(issued.status, 201);
  const peer = connect();
  await once(peer.socket, 'open');
  peer.send('auth', { ticket: issued.data.ticket });
  assert.equal((await peer.take('ready')).user.id, user.user.id);
  peer.send('join', { gameId });
  peer.initial = await peer.take('state');
  return peer;
}

async function takeUntil(peer, type, predicate) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const payload = await peer.take(type);
    if (predicate(payload)) return payload;
  }
  throw new Error(`Did not receive the expected ${type}`);
}

test('three players receive private dice, turns, reveals and a reconnect', async () => {
  const users = await Promise.all(['Alpha', 'Bravo', 'Charlie', 'Delta'].map(account));
  const created = await request('/dice-games', 'POST', users[0].token);
  assert.equal(created.status, 201);
  const id = created.data.game.id;
  assert.equal((await request(`/dice-games/${id}/players`, 'POST', users[1].token)).status, 201);
  assert.equal((await request(`/dice-games/${id}/players`, 'POST', users[2].token)).status, 201);
  const peers = await Promise.all(users.slice(0, 3).map((user) => join(user, id)));
  peers[0].send('start', {});
  const started = await Promise.all(peers.map((peer) =>
    takeUntil(peer, 'state', (state) => state.status === 'active')));
  for (let seat = 0; seat < 3; seat += 1) {
    assert.equal(started[seat].yourSeat, seat);
    assert.equal(started[seat].yourDice.length, 5);
    assert.equal(started[seat].players.every((player) => !Object.hasOwn(player, 'dice')), true);
  }
  assert.equal((await request(`/dice-games/${id}/players`, 'POST', users[3].token)).status, 409);
  peers[2].send('bid', { quantity: 1, face: 4 });
  assert.match((await peers[2].take('error')).message, /turn/i);
  peers[0].send('bid', { quantity: 1, face: 4 });
  assert.equal((await takeUntil(peers[1], 'state', (state) => state.bid?.face === 4)).turn, 1);
  peers[1].send('challenge', {});
  const reveal = await peers[0].take('event');
  assert.equal(reveal.kind, 'start');
  const bidEvent = await peers[0].take('event');
  assert.equal(bidEvent.kind, 'bid');
  const challengeEvent = await peers[0].take('event');
  assert.equal(challengeEvent.kind, 'reveal');
  assert.equal(challengeEvent.players.length, 3);
  peers[2].socket.close();
  const offline = await takeUntil(peers[0], 'state', (state) => !state.players[2].online);
  assert.equal(offline.players[2].online, false);
  const rejoined = await join(users[2], id);
  const restored = rejoined.initial;
  assert.equal(restored.yourSeat, 2);
  assert.equal(restored.yourDice.length, 5);
});

test('tickets expire, cannot be replayed, and require timely authentication', async () => {
  const user = await account('TicketUser');
  const issued = await request('/auth/tickets', 'POST', user.token);
  assert.equal(issued.status, 201);
  const first = connect();
  await once(first.socket, 'open');
  first.send('auth', { ticket: issued.data.ticket });
  assert.equal((await first.take('ready')).user.id, user.user.id);

  const replay = connect();
  await once(replay.socket, 'open');
  const replayClosed = once(replay.socket, 'close');
  replay.send('auth', { ticket: issued.data.ticket });
  assert.equal((await replayClosed)[0], 4001);

  const parallelTicket = (await request('/auth/tickets', 'POST', user.token)).data.ticket;
  const parallel = [connect(), connect()];
  await Promise.all(parallel.map((peer) => once(peer.socket, 'open')));
  const outcomes = parallel.map((peer) => new Promise((resolve) => {
    peer.socket.once('message', (data) => resolve(JSON.parse(String(data)).type));
    peer.socket.once('close', (code) => resolve(`close:${code}`));
  }));
  for (const peer of parallel) peer.send('auth', { ticket: parallelTicket });
  assert.deepEqual((await Promise.all(outcomes)).sort(), ['close:4001', 'ready']);

  const session = await db.collection('sessions').findOne({ userId: new ObjectId(user.user.id) });
  const expiredTicket = await sign({
    sub: user.user.id,
    username: user.user.username,
    sid: session._id,
    jti: 'expired-ticket',
    exp: Math.floor(Date.now() / 1000) - 1
  }, ticketSecret);
  const expired = connect();
  await once(expired.socket, 'open');
  const expiredClosed = once(expired.socket, 'close');
  expired.send('auth', { ticket: expiredTicket });
  assert.equal((await expiredClosed)[0], 4001);

  const unauthenticated = connect();
  await once(unauthenticated.socket, 'open');
  assert.equal((await once(unauthenticated.socket, 'close'))[0], 4008);
});

test('a disconnected turn forfeits while a second room stays independent', async () => {
  const users = await Promise.all(['Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliet'].map(account));
  const firstId = (await request('/dice-games', 'POST', users[0].token)).data.game.id;
  const secondId = (await request('/dice-games', 'POST', users[3].token)).data.game.id;
  for (const [id, first, second] of [[firstId, 1, 2], [secondId, 4, 5]]) {
    assert.equal((await request(`/dice-games/${id}/players`, 'POST', users[first].token)).status, 201);
    assert.equal((await request(`/dice-games/${id}/players`, 'POST', users[second].token)).status, 201);
  }
  const firstPeers = await Promise.all(users.slice(0, 3).map((user) => join(user, firstId)));
  const secondPeers = await Promise.all(users.slice(3).map((user) => join(user, secondId)));
  firstPeers[0].send('start', {});
  secondPeers[0].send('start', {});
  await Promise.all([...firstPeers, ...secondPeers].map((peer) =>
    takeUntil(peer, 'state', (state) => state.status === 'active')));
  firstPeers[1].send('bid', { quantity: 1, face: 2, winnerId: users[1].user.id });
  assert.equal((await firstPeers[1].take('error')).code, 'BAD_MESSAGE');
  firstPeers[2].send('gameOver', { winnerId: users[2].user.id });
  assert.equal((await firstPeers[2].take('error')).code, 'BAD_MESSAGE');
  firstPeers[0].socket.close();
  const offline = await takeUntil(firstPeers[1], 'state', (state) =>
    state.players[0].online === false && state.graceDeadline);
  assert.equal(offline.players[0].diceCount, 5);
  const forfeited = await takeUntil(firstPeers[1], 'state', (state) => state.players[0].forfeited);
  assert.equal(forfeited.players[0].diceCount, 0);
  assert.equal(forfeited.turn, 1);
  assert.equal(forfeited.round, 2);
  const untouched = (await request(`/dice-games/${secondId}`)).data.game;
  assert.equal(untouched.status, 'active');
  assert.equal(untouched.round, 1);
  assert.equal(untouched.players[0].diceCount, 5);
  assert.equal(secondPeers[0].initial.id, secondId);

  firstPeers[1].socket.close();
  const finished = await takeUntil(firstPeers[2], 'state', (state) => state.status === 'finished');
  assert.equal(finished.winnerId, users[2].user.id);
  assert.equal(finished.players[1].forfeited, true);
  const persisted = (await request(`/dice-games/${firstId}`)).data.game;
  assert.equal(persisted.status, 'finished');
  assert.equal(persisted.winnerId, users[2].user.id);
  const scores = (await request('/high-scores')).data.players;
  assert.ok(scores.some((player) => player.userId === users[2].user.id && player.wins === 1));
});

test('GitHub OAuth links only a verified primary email to an existing password user', async () => {
  const passwordUser = await account('OAuthLink');
  const existing = await db.collection('users').findOne({ email: 'oauthlink@example.test' });
  assert.equal(passwordUser.user.id, existing._id.toHexString());
  const linked = await request('/auth/github', 'POST', null, {
    code: 'linked-code',
    redirectUri: 'http://127.0.0.1:5174/login/github/callback'
  });
  assert.equal(linked.status, 200);
  assert.equal(linked.data.user.id, existing._id.toHexString());
  assert.equal((await request('/auth/tickets', 'POST', linked.data.token)).status, 201);
  assert.equal((await db.collection('users').findOne({ _id: existing._id })).githubId, '101');
  assert.equal((await request('/auth/login', 'POST', null, {
    email: passwordUser.email,
    password: passwordUser.password
  })).data.user.id, existing._id.toHexString());
  assert.equal((await request('/auth/github', 'POST', null, {
    code: 'linked-code', redirectUri: 'http://wrong.example/callback'
  })).status, 400);
  assert.equal((await request('/auth/github', 'POST', null, {
    code: 'unverified-code',
    redirectUri: 'http://127.0.0.1:5174/login/github/callback'
  })).status, 403);

  const newcomer = await request('/auth/github', 'POST', null, {
    code: 'new-user-code',
    redirectUri: 'http://127.0.0.1:5174/login/github/callback'
  });
  assert.equal(newcomer.status, 200);
  assert.equal(newcomer.data.user.username, 'OAuthLink1');
  assert.equal((await request('/auth/tickets', 'POST', newcomer.data.token)).status, 201);
});

test('a waiting room has a hard six-player limit', async () => {
  const users = await Promise.all(['Kilo', 'Lima', 'Mike', 'November', 'Oscar', 'Papa', 'Quebec'].map(account));
  const id = (await request('/dice-games', 'POST', users[0].token)).data.game.id;
  for (const user of users.slice(1, 6)) {
    assert.equal((await request(`/dice-games/${id}/players`, 'POST', user.token)).status, 201);
  }
  assert.equal((await request(`/dice-games/${id}/players`, 'POST', users[6].token)).status, 409);
  assert.equal((await request(`/dice-games/${id}/players`, 'POST', users[5].token)).status, 200);
  assert.equal((await request(`/dice-games/${id}`)).data.game.players.length, 6);
});
