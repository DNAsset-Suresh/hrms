import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { headObject, readLocalDownload, signedDownload, signedUpload, storageEnabled, writeLocalUpload } from '../src/services/storage.js';

const testKey = 'receipt/2026-12/test-receipt-upload.pdf';

beforeAll(() => {
  process.env.MONGODB_URI ||= 'mongodb://localhost:27017/test';
  process.env.MONGODB_DB ||= 'test';
  process.env.SESSION_SECRET ||= 'test-session-secret-at-least-32-chars-long';
});

afterAll(async () => {
  await fs.rm(path.resolve(process.cwd(), 'uploads', testKey), { force: true }).catch(() => {});
});

describe('Local file storage fallback', () => {
  it('enables storage and round-trips signed upload, headObject, and download', async () => {
    expect(storageEnabled()).toBe(true);
    const payload = Buffer.from('%PDF-1.4 test receipt');
    const uploadUrl = await signedUpload(testKey, 'application/pdf', payload.length);
    const upQuery = new URL(uploadUrl, 'http://localhost').searchParams;

    await writeLocalUpload({
      key: upQuery.get('key')!,
      contentType: upQuery.get('ct')!,
      size: Number(upQuery.get('size')),
      exp: Number(upQuery.get('exp')),
      sig: upQuery.get('sig')!,
      body: payload,
    });

    const head = await headObject(testKey);
    expect(head.size).toBe(payload.length);

    const downloadUrl = await signedDownload(testKey, 'receipt.pdf');
    const dlQuery = new URL(downloadUrl, 'http://localhost').searchParams;
    const downloaded = await readLocalDownload({
      key: dlQuery.get('key')!,
      filename: dlQuery.get('fn')!,
      exp: Number(dlQuery.get('exp')),
      sig: dlQuery.get('sig')!,
    });

    expect(downloaded.filename).toBe('receipt.pdf');
    expect(downloaded.data.equals(payload)).toBe(true);
  });
});
