import express from 'express';

const app = express();
app.use(express.json());

// Kubernetes liveness/readiness probe
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', service: 'charger-data-service' });
});

// Stubbed endpoint matching Ingress path (/api/chargers)
app.get('/api/chargers', (req, res) => {
  const { limit } = req.query;

  if (limit !== undefined && (Number.isNaN(Number(limit)) || Number(limit) <= 0)) {
    return res.status(400).json({ error: 'Invalid limit query parameter' });
  }

  return res.status(200).json({
    chargers: [],
    source: 'nobil-stub',
  });
});

// Stubbed single-charger lookup (404 failure case)
app.get('/api/chargers/:id', (req, res) => {
  return res.status(404).json({ error: `Charger ${req.params.id} not found` });
});

export default app;
