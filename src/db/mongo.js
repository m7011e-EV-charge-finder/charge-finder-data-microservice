import { MongoClient } from 'mongodb';
import { config } from '../config.js';

let client;
let chargersCollection;

export async function connectMongo() {
  if (chargersCollection) return chargersCollection;

  const { user, password, host, port, database } = config.mongo;
  const uri = `mongodb://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}?authSource=admin`;

  client = new MongoClient(uri);
  await client.connect();

  const db = client.db(database);
  chargersCollection = db.collection('chargers');

  await Promise.all([
    chargersCollection.createIndex({ id: 1 }, { unique: true }),
    chargersCollection.createIndex({ city: 1 }),
    chargersCollection.createIndex({ connectors: 1 }),
    chargersCollection.createIndex({ maxPowerKw: 1 }),
    chargersCollection.createIndex({ numberOfPoints: 1 }),
    chargersCollection.createIndex({ open24h: 1 }),
    chargersCollection.createIndex({ paymentMethods: 1 }),
    chargersCollection.createIndex({ isCompanyOnly: 1 }),
    chargersCollection.createIndex({ location: '2dsphere' }),
  ]);

  return chargersCollection;
}

export function getChargersCollection() {
  if (!chargersCollection) {
    throw new Error('MongoDB not connected yet');
  }
  return chargersCollection;
}

export async function closeMongo() {
  if (client) {
    await client.close();
    client = null;
    chargersCollection = null;
  }
}
