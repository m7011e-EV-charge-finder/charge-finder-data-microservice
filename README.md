# Charge Finder — Charger Data Microservice

Node.js / Express 5 microservice that syncs Swedish EV charging station data from the **NOBIL v3 API**, stores normalized station documents in **MongoDB**, and serves filtered search and facet queries with a **Redis** cache-aside layer.

## API Documentation

- **OpenAPI 3.0 Spec:** [`openapi.yaml`](./openapi.yaml)
- **Live Swagger UI:** https://group-12-m7011e-ltu.se/api/chargers/docs (local: `http://localhost:3000/api/chargers/docs`)
- **Raw OpenAPI JSON:** https://group-12-m7011e-ltu.se/api/chargers/openapi.json

> **Note:** Real-time availability snapshots and SSE streams are served separately by `live-updates-service` under `/api/live/*`, not by this service.

### Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/health` | Service health check (`200`) |
| `GET` | `/api/chargers/openapi.json` | Raw OpenAPI 3.0 JSON specification (`200`) |
| `GET` | `/api/chargers/docs` | Interactive Swagger UI |
| `GET` | `/api/chargers` | Search and filter stations with pagination, or batch-lookup 1–100 stations by comma-separated NOBIL IDs via `?ids=...` (`200`, `400`, `500`) |
| `GET` | `/api/chargers/facets` | Deduplicated cities, connectors (excluding `Hydrogen`), and payment methods (`200`, `500`) |
| `GET` | `/api/chargers/:id` | Single station lookup by NOBIL international ID (`200`, `404`, `500`) |

## Database Design & Justification

### Why MongoDB + Redis

- **MongoDB (Primary Store):** NOBIL v3 station payloads contain semi-structured, nested connector and attribute dictionaries (`attr.conn`, `attr.st`) with varying fields per station. A document store maps directly to the normalized station object (arrays of connectors and payment methods, embedded GeoJSON `Point` coordinates) without rigid join tables, while supporting native `2dsphere` geospatial indexing.
- **Redis (Cache-Aside Layer):** Charger search and facet queries are heavily read-dominated, while station metadata only refreshes every 12 hours via `src/services/sync.js`. Caching query results (`chargers:<sorted-params>`), facets (`chargers:facets:v2`), and individual stations (`charger:<id>`) in Redis (default TTL `3600s`, `allkeys-lru` eviction) reduces repeated MongoDB scans. If Redis is unavailable, `src/db/redis.js` logs a warning and falls back transparently to MongoDB.

### `chargers` Collection Schema

Normalized by `normalizeStation()` in `src/services/nobil.js`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `string` | NOBIL international station ID (e.g., `SWE_00001`) |
| `name` | `string` | Station display name |
| `city` | `string` | City name |
| `street` | `string` | Street name and house number |
| `zipcode` | `string` | Postal code |
| `countryCode` | `string` | ISO country code (e.g., `SWE`) |
| `location` | `GeoJSON Point \| null` | `{ type: "Point", coordinates: [longitude, latitude] }` |
| `connectors` | `string[]` | Normalized connector types (e.g., `CCS`, `Type 2`, `CHAdeMO`) |
| `maxPowerKw` | `number` | Maximum charging power across connectors in kW |
| `numberOfPoints` | `number` | Total number of charging stalls |
| `open24h` | `boolean \| null` | 24/7 availability flag |
| `availabilityLabel` | `string` | Access / user-group description from NOBIL |
| `paymentMethods` | `string[]` | Normalized payment methods (`App`, `Card`, `RFID`, `Free`) |
| `isCompanyOnly` | `boolean` | `true` if restricted to company/staff/private users |
| `updatedAt` | `Date` | Timestamp of last NOBIL sync upsert |

### MongoDB Indexes

Created automatically at startup in `connectMongo()` (`src/db/mongo.js`):

1. `{ id: 1 }` (`unique: true`) — fast lookup by station ID and idempotent `bulkWrite` upserts
2. `{ city: 1 }` — city filtering and `distinct('city')` facet queries
3. `{ connectors: 1 }` — multikey index for connector filtering and facets
4. `{ maxPowerKw: 1 }` — range queries (`$gte`) for minimum power
5. `{ numberOfPoints: 1 }` — range queries (`$gte`) for minimum stalls
6. `{ open24h: 1 }` — boolean 24/7 availability filtering
7. `{ paymentMethods: 1 }` — multikey index for payment method filtering and facets
8. `{ isCompanyOnly: 1 }` — boolean company-only filtering
9. `{ location: '2dsphere' }` — geospatial index for coordinate/proximity queries

## Security — Injection Prevention

In `src/app.js`, all user-supplied query parameters are validated and sanitized before touching MongoDB:

- **NoSQL Injection Prevention:** Query filters are built explicitly field-by-field (`filter.city`, `filter.maxPowerKw`, etc.) using primitive values—raw `req.query` objects are never passed into `collection.find()` or `findOne()`.
- **Regex Injection / ReDoS Prevention:** String filters (`city`, `connector`, `payment`) are trimmed and passed through `escapeRegex()` (`str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')`) before being wrapped in anchored case-insensitive regexes (`^...$`), preventing malicious regex operators from being evaluated by MongoDB.
- **Strict Parameter Validation:** Numeric parameters (`limit` 1–200, `offset >= 0`, `minPower >= 0`, `minStalls >= 0`) are parsed and bounds-checked, returning `400 Bad Request` on invalid input. Internal MongoDB `_id` fields are stripped via `{ projection: { _id: 0 } }`.

## Coverage Report

Backend code coverage was done using automated testing and exceeded the minimum requirement of 50% code coverage for the backend microservices.

File          | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s
--------------|---------|----------|---------|---------|------------------------
All files     |   90.81 |    81.69 |   97.61 |   96.04 |
 src          |   99.14 |    97.32 |     100 |     100 |
  app.js      |   99.13 |    96.51 |     100 |     100 | 23,50,231
  config.js   |     100 |      100 |     100 |     100 |
 src/db       |   86.95 |    76.92 |      80 |     100 |
  redis.js    |   86.95 |    76.92 |      80 |     100 | 7-10,34
 src/services |   85.06 |    71.76 |     100 |   91.93 |
  nobil.js    |    81.3 |    71.25 |     100 |   89.47 | 21-25,45,69,81,141-142
  sync.js     |     100 |      100 |     100 |     100 |


## Local Development & Testing

```bash
npm ci
npm test                                # Runs Vitest + Supertest with 50% coverage thresholds
npm start                               # Starts server on port 3000 
node --env-file=.env src/server.js      # Starts server on port 3000 with local .env file loaded where things like PORT and API key can be specified.
```
