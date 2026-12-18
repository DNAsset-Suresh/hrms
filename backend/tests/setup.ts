import crypto from 'node:crypto';

/**
 * Tests run against a real PostgreSQL database whose name must end in _test.
 * Nothing here is mocked except outbound services that are switched off
 * (storage, AI, email).
 */
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/dnasset_hrms_test';
process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');
process.env.APP_ORIGIN = 'http://localhost:5173';
for (const k of ['STORAGE_BUCKET', 'STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY', 'ANTHROPIC_API_KEY']) delete process.env[k];
const dbName = new URL(process.env.DATABASE_URL).pathname.replace(/^\//, '');
if (!/_test$/.test(dbName)) throw new Error('Refusing to run tests against a database whose name does not end in _test.');
