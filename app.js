import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { RequestError } from './lib/input.js';
import { registerAuth } from './routes/auth.js';
import { registerGames } from './routes/games.js';

export function createApp(db) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    await next();
  });
  app.use(
    '/api/*',
    bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: 'Request is too large.' }, 400) })
  );
  app.use('/api/*', async (c, next) => {
    if (new URL(c.req.url).search)
      throw new RequestError(400, 'This endpoint does not accept query parameters.');
    await next();
  });
  registerAuth(app, db);
  registerGames(app, db);
  app.get('/health', async (c) => {
    await db.command({ ping: 1 });
    return c.json({ status: 'ok' }, 200);
  });
  app.notFound((c) => c.json({ error: 'Endpoint not found.' }, 404));
  app.onError((err, c) => {
    if (err instanceof RequestError) return c.json({ error: err.message }, err.status);
    console.error('API request failed:', err.name);
    return c.json({ error: 'The server could not complete this request.' }, 500);
  });
  return app;
}
