import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { upgradeWebSocket } from '@hono/node-server';
import { RequestError } from './lib/input.js';
import { registerAuth } from './routes/auth.js';
import { registerGames } from './routes/games.js';
import { registerDiceGames } from './routes/dice-games.js';
import { createTickets } from './realtime/tickets.js';
import { createRooms } from './realtime/rooms.js';
import { socketEvents } from './realtime/socket.js';

export function createApp(db, options = {}) {
  const app = new Hono();
  const tickets = createTickets(db, options.ticketSecret ?? process.env.TICKET_SECRET);
  const rooms = createRooms(db, options);
  app.realtime = rooms;
  app.use('*', async (c, next) => {
    if (c.req.path !== '/ws') c.header('Cache-Control', 'private, no-store');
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
  registerAuth(app, db, tickets, options);
  registerGames(app, db);
  registerDiceGames(app, db, rooms);
  app.use('/ws', async (c, next) => {
    const expected = options.siteOrigin ?? process.env.SITE_ORIGIN;
    const origin = c.req.header('origin');
    if (expected && origin !== new URL(expected).origin) {
      return c.json({ error: 'This site cannot connect to the room.' }, 403);
    }
    await next();
  });
  app.get('/ws', upgradeWebSocket(() => socketEvents(rooms, tickets, options)));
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
