import crypto from 'node:crypto';

/**
 * Tests run against a real MongoDB replica set (transactions need one) in a
 * dedicated database whose name must end in _test. Nothing here is mocked
 * except outbound services that are switched off (storage, AI, email).
 */
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true';
process.env.MONGODB_DB = process.env.TEST_MONGODB_DB || 'dnasset_hrms_test';
process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');
process.env.APP_ORIGIN = 'http://localhost:5173';
for (const k of ['STORAGE_BUCKET', 'STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY', 'ANTHROPIC_API_KEY']) delete process.env[k];
if (!/_test$/.test(process.env.MONGODB_DB)) throw new Error('Refusing to run tests against a database whose name does not end in _test.');
