import express from 'express';
import { getChargersCollection } from './db/mongo.js';
import { getCached, setCached } from './db/redis.js';
import fs from 'node:fs';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';

const app = express();
app.use(express.json());

const openApiSpec = YAML.parse(fs.readFileSync(new URL('../openapi.yaml', import.meta.url), 'utf8'));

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

app.get('/api/chargers/facets', async (_req, res) => {
  const cacheKey = 'chargers:facets:v2';
  const cached = await getCached(cacheKey);
  if (cached) {
    return res.status(200).json({ ...cached, source: 'redis' });
  }

  const collection = getChargersCollection();
  const [rawCities, rawConnectors, rawPayments] = await Promise.all([
    collection.distinct('city', { city: { $type: 'string', $ne: '' } }),
    collection.distinct('connectors', { connectors: { $type: 'string', $ne: '' } }),
    collection.distinct('paymentMethods', { paymentMethods: { $type: 'string', $ne: '' } }),
  ]);

  // Deduplicate case-insensitively while preferring non-all-caps labels (e.g. "Luleå" over "LULEÅ")
  const byLower = new Map();
  for (const name of rawCities.map((c) => c.trim()).filter(Boolean)) {
    const key = name.toLowerCase();
    const existing = byLower.get(key);
    const isAllUpper = name === name.toUpperCase() && name !== name.toLowerCase();
    if (!existing || (existing.isAllUpper && !isAllUpper)) {
      byLower.set(key, { value: name, isAllUpper });
    }
  }

  const cities = [...byLower.values()]
    .map((entry) => entry.value)
    .sort((a, b) => a.localeCompare(b, 'sv'));

  const EXCLUDED_CONNECTORS = new Set(['Hydrogen']);

  const connectors = [...new Set(rawConnectors.map((c) => c.trim()).filter(Boolean))].filter((c) => !EXCLUDED_CONNECTORS.has(c)).sort((a, b) =>
    a.localeCompare(b)
  );

  const paymentMethods = [...new Set(rawPayments.map((p) => p.trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b)
  );

  const facets = { cities, connectors, paymentMethods };
  await setCached(cacheKey, facets);
  return res.status(200).json({ ...facets, source: 'mongodb' });
});

const NOBIL_ID_REGEX = /^[A-Z]{3}_\d+$/;
const MAX_BATCH_IDS = 100;

app.get('/api/chargers', async (req, res) => {
  const {
    ids,
    city,
    connector,
    minPower,
    minStalls,
    open24h,
    payment,
    companyOnly,
    limit,
    offset,
  } = req.query;

  const rawIds = typeof ids === 'string' ? ids.trim() : '';
  let parsedIds;
  if (rawIds) {
    parsedIds = [...new Set(rawIds.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))];
    if (parsedIds.length === 0 || parsedIds.length > MAX_BATCH_IDS) {
      return res.status(400).json({ error: `ids must contain 1–${MAX_BATCH_IDS} station IDs` });
    }
    if (parsedIds.some((id) => !NOBIL_ID_REGEX.test(id))) {
      return res.status(400).json({ error: 'Invalid charger ID in ids query parameter' });
    }
    parsedIds.sort();
  }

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

  const parsedMinStalls = minStalls === undefined ? undefined : Number(minStalls);
  if (parsedMinStalls !== undefined && (!Number.isInteger(parsedMinStalls) || parsedMinStalls < 0)) {
    return res.status(400).json({ error: 'Invalid minStalls query parameter (must be >= 0)' });
  }

  const parsedOpen24h =
    open24h === 'true' ? true : open24h === 'false' ? false : undefined;
  const parsedCompanyOnly =
    companyOnly === 'true' ? true : companyOnly === 'false' ? false : undefined;

  const cacheKey = buildCacheKey({
    ids: parsedIds?.join(','),
    city: city?.trim(),
    connector: connector?.trim(),
    minPower: parsedMinPower,
    minStalls: parsedMinStalls,
    open24h: parsedOpen24h,
    payment: payment?.trim(),
    companyOnly: parsedCompanyOnly,
    limit: parsedIds ? undefined : parsedLimit,
    offset: parsedIds ? undefined : parsedOffset,
  });

  const cached = await getCached(cacheKey);
  if (cached) {
    return res.status(200).json({ ...cached, source: 'redis' });
  }

  const collection = getChargersCollection();

  if (parsedIds) {
    const chargers = await collection
      .find({ id: { $in: parsedIds } }, { projection: { _id: 0 } })
      .toArray();

    const payload = {
      chargers,
      total: chargers.length,
      limit: chargers.length,
      offset: 0,
    };
    await setCached(cacheKey, payload);
    return res.status(200).json({ ...payload, source: 'mongodb' });
  }

  const filter = {};
  if (city?.trim()) {
    filter.city = { $regex: `^${escapeRegex(city.trim())}$`, $options: 'i' };
  }
  if (connector?.trim()) {
    filter.connectors = { $regex: `^${escapeRegex(connector.trim())}$`, $options: 'i' };
  }
  if (parsedMinPower !== undefined) {
    filter.maxPowerKw = { $gte: parsedMinPower };
  }
  if (parsedMinStalls !== undefined) {
    filter.numberOfPoints = { $gte: parsedMinStalls };
  }
  if (parsedOpen24h !== undefined) {
    filter.open24h = parsedOpen24h;
  }
  if (payment?.trim()) {
    filter.paymentMethods = { $regex: `^${escapeRegex(payment.trim())}$`, $options: 'i' };
  }
  if (parsedCompanyOnly !== undefined) {
    filter.isCompanyOnly = parsedCompanyOnly;
  }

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

app.get('/api/chargers/openapi.json', (_req, res) => {
  res.status(200).json(openApiSpec);
});

app.use('/api/chargers/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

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
