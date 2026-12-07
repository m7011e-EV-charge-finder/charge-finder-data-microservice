import { createClient } from 'redis';
import { config } from '../config.js';

let client;

export async function connectRedis() {
  if (client?.isReady) return client;

  const { host, port, password } = config.redis;
  const url = password
    ? `redis://:${encodeURIComponent(password)}@${host}:${port}`
    : `redis://${host}:${port}`;

  client = createClient({ url });
  client.on('error', (err) => console.error('Redis error:', err.message));

  await client.connect();
  return client;
}

export async function getCached(key) {
  try {
    if (!client?.isReady) return null;
    const raw = await client.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    console.warn('Redis get failed, falling back to MongoDB:', err.message);
    return null;
  }
}

export async function setCached(key, value, ttlSeconds = config.redis.ttlSeconds) {
  try {
    if (!client?.isReady) return;
    await client.set(key, JSON.stringify(value), { EX: ttlSeconds });
  } catch (err) {
    console.warn('Redis set failed:', err.message);
  }
}

export async function closeRedis() {
  if (client) {
    await client.quit();
    client = null;
  }
}
