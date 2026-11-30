import bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'node:crypto';
import { RequestError, credentials, readFields } from '../lib/input.js';

const sessionAge = 30 * 24 * 60 * 60 * 1000;
const digest = (token) => createHash('sha256').update(token).digest('hex');
const publicUser = (user) => ({ id: user._id.toHexString(), username: user.username });

export function requireUser(c) {
  const user = c.get('user');
  if (!user) throw new RequestError(401, 'Log in to continue.');
  return user;
}

export function registerAuth(app, db) {
  const users = db.collection('users');
  const sessions = db.collection('sessions');
  const dummyHash = bcrypt.hash(randomBytes(24).toString('hex'), 12);

  app.use('/api/*', async (c, next) => {
    const header = c.req.header('authorization');
    if (header !== undefined) {
      const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header);
      if (!match) throw new RequestError(401, 'Please log in again.');
      const key = digest(match[1]);
      const session = await sessions.findOne({ _id: key, expiresAt: { $gt: new Date() } });
      const user =
        session && (await users.findOne({ _id: session.userId }, { projection: { username: 1 } }));
      if (!user) throw new RequestError(401, 'Please log in again.');
      c.set('user', publicUser(user));
      c.set('sessionKey', key);
    }
    await next();
  });

  app.post('/api/auth/signup', async (c) => {
    const { email, password, username } = credentials(
      await readFields(c, ['email', 'password', 'username']),
      true
    );
    const passwordHash = await bcrypt.hash(password, 12);
    try {
      const { insertedId } = await users.insertOne({
        email,
        username,
        usernameKey: username.toLowerCase(),
        passwordHash,
        createdAt: new Date()
      });
      return c.json({ user: { id: insertedId.toHexString(), username } }, 201);
    } catch (err) {
      if (err.code === 11000)
        throw new RequestError(409, 'That email or username is already registered.');
      throw err;
    }
  });

  app.post('/api/auth/login', async (c) => {
    const { email, password } = credentials(await readFields(c, ['email', 'password']));
    const user = await users.findOne({ email });
    const matches = await bcrypt.compare(password, user?.passwordHash ?? (await dummyHash));
    if (!matches || !user) throw new RequestError(401, 'Incorrect email or password.');
    const token = randomBytes(32).toString('base64url');
    await sessions.insertOne({
      _id: digest(token),
      userId: user._id,
      expiresAt: new Date(Date.now() + sessionAge)
    });
    return c.json({ token, user: publicUser(user) }, 200);
  });

  app.get('/api/auth/me', (c) => c.json({ user: requireUser(c) }, 200));
  app.post('/api/auth/logout', async (c) => {
    requireUser(c);
    await readFields(c, []);
    await sessions.deleteOne({ _id: c.get('sessionKey') });
    return c.json({ loggedOut: true }, 200);
  });
}
