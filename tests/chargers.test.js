import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

const mockToArray = vi.fn();
const mockLimit = vi.fn(() => ({ toArray: mockToArray }));
const mockSkip = vi.fn(() => ({ limit: mockLimit }));
const mockFind = vi.fn(() => ({ toArray: mockToArray, skip: mockSkip }));
const mockCountDocuments = vi.fn();
const mockFindOne = vi.fn();
const mockDistinct = vi.fn();

vi.mock('../src/db/mongo.js', () => ({
  getChargersCollection: () => ({
    find: mockFind,
    countDocuments: mockCountDocuments,
    findOne: mockFindOne,
    distinct: mockDistinct,
  }),
}));

const mockGetCached = vi.fn();
const mockSetCached = vi.fn();

vi.mock('../src/db/redis.js', () => ({
  getCached: (...args) => mockGetCached(...args),
  setCached: (...args) => mockSetCached(...args),
}));

import app from '../src/app.js';
import { normalizeStation } from '../src/services/nobil.js';

const sampleStation = {
  id: 'SWE_00001',
  name: 'Lulea Centrum',
  city: 'LULEÅ',
  street: 'Storgatan 1',
  zipcode: '97231',
  countryCode: 'SWE',
  location: { type: 'Point', coordinates: [22.1567, 65.5848] },
  connectors: ['CCS', 'Type 2'],
  maxPowerKw: 150,
  numberOfPoints: 4,
  open24h: true,
  paymentMethods: ['App', 'Card'],
  isCompanyOnly: false,
};

