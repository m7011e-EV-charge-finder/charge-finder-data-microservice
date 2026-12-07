import app from './app.js';
import { config } from './config.js';
import { connectMongo, closeMongo } from './db/mongo.js';
import { connectRedis, closeRedis } from './db/redis.js';
import { startBackgroundSync } from './services/sync.js';

async function start() {
  await connectMongo();
  console.log('Connected to MongoDB');

  try {
    await connectRedis();
    console.log('Connected to Redis');
  } catch (err) {
    console.warn('Redis unavailable at startup, continuing without cache:', err.message);
  }

  const server = app.listen(config.port, () => {
    console.log(`charger-data-service listening on port ${config.port}`);
  });

  startBackgroundSync();

  const shutdown = async () => {
    server.close(async () => {
      await Promise.allSettled([closeMongo(), closeRedis()]);
      process.exit(0);
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

start().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
