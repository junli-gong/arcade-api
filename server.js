import { serve } from '@hono/node-server';
import { MongoClient } from 'mongodb';
import { ensureIndexes } from './db.js';
import { createApp } from './app.js';

if (!process.env.MONGODB_URI) throw new Error('Set MONGODB_URI before starting the API.');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
try {
  await client.connect();
  const db = client.db();
  await ensureIndexes(db);
  const app = createApp(db);
  const server = serve({
    fetch: app.fetch,
    port: Number(process.env.PORT || 3001),
    hostname: process.env.HOST || '0.0.0.0'
  });
  async function stop() {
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
