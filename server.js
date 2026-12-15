import { serve } from '@hono/node-server';
import { MongoClient } from 'mongodb';
import { WebSocketServer } from 'ws';
import { ensureIndexes } from './db.js';
import { createApp } from './app.js';

if (!process.env.MONGODB_URI) throw new Error('Set MONGODB_URI before starting the API.');
if (!process.env.TICKET_SECRET || !process.env.SITE_ORIGIN) {
  throw new Error('Set TICKET_SECRET and SITE_ORIGIN before starting live rooms.');
}
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
try {
  await client.connect();
  const db = client.db();
  await ensureIndexes(db);
  const app = createApp(db);
  const wss = new WebSocketServer({ noServer: true });
  const server = serve({
    fetch: app.fetch,
    websocket: { server: wss },
    port: Number(process.env.PORT || 3001),
    hostname: process.env.HOST || '0.0.0.0'
  });
  async function stop() {
    app.realtime.close();
    for (const socket of wss.clients) socket.terminate();
    wss.close();
    server.close(async () => {
      await client.close();
    });
  }
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
} catch (error) {
  console.error(
    'Could not start the API. Check MongoDB connectivity and the service settings.',
    error.name
  );
  await client.close();
  process.exitCode = 1;
}
