import mongoose from 'mongoose';
import '../src/models/index.js';
import { connect, done, safe } from './_common.js';

// Creates collections and indexes declared in the schemas (safe to re-run; never drops data).
try {
  const env = await connect();
  for (const name of mongoose.modelNames()) {
    const m = mongoose.model(name);
    await m.createCollection().catch(() => undefined);
    await m.createIndexes();
    console.info(`indexes ok: ${m.collection.name}`);
  }
  console.info(`Done for database "${env.mongoDb}".`);
  await done(0);
} catch (e) {
  console.error(`FAILED: ${safe(e)}`);
  await done(1);
}
