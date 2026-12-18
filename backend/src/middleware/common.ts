import type { NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';
import { AppError } from '../utils/errors.js';
import { log } from '../utils/logger.js';
import { ConfigError } from '../config/env.js';
import { getPgError, isPgErrorCode, VersionConflictError } from '../db/serialize.js';

export function requestId(req: Request, res: Response, next: NextFunction) {
  const incoming = req.get('x-request-id');
  req.id = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('x-request-id', req.id);
  next();
}

export function accessLog(req: Request, res: Response, next: NextFunction) {
  const start = Date.now();
  res.on('finish', () => {
    // Path only: query strings can carry tokens and search terms.
    log(res.statusCode >= 500 ? 'error' : 'info', 'request', { id: req.id, method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - start, user: req.auth?.userId?.toString() });
  });
  next();
}

export function notFoundApi(_req: Request, res: Response) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such API endpoint.' } });
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  let status = 500;
  let body: Record<string, unknown> = { code: 'INTERNAL', message: 'Something went wrong. Please try again.' };
  if (err instanceof AppError) {
    status = err.status;
    body = { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) };
  } else if (err instanceof ConfigError || (err as any)?.name === 'ConfigError') {
    status = 503;
    body = { code: 'MISCONFIGURED', message: (err as any).message };
  } else if (err instanceof VersionConflictError) {
    status = 409;
    body = { code: 'CONFLICT', message: 'This record was changed by someone else. Refresh and try again.' };
  } else if (isPgErrorCode(err, '40001', '40P01')) {
    status = 409;
    body = { code: 'CONFLICT', message: 'Concurrent update conflict. Refresh and try again.' };
  } else if (isPgErrorCode(err, '23505')) {
    status = 409;
    const pgErr = getPgError(err);
    const detail = String(pgErr?.detail || pgErr?.constraint || '').toLowerCase();
    const match = detail.match(/key \(([^)]+)\)/i);
    const key = match ? match[1].replace(/"/g, '').trim() : '';
    body = { code: 'DUPLICATE', message: `A record with the same ${key || 'value'} already exists.` };
  } else if (isPgErrorCode(err, '23503')) {
    status = 400;
    body = { code: 'BAD_REQUEST', message: 'Referenced record does not exist or is in use.' };
  } else if (isPgErrorCode(err, '23514', '22P02')) {
    status = 400;
    body = { code: 'BAD_REQUEST', message: 'Invalid input.' };
  } else if ((err as any)?.name === 'MulterError') {
    const code = (err as any)?.code;
    status = code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    body = {
      code: code === 'LIMIT_FILE_SIZE' ? 'TOO_LARGE' : 'BAD_REQUEST',
      message: code === 'LIMIT_FILE_SIZE' ? 'Uploaded file exceeds the 5 MB size limit.' : (err as any)?.message || 'Invalid file upload.',
    };
  } else if ((err as any)?.type === 'entity.too.large') {
    status = 413;
    body = { code: 'TOO_LARGE', message: 'Request is too large.' };
  } else if ((err as any)?.type === 'entity.parse.failed') {
    status = 400;
    body = { code: 'BAD_REQUEST', message: 'Malformed JSON body.' };
  } else if (
    isPgErrorCode(err, '57P01', '57P02', '57P03', '08000', '08003', '08006') ||
    ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET'].includes(String((err as any)?.code || (err as any)?.cause?.code || ''))
  ) {
    status = 503;
    body = { code: 'DB_UNAVAILABLE', message: 'The database is not reachable right now.' };
  }
  if (status >= 500) {
    console.error('SERVER ERROR STACK:', (err as any)?.stack);
    log('error', 'unhandled', { id: req.id, path: req.path, name: (err as any)?.name, message: status === 503 ? body.message : (err as any)?.message });
  }
  res.status(status).json({ error: { ...body, requestId: req.id } });
}
