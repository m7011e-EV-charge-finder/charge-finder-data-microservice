import { describe, it, expect, vi, beforeEach } from 'vitest';

const fakeClient = {
  isReady: true,
  on: vi.fn(),
  connect: vi.fn().mockResolvedValue(undefined),
  get: vi.fn(),
  set: vi.fn().mockResolvedValue('OK'),
  quit: vi.fn().mockResolvedValue(undefined),
};

vi.mock('redis', () => ({
  createClient: vi.fn(() => fakeClient),
}));

import { closeRedis, connectRedis, getCached, setCached } from '../src/db/redis.js';

describe('charger-data redis db', () => {
  beforeEach(async () => {
    await closeRedis();
    vi.clearAllMocks();
    fakeClient.isReady = true;
  });

  it('connects, caches with TTL, reads hits/misses, and closes cleanly', async () => {
    await connectRedis();
    await setCached('chargers:all', { total: 1 }, 600);
    expect(fakeClient.set).toHaveBeenCalledWith(
      'chargers:all',
      JSON.stringify({ total: 1 }),
      { EX: 600 }
    );

    fakeClient.get.mockResolvedValueOnce(JSON.stringify({ total: 1 }));
    expect(await getCached('chargers:all')).toEqual({ total: 1 });

    fakeClient.get.mockResolvedValueOnce(null);
    expect(await getCached('chargers:missing')).toBeNull();

    await closeRedis();
    expect(fakeClient.quit).toHaveBeenCalledTimes(1);
  });

  it('returns fallback values when Redis is not ready or operations fail', async () => {
    expect(await getCached('chargers:all')).toBeNull();

    await connectRedis();
    fakeClient.get.mockRejectedValueOnce(new Error('redis down'));
    expect(await getCached('chargers:all')).toBeNull();

    fakeClient.set.mockRejectedValueOnce(new Error('redis down'));
    await expect(setCached('chargers:all', { total: 1 })).resolves.toBeUndefined();
  });
});
