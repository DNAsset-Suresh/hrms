import type { RequestHandler } from 'express';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { storedFiles } from '../db/schema/index.js';
import { ctx } from '../middleware/context.js';
import { isHR } from '../services/access.js';
import { audit } from '../services/audit.js';
import { canDownload, FILE_TYPES, MAX_FILE_BYTES } from '../services/files.js';
import { headObject, readLocalDownload, signedDownload, signedUpload, storageEnabled, writeLocalUpload } from '../services/storage.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { objectId, parse, reqStr, z } from '../validators/common.js';

/** GET /api/v1/files/status */
export const getStatus: RequestHandler = (_req, res) => {
  res.json({ enabled: storageEnabled(), maxBytes: MAX_FILE_BYTES, types: FILE_TYPES });
};

/** POST /api/v1/files/upload-url */
export const postUploadUrl: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(
    z.object({
      purpose: z.enum(['receipt', 'resume', 'document', 'case', 'logo', 'work_report', 'exit']),
      filename: reqStr(150),
      contentType: z.string().max(100),
      size: z.number().int().min(1).max(MAX_FILE_BYTES, 'Files must be 5 MB or smaller.'),
    }),
    req.body,
  );
  if (!FILE_TYPES[b.purpose].includes(b.contentType)) throw badRequest(`This file type is not allowed. Allowed: ${FILE_TYPES[b.purpose].join(', ')}`);
  if ((b.purpose === 'resume' || b.purpose === 'logo') && !isHR(c)) throw forbidden();
  if (!c.employeeId && ['receipt', 'case', 'document', 'work_report'].includes(b.purpose)) throw forbidden();
  const ext = b.filename.includes('.') ? b.filename.split('.').pop()!.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) : 'bin';
  const key = `${b.purpose}/${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.${ext}`;
  const url = await signedUpload(key, b.contentType, b.size); // throws 503 when storage is not configured
  const db = getDb();
  const [f] = await db
    .insert(storedFiles)
    .values({
      key,
      purpose: b.purpose,
      filename: b.filename,
      contentType: b.contentType,
      size: b.size,
      uploadedBy: c.userId,
      ownerEmployeeId: c.employeeId ?? null,
      status: 'pending',
    })
    .returning();
  res.status(201).json({ fileId: f.id, uploadUrl: url, method: 'PUT', headers: { 'Content-Type': b.contentType } });
};

/** Confirms the object really exists with the declared size/type before it can be attached.
 * POST /api/v1/files/:id/complete
 */
export const postByIdComplete: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [f] = await db.select().from(storedFiles).where(eq(storedFiles.id, id)).limit(1);
  if (!f || String(f.uploadedBy) !== String(c.userId)) throw notFound('File');
  const h = await headObject(f.key).catch(() => null);
  if (!h) throw badRequest('Upload not found in storage. Please try again.');
  if (h.size !== f.size || (h.contentType && h.contentType !== f.contentType)) throw badRequest('Uploaded file does not match what was declared.');
  await db.update(storedFiles).set({ status: 'uploaded', updatedAt: new Date() }).where(eq(storedFiles.id, f.id));
  res.json({ fileId: f.id, filename: f.filename, size: f.size });
};

/** GET /api/v1/files/:id/download */
export const getByIdDownload: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [f] = await db.select().from(storedFiles).where(eq(storedFiles.id, id)).limit(1);
  if (!f || f.status !== 'uploaded' || !(await canDownload(c, f))) throw notFound('File');
  const url = await signedDownload(f.key, f.filename);
  if (f.purpose !== 'logo') await audit(req, 'File downloaded', 'StoredFile', f.id, { purpose: f.purpose });
  res.json({ url, expiresInSeconds: 120 });
};

/** PUT /api/v1/files/local-upload (signed local storage fallback) */
export const putLocalUpload: RequestHandler = async (req, res) => {
  const key = String(req.query.key || '');
  const contentType = String(req.query.ct || '');
  const size = Number(req.query.size || 0);
  const exp = Number(req.query.exp || 0);
  const sig = String(req.query.sig || '');
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  await writeLocalUpload({ key, contentType, size, exp, sig, body });
  res.status(200).json({ ok: true });
};

/** GET /api/v1/files/local-download (signed local storage fallback) */
export const getLocalDownload: RequestHandler = async (req, res) => {
  const key = String(req.query.key || '');
  const filename = String(req.query.fn || 'download');
  const exp = Number(req.query.exp || 0);
  const sig = String(req.query.sig || '');
  const { data, filename: safe } = await readLocalDownload({ key, filename, exp, sig });
  res.setHeader('Content-Disposition', `attachment; filename="${safe}"`);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.send(data);
};
