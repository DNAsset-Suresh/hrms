import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadEnv } from '../config/env.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';

/**
 * Private file storage: uses S3-compatible object storage when STORAGE_*
 * variables are configured, or falls back to signed local disk storage.
 */
let client: S3Client | null = null;

export function storageEnabled() {
  return true;
}

function s3() {
  const cfg = loadEnv().storage;
  if (!cfg) return null;
  client ??= new S3Client({
    region: cfg.region,
    endpoint: cfg.endpoint,
    forcePathStyle: cfg.forcePathStyle,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  });
  return { c: client, bucket: cfg.bucket };
}

function localRoot() {
  return process.env.VERCEL ? '/tmp/dnasset-uploads' : path.resolve(process.cwd(), 'uploads');
}

function safeLocalPath(key: string) {
  const base = localRoot();
  const resolved = path.resolve(base, key);
  if (!resolved.startsWith(base + path.sep)) throw badRequest('Invalid file path.');
  return resolved;
}

function signLocal(payload: string) {
  return crypto.createHmac('sha256', loadEnv().sessionSecret).update(payload).digest('hex');
}

function verifyLocal(payload: string, sig: string, exp: number) {
  if (!Number.isFinite(exp) || Date.now() > exp) throw forbidden('Upload/download link has expired.');
  const expected = signLocal(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw forbidden('Invalid storage signature.');
}

export async function signedUpload(key: string, contentType: string, size: number) {
  const remote = s3();
  if (remote) {
    return getSignedUrl(
      remote.c,
      new PutObjectCommand({ Bucket: remote.bucket, Key: key, ContentType: contentType, ContentLength: size }),
      { expiresIn: 300 },
    );
  }
  const exp = Date.now() + 300_000;
  const sig = signLocal(`put|${key}|${contentType}|${size}|${exp}`);
  const q = new URLSearchParams({ key, ct: contentType, size: String(size), exp: String(exp), sig });
  return `/api/v1/files/local-upload?${q.toString()}`;
}

export async function signedDownload(key: string, filename: string) {
  const remote = s3();
  const safe = filename.replace(/[^\w.\- ]/g, '_');
  if (remote) {
    return getSignedUrl(
      remote.c,
      new GetObjectCommand({ Bucket: remote.bucket, Key: key, ResponseContentDisposition: `attachment; filename="${safe}"` }),
      { expiresIn: 120 },
    );
  }
  const exp = Date.now() + 120_000;
  const sig = signLocal(`get|${key}|${safe}|${exp}`);
  const q = new URLSearchParams({ key, fn: safe, exp: String(exp), sig });
  return `/api/v1/files/local-download?${q.toString()}`;
}

export async function headObject(key: string) {
  const remote = s3();
  if (remote) {
    const h = await remote.c.send(new HeadObjectCommand({ Bucket: remote.bucket, Key: key }));
    return { size: h.ContentLength ?? 0, contentType: h.ContentType ?? '' };
  }
  const st = await fs.stat(safeLocalPath(key));
  return { size: st.size, contentType: '' };
}

export async function writeLocalUpload(params: { key: string; contentType: string; size: number; exp: number; sig: string; body: Buffer }) {
  verifyLocal(`put|${params.key}|${params.contentType}|${params.size}|${params.exp}`, params.sig, params.exp);
  if (!Buffer.isBuffer(params.body) || params.body.length !== params.size) {
    throw badRequest('Uploaded file size does not match declared size.');
  }
  const dest = safeLocalPath(params.key);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, params.body);
}

export async function readLocalDownload(params: { key: string; filename: string; exp: number; sig: string }) {
  const safe = params.filename.replace(/[^\w.\- ]/g, '_');
  verifyLocal(`get|${params.key}|${safe}|${params.exp}`, params.sig, params.exp);
  const dest = safeLocalPath(params.key);
  try {
    const data = await fs.readFile(dest);
    return { data, filename: safe };
  } catch {
    throw notFound('File');
  }
}
