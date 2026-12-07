import express from 'express';
import { getChargersCollection } from './db/mongo.js';
import { getCached, setCached } from './db/redis.js';

const app = express();
app.use(express.json());

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildCacheKey(params) {
  const sorted = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== '')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${String(v).toLowerCase()}`)
    .join('&');
  return `chargers:${sorted || 'all'}`;
}

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', service: 'charger-data-service' });
});

app.get('/api/chargers', async (req, res) => {
  const { city, connector, minPower, limit, offset } = req.query;

  const parsedLimit = limit === undefined ? 50 : Number(limit);
  if (!Number.isInteger(parsedLimit) || parsedLimit <= 0 || parsedLimit > 200) {
    return res.status(400).json({ error: 'Invalid limit query parameter (must be 1–200)' });
  }

  const parsedOffset = offset === undefined ? 0 : Number(offset);
  if (!Number.isInteger(parsedOffset) || parsedOffset < 0) {
    return res.status(400).json({ error: 'Invalid offset query parameter (must be >= 0)' });
  }

  const parsedMinPower = minPower === undefined ? undefined : Number(minPower);
  if (parsedMinPower !== undefined && (Number.isNaN(parsedMinPower) || parsedMinPower < 0)) {
    return res.status(400).json({ error: 'Invalid minPower query parameter (must be >= 0)' });
  }

  const cacheKey = buildCacheKey({
    city: city?.trim(),
    connector: connector?.trim(),
    minPower: parsedMinPower,
    limit: parsedLimit,
    offset: parsedOffset,
  });

  const cached = await getCached(cacheKey);
  if (cached) {
    return res.status(200).json({ ...cached, source: 'redis' });
  }

  const filter = {};
  if (city?.trim()) {
    filter.city = { $regex: escapeRegex(city.trim()), $options: 'i' };
  }
  if (connector?.trim()) {
    filter.connectors = { $regex: `^${escapeRegex(connector.trim())}$`, $options: 'i' };
  }
  if (parsedMinPower !== undefined) {
    filter.maxPowerKw = { $gte: parsedMinPower };
  }

  const collection = getChargersCollection();
  const [chargers, total] = await Promise.all([
    collection
      .find(filter, { projection: { _id: 0 } })
      .skip(parsedOffset)
      .limit(parsedLimit)
      .toArray(),
    collection.countDocuments(filter),
  ]);

  const payload = { chargers, total, limit: parsedLimit, offset: parsedOffset };
  await setCached(cacheKey, payload);

  return res.status(200).json({ ...payload, source: 'mongodb' });
});

app.get('/api/chargers/:id', async (req, res) => {
  const id = req.params.id.trim();
  const cacheKey = `charger:${id}`;

  const cached = await getCached(cacheKey);
  if (cached) {
    return res.status(200).json({ charger: cached, source: 'redis' });
  }

  const charger = await getChargersCollection().findOne(
    { id },
    { projection: { _id: 0 } }
  );

  if (!charger) {
    return res.status(404).json({ error: `Charger ${id} not found` });
  }

  await setCached(cacheKey, charger);
  return res.status(200).json({ charger, source: 'mongodb' });
});

app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  console.error('Unhandled error:', err.message);
  return res.status(500).json({ error: 'Internal server error' });
});

export default app;
