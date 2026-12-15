import bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'node:crypto';
import { RequestError, credentials, readFields } from '../lib/input.js';
import { githubIdentity } from '../lib/github.js';

const sessionAge = 30 * 24 * 60 * 60 * 1000;
const digest = (token) => createHash('sha256').update(token).digest('hex');
const publicUser = (user) => ({ id: user._id.toHexString(), username: user.username });

export function requireUser(c) {
  const user = c.get('user');
  if (!user) throw new RequestError(401, 'Log in to continue.');
  return user;
}

export function registerAuth(app, db, tickets, options = {}) {
  const users = db.collection('users');
  const sessions = db.collection('sessions');
  const dummyHash = bcrypt.hash(randomBytes(24).toString('hex'), 12);

  async function createSession(user) {
    const token = randomBytes(32).toString('base64url');
    await sessions.insertOne({
      _id: digest(token),
      userId: user._id,
      expiresAt: new Date(Date.now() + sessionAge)
    });
    return { token, user: publicUser(user) };
  }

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
    return c.json(await createSession(user), 200);
  });

  app.post('/api/auth/github', async (c) => {
    const { code, redirectUri } = await readFields(c, ['code', 'redirectUri']);
    const identity = await githubIdentity(code, redirectUri, {
      clientId: options.githubClientId ?? process.env.GITHUB_CLIENT_ID,
      clientSecret: options.githubClientSecret ?? process.env.GITHUB_CLIENT_SECRET,
      redirectUri: options.githubRedirectUri ?? process.env.GITHUB_REDIRECT_URI,
      fetcher: options.githubFetch
    });
    let user = await users.findOne({ githubId: identity.githubId });
    if (!user) {
      user = await users.findOne({ email: identity.email });
      if (user) {
        if (user.githubId && user.githubId !== identity.githubId) {
          throw new RequestError(409, 'This email is linked to another GitHub account.');
        }
        const linked = await users.updateOne({
          _id: user._id,
          $or: [{ githubId: { $exists: false } }, { githubId: identity.githubId }]
        }, { $set: { githubId: identity.githubId } });
        if (!linked.matchedCount) {
          throw new RequestError(409, 'This email is linked to another GitHub account.');
        }
        user = { ...user, githubId: identity.githubId };
      } else {
        const base = identity.login.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 20) || 'GitHubUser';
        for (let suffix = 0; suffix < 100 && !user; suffix += 1) {
          const username = suffix ? `${base}${suffix}`.slice(0, 24) : base;
          try {
            const { insertedId } = await users.insertOne({
              email: identity.email,
              githubId: identity.githubId,
              username,
              usernameKey: username.toLowerCase(),
              createdAt: new Date()
            });
            user = { _id: insertedId, username };
          } catch (error) {
            if (error.code !== 11000) throw error;
            user = await users.findOne({ githubId: identity.githubId });
            if (!user) {
              const existingEmail = await users.findOne({ email: identity.email });
              if (existingEmail) {
                if (existingEmail.githubId && existingEmail.githubId !== identity.githubId) {
                  throw new RequestError(409, 'This email is linked to another GitHub account.');
                }
                const linked = await users.updateOne({
                  _id: existingEmail._id,
                  $or: [{ githubId: { $exists: false } }, { githubId: identity.githubId }]
                }, { $set: { githubId: identity.githubId } });
                if (!linked.matchedCount) {
                  throw new RequestError(409, 'This email is linked to another GitHub account.');
                }
                user = existingEmail;
              }
            }
          }
        }
      }
    }
    if (!user) throw new RequestError(409, 'Could not choose a username.');
    return c.json(await createSession(user), 200);
  });

  app.get('/api/auth/me', (c) => c.json({ user: requireUser(c) }, 200));
  app.post('/api/auth/logout', async (c) => {
    requireUser(c);
    await readFields(c, []);
    await sessions.deleteOne({ _id: c.get('sessionKey') });
    return c.json({ loggedOut: true }, 200);
  });

  app.post('/api/auth/tickets', async (c) => {
    const user = requireUser(c);
    await readFields(c, []);
    if (!tickets) throw new RequestError(503, 'Live rooms are unavailable.');
    return c.json(await tickets.issue(user, c.get('sessionKey')), 201);
  });
}