describe('charger-data-service API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCached.mockResolvedValue(null);
    mockSetCached.mockResolvedValue(undefined);
  });

  it('GET /health returns 200 OK', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('GET /api/chargers queries MongoDB on cache miss and caches result', async () => {
    mockToArray.mockResolvedValue([sampleStation]);
    mockCountDocuments.mockResolvedValue(1);

    const res = await request(app).get('/api/chargers?city=Luleå&connector=CCS&minPower=50');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('mongodb');
    expect(res.body.chargers).toHaveLength(1);
    expect(res.body.total).toBe(1);
    expect(mockSetCached).toHaveBeenCalledTimes(1);
  });

  it('GET /api/chargers builds exact case-insensitive city filter', async () => {
    mockToArray.mockResolvedValue([sampleStation]);
    mockCountDocuments.mockResolvedValue(1);

    const res = await request(app).get('/api/chargers?city=Lule%C3%A5&connector=CCS&minPower=50');
    expect(res.status).toBe(200);
    expect(mockFind).toHaveBeenCalledWith(
      expect.objectContaining({
        city: { $regex: '^Luleå$', $options: 'i' },
        maxPowerKw: { $gte: 50 },
      }),
      { projection: { _id: 0 } }
    );
  });

  it('GET /api/chargers does not match Luleå when querying partial city Lule with exact anchor', async () => {
    mockFind.mockImplementationOnce((filter) => {
      const regex = filter.city?.$regex ? new RegExp(filter.city.$regex, filter.city.$options) : null;
      const matches = regex ? [sampleStation].filter((s) => regex.test(s.city)) : [sampleStation];
      return {
        skip: () => ({
          limit: () => ({
            toArray: async () => matches,
          }),
        }),
      };
    });
    mockCountDocuments.mockResolvedValueOnce(0);

    const res = await request(app).get('/api/chargers?city=Lule');
    expect(res.status).toBe(200);
    expect(res.body.chargers).toEqual([]);
  });

  it('GET /api/chargers applies new filter query parameters', async () => {
    mockToArray.mockResolvedValue([sampleStation]);
    mockCountDocuments.mockResolvedValue(1);

    const res = await request(app).get(
      '/api/chargers?city=Kalix&minStalls=2&open24h=true&payment=Card&companyOnly=false'
    );
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('mongodb');
    expect(mockFind).toHaveBeenCalledWith(
      expect.objectContaining({
        numberOfPoints: { $gte: 2 },
        open24h: true,
        isCompanyOnly: false,
      }),
      { projection: { _id: 0 } }
    );
  });

  it('GET /api/chargers returns cached data on Redis hit', async () => {
    mockGetCached.mockResolvedValue({
      chargers: [sampleStation],
      total: 1,
      limit: 50,
      offset: 0,
    });

    const res = await request(app).get('/api/chargers');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('redis');
    expect(mockFind).not.toHaveBeenCalled();
  });

  it('GET /api/chargers/facets returns deduplicated cities, connectors, and payment methods', async () => {
    mockDistinct.mockImplementation((field) => {
      if (field === 'city') return Promise.resolve(['LULEÅ', 'Luleå', 'Kalix']);
      if (field === 'connectors') return Promise.resolve(['Type 2', 'CCS', 'Hydrogen']);
      if (field === 'paymentMethods') return Promise.resolve(['Card', 'App']);
      return Promise.resolve([]);
    });

    const res = await request(app).get('/api/chargers/facets');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('mongodb');
    expect(res.body.cities).toEqual(['Kalix', 'Luleå']);
    expect(res.body.connectors).toEqual(['CCS', 'Type 2']);
    expect(res.body.paymentMethods).toEqual(['App', 'Card']);
    expect(mockSetCached).toHaveBeenCalledTimes(1);
  });

  it('GET /api/chargers/facets returns cached data on Redis hit', async () => {
    mockGetCached.mockResolvedValue({
      cities: ['Luleå'],
      connectors: ['CCS'],
      paymentMethods: ['App'],
    });

    const res = await request(app).get('/api/chargers/facets');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('redis');
    expect(mockDistinct).not.toHaveBeenCalled();
  });

  it('GET /api/chargers/:id returns 200 for existing station', async () => {
    mockFindOne.mockResolvedValue(sampleStation);

    const res = await request(app).get('/api/chargers/SWE_00001');
    expect(res.status).toBe(200);
    expect(res.body.charger.id).toBe('SWE_00001');
  });

  it('GET /api/chargers?ids=... normalizes, deduplicates, sorts, and queries MongoDB on cache miss', async () => {
    mockToArray.mockResolvedValue([sampleStation]);

    const res = await request(app).get('/api/chargers?ids=swe_70919,SWE_00001,swe_00001');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('mongodb');
    expect(res.body.chargers).toEqual([sampleStation]);
    expect(res.body.total).toBe(1);
    expect(res.body.limit).toBe(1);
    expect(res.body.offset).toBe(0);
    expect(mockFind).toHaveBeenCalledWith(
      { id: { $in: ['SWE_00001', 'SWE_70919'] } },
      { projection: { _id: 0 } }
    );
    expect(mockSkip).not.toHaveBeenCalled();
    expect(mockSetCached).toHaveBeenCalledTimes(1);
  });

  it('GET /api/chargers?ids=... returns cached data on Redis hit', async () => {
    mockGetCached.mockResolvedValue({
      chargers: [sampleStation],
      total: 1,
      limit: 1,
      offset: 0,
    });

    const res = await request(app).get('/api/chargers?ids=SWE_00001');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('redis');
    expect(mockFind).not.toHaveBeenCalled();
  });

  it('GET /api/chargers?ids=invalid returns 400 Bad Request', async () => {
    const res = await request(app).get('/api/chargers?ids=SWE_00001,bad-id');
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
    expect(mockFind).not.toHaveBeenCalled();
  });

  it('GET /api/chargers?ids=... returns 400 when exceeding MAX_BATCH_IDS', async () => {
    const tooMany = Array.from({ length: 101 }, (_, i) => `SWE_${i + 1}`).join(',');
    const res = await request(app).get(`/api/chargers?ids=${tooMany}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
    expect(mockFind).not.toHaveBeenCalled();
  });

  // Failure cases (REQ7)
  it('GET /api/chargers?limit=-5 returns 400 Bad Request', async () => {
    const res = await request(app).get('/api/chargers?limit=-5');
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it('GET /api/chargers?minPower=abc returns 400 Bad Request', async () => {
    const res = await request(app).get('/api/chargers?minPower=abc');
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it('GET /api/chargers?minStalls=-1 returns 400 Bad Request', async () => {
    const res = await request(app).get('/api/chargers?minStalls=-1');
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it('GET /api/chargers/unknown-id returns 404 Not Found', async () => {
    mockFindOne.mockResolvedValue(null);

    const res = await request(app).get('/api/chargers/unknown-id');
    expect(res.status).toBe(404);
    expect(res.body.error).toBeDefined();
  });

  it('GET /api/chargers/openapi.json returns the OpenAPI 3.0 spec', async () => {
    const res = await request(app).get('/api/chargers/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.0.3');
    expect(res.body.paths['/api/chargers']).toBeDefined();
  });

  it('GET /api/chargers?offset=-1 returns 400 Bad Request', async () => {
    const res = await request(app).get('/api/chargers?offset=-1');
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it('GET /api/chargers/:id returns cached data on Redis hit', async () => {
      mockGetCached.mockResolvedValueOnce(sampleStation);

      const res = await request(app).get('/api/chargers/SWE_00001');
      expect(res.status).toBe(200);
      expect(res.body.source).toBe('redis');
      expect(res.body.charger).toEqual(sampleStation);
      expect(mockFindOne).not.toHaveBeenCalled();
    });

  it('GET /api/chargers applies open24h=false and companyOnly=true filters', async () => {
    mockToArray.mockResolvedValueOnce([sampleStation]);
    mockCountDocuments.mockResolvedValueOnce(1);

    const res = await request(app).get('/api/chargers?open24h=false&companyOnly=true');
    expect(res.status).toBe(200);
    expect(mockFind).toHaveBeenCalledWith(
      { open24h: false, isCompanyOnly: true },
      { projection: { _id: 0 } }
    );
  });

  it('GET /api/chargers?ids= returns 400 when ids is empty or whitespace', async () => {
    const res = await request(app).get('/api/chargers?ids=%20,%20');
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
    expect(mockFind).not.toHaveBeenCalled();
  });

  it('returns 500 when an unexpected error is thrown', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockGetCached.mockRejectedValueOnce(new Error('unexpected failure'));

    const res = await request(app).get('/api/chargers/SWE_00001');
    expect(res.status).toBe(500);
    expect(res.body.error).toBe('Internal server error');
    consoleSpy.mockRestore();
  });

});

describe('normalizeStation', () => {
  it('normalizes a Swedish NOBIL v3 station in Luleå with AC and DC connectors', () => {
    const raw = {
      csmd: {
        International_id: 'SWE_01234',
        name: 'Storheden Laddstation',
        Active: true,
        Street: 'Betongvägen ',
        House_number: '1',
        Zipcode: '97345',
        City: 'LULEÅ',
        Position: '(65.6172,22.0545)',
        Number_charging_points: 6,
        Land_code: 'swe',
      },
      attr: {
        conn: {
          1: {
            4: { trans: 'Type 2' },
            5: { trans: '230V 1-phase max 16A' },
            19: { attrtypeid: '19', attrname: 'Payment method', trans: 'Charging card and Cellular phone' },
          },
          2: {
            4: { trans: 'Combo (CCS)' },
            5: { trans: '150 kW DC' },
          },
        },
        st: {
          1: { attrtypeid: '24', trans: 'Yes' },
          2: { attrtypeid: '2', trans: 'Public' },
        },
      },
    };

    const result = normalizeStation(raw);
    expect(result.id).toBe('SWE_01234');
    expect(result.city).toBe('LULEÅ');
    expect(result.street).toBe('Betongvägen 1');
    expect(result.countryCode).toBe('SWE');
    expect(result.location.coordinates).toEqual([22.0545, 65.6172]);
    expect(result.connectors).toEqual(['Type 2', 'CCS']);
    expect(result.maxPowerKw).toBe(150);
    expect(result.open24h).toBe(true);
    expect(result.paymentMethods).toEqual(['Card', 'App']);
    expect(result.isCompanyOnly).toBe(false);
  });

  it('marks company-restricted and non-24h stations accurately', () => {
    const raw = {
      csmd: {
        International_id: 'SWE_55555',
        name: 'Kontor Laddning',
        Active: true,
        City: 'Luleå',
        Position: '(65.5848,22.1567)',
        Number_charging_points: 2,
        Land_code: 'SWE',
      },
      attr: {
        st: {
          1: { attrtypeid: '24', trans: 'No' },
          2: { attrtypeid: '3', attrname: 'User group', trans: 'Company employees only' },
        },
      },
    };

    const result = normalizeStation(raw);
    expect(result.open24h).toBe(false);
    expect(result.isCompanyOnly).toBe(true);
  });

  it('skips inactive stations', () => {
    expect(normalizeStation({ csmd: { International_id: 'SWE_9', Active: false } })).toBeNull();
  });

  it('normalizes a station with 4+ connectors without confusing connector 4/5 with attributes', () => {
    const connEntry = {
      4: { trans: 'CCS/Combo' },
      5: { trans: '400 kW DC' },
    };

    const raw = {
      csmd: {
        International_id: 'SWE_70919',
        name: 'Circle K Luleå Persön',
        Active: true,
        Street: 'Örarnavägen',
        House_number: '3',
        Zipcode: '97597',
        City: 'Luleå',
        Position: '(65.739556,22.166056)',
        Number_charging_points: 6,
        Land_code: 'SWE',
      },
      attr: {
        conn: {
          1: connEntry,
          2: connEntry,
          3: connEntry,
          4: connEntry,
          5: connEntry,
          6: connEntry,
        },
    },
    };

    const result = normalizeStation(raw);
    expect(result.connectors).toEqual(['CCS']);
    expect(result.maxPowerKw).toBe(400);
    expect(result.id).toBe('SWE_70919');
  });
});
