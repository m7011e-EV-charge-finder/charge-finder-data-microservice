import { getChargersCollection } from '../db/mongo.js';
import { fetchNobilStations } from './nobil.js';

const BATCH_SIZE = 500;
const DEFAULT_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours

export async function syncNobilData() {
  const collection = getChargersCollection();
  const stations = await fetchNobilStations();

  let upserted = 0;
  let modified = 0;

  for (let i = 0; i < stations.length; i += BATCH_SIZE) {
    const batch = stations.slice(i, i + BATCH_SIZE);
    const ops = batch.map((station) => ({
      updateOne: {
        filter: { id: station.id },
        update: { $set: station },
        upsert: true,
      },
    }));

    const result = await collection.bulkWrite(ops, { ordered: false });
    upserted += result.upsertedCount;
    modified += result.modifiedCount;
  }

  console.log(
    `NOBIL sync complete: ${stations.length} stations (${upserted} inserted, ${modified} updated)`
  );
  return { total: stations.length, upserted, modified };
}

export function startBackgroundSync(intervalMs = DEFAULT_INTERVAL_MS) {
  const runIfNeeded = async () => {
    try {
      const count = await getChargersCollection().estimatedDocumentCount();
      if (count === 0) {
        console.log('MongoDB chargers collection is empty — starting initial NOBIL sync...');
        await syncNobilData();
      } else {
        console.log(`MongoDB already has ${count} chargers — skipping initial sync`);
      }
    } catch (err) {
      console.error('Initial NOBIL sync failed:', err.message);
    }
  };

  runIfNeeded();

  const timer = setInterval(async () => {
    try {
      await syncNobilData();
    } catch (err) {
      console.error('Scheduled NOBIL sync failed:', err.message);
    }
  }, intervalMs);

  timer.unref();
  return timer;
}
