import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockBulkWrite = vi.fn();
const mockEstimatedDocumentCount = vi.fn();

vi.mock('../src/db/mongo.js', () => ({
  getChargersCollection: () => ({
    bulkWrite: mockBulkWrite,
    estimatedDocumentCount: mockEstimatedDocumentCount,
  }),
}));

import { config } from '../src/config.js';
import { fetchNobilStations } from '../src/services/nobil.js';
import { startBackgroundSync, syncNobilData } from '../src/services/sync.js';

describe('nobil & sync services', () => {
  const originalApiKey = config.nobil.apiKey;

  beforeEach(() => {
    vi.clearAllMocks();
    config.nobil.apiKey = 'test-nobil-key';
  });

  afterEach(() => {
    config.nobil.apiKey = originalApiKey;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('fetchNobilStations validates API key, HTTP errors, and normalizes stations', async () => {
    config.nobil.apiKey = '';
    await expect(fetchNobilStations()).rejects.toThrow(/NOBIL_API_KEY/);

    config.nobil.apiKey = 'test-nobil-key';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: false, status: 503 }));
    await expect(fetchNobilStations()).rejects.toThrow(/503/);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          chargerstations: [
            { csmd: { International_id: 'SWE_1', Active: true, City: 'Luleå', Land_code: 'SWE' } },
            { csmd: { International_id: 'SWE_2', Active: false } },
          ],
        }),
      })
    );

    const stations = await fetchNobilStations();
    expect(stations).toHaveLength(1);
    expect(stations[0].id).toBe('SWE_1');
  });

  it('syncNobilData upserts stations in bulkWrite batches', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          chargerstations: [
            { csmd: { International_id: 'SWE_1', Active: true, City: 'Luleå', Land_code: 'SWE' } },
          ],
        }),
      })
    );
    mockBulkWrite.mockResolvedValueOnce({ upsertedCount: 1, modifiedCount: 0 });

    const result = await syncNobilData();
    expect(result).toEqual({ total: 1, upserted: 1, modified: 0 });
    expect(mockBulkWrite).toHaveBeenCalledTimes(1);
  });

  it('startBackgroundSync skips initial sync when collection is non-empty', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    mockEstimatedDocumentCount.mockResolvedValueOnce(42);

    const timer = startBackgroundSync(60_000);
    await vi.waitFor(() => expect(mockEstimatedDocumentCount).toHaveBeenCalledTimes(1));
    expect(mockBulkWrite).not.toHaveBeenCalled();

    clearInterval(timer);
    logSpy.mockRestore();
  });

  it('startBackgroundSync runs initial sync when empty and handles scheduled + failed syncs', async () => {
      vi.useFakeTimers();
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      // 1. Empty collection triggers initial sync
      mockEstimatedDocumentCount.mockResolvedValueOnce(0);
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            chargerstations: [
              { csmd: { International_id: 'SWE_1', Active: true, City: 'Luleå', Land_code: 'SWE' } },
            ],
          }),
        })
      );
      mockBulkWrite.mockResolvedValueOnce({ upsertedCount: 1, modifiedCount: 0 });

      const timer1 = startBackgroundSync(1000);
      await vi.advanceTimersByTimeAsync(0);
      expect(mockBulkWrite).toHaveBeenCalledTimes(1);

      // 2. Scheduled interval fails gracefully
      vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('network down')));
      await vi.advanceTimersByTimeAsync(1000);
      expect(errSpy).toHaveBeenCalledWith('Scheduled NOBIL sync failed:', 'network down');
      clearInterval(timer1);

      // 3. Initial sync failure is caught
      mockEstimatedDocumentCount.mockRejectedValueOnce(new Error('db down'));
      const timer2 = startBackgroundSync(1000);
      await vi.advanceTimersByTimeAsync(0);
      expect(errSpy).toHaveBeenCalledWith('Initial NOBIL sync failed:', 'db down');
      clearInterval(timer2);

      logSpy.mockRestore();
      errSpy.mockRestore();
      vi.useRealTimers();
    });
});
