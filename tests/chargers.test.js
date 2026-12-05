import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';

describe('charger-data-service API', () => {
  it('GET /health returns 200 OK', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('GET /api/chargers returns 200 and charger list', async () => {
    const res = await request(app).get('/api/chargers');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.chargers)).toBe(true);
  });

  // Failure case 1 (REQ7): validation error
  it('GET /api/chargers?limit=-5 returns 400 Bad Request', async () => {
    const res = await request(app).get('/api/chargers?limit=-5');
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  // Failure case 2 (REQ7): missing resource
  it('GET /api/chargers/unknown-id returns 404 Not Found', async () => {
    const res = await request(app).get('/api/chargers/unknown-id');
    expect(res.status).toBe(404);
    expect(res.body.error).toBeDefined();
  });
});
