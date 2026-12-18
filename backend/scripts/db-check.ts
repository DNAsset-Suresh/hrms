import mongoose from 'mongoose';
import { connect, done, safe } from './_common.js';

// Explicit connection check: ping only, never prints the URI.
try {
  const env = await connect();
  const r = await mongoose.connection.db!.admin().command({ ping: 1 });
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  const cols = await mongoose.connection.db!.listCollections({}, { nameOnly: true }).toArray();
  console.info(`OK: ping=${r.ok} database="${env.mongoDb}" replicaSet=${hello.setName ? 'yes' : 'no'} collections=${cols.length}`);
  if (!hello.setName) console.warn('Warning: transactions need a replica set. Atlas clusters are replica sets; a standalone local mongod is not.');
  await done(0);
} catch (e) {
  console.error(`FAILED: ${safe(e)}`);
  console.error('Check: MONGODB_URI in .env, URL-encoded password, Atlas Network Access (your IP), database user privileges, DNS for mongodb+srv.');
  await done(1);
}
