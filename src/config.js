export const config = {
  port: Number(process.env.PORT) || 3000,
  mongo: {
    host: process.env.MONGODB_HOST || 'localhost',
    port: process.env.MONGODB_PORT || '27017',
    user: process.env.MONGO_INITDB_ROOT_USERNAME || 'local_admin',
    password: process.env.MONGO_INITDB_ROOT_PASSWORD || 'local_password',
    database: process.env.MONGODB_DATABASE || 'chargefinder',
  },
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: Number(process.env.REDIS_PORT) || 6379,
    password: process.env.REDIS_PASSWORD || 'local_redis_pw',
    ttlSeconds: Number(process.env.REDIS_CACHE_TTL) || 3600,
  },
  nobil: {
    baseUrl: process.env.NOBIL_API_BASE_URL || 'https://nobil.no/api/server',
    apiKey: process.env.NOBIL_API_KEY || '',
    countryCode: process.env.NOBIL_COUNTRY_CODE || 'SWE',
  },
};
