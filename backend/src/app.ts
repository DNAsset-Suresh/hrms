// Polyfill browser globals required by pdfjs-dist / pdf-parse in headless Node.js
if (typeof (globalThis as any).DOMMatrix === 'undefined') {
  (globalThis as any).DOMMatrix = class DOMMatrix {};
}
if (typeof (globalThis as any).ImageData === 'undefined') {
  (globalThis as any).ImageData = class ImageData {};
}
if (typeof (globalThis as any).Path2D === 'undefined') {
  (globalThis as any).Path2D = class Path2D {};
}

import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { connectDb } from './config/db.js';
import { loadEnv } from './config/env.js';
import { accessLog, errorHandler, notFoundApi, requestId } from './middleware/common.js';
import { csrf, loadSession } from './middleware/auth.js';
import { apiRouter } from './routes/index.js';
import { healthRouter } from './routes/health.routes.js';
import { getLocalDownload, putLocalUpload } from './controllers/files.controller.js';

/**
 * Express application. Business logic lives in services/; this file only wires
 * middleware so the same app runs locally (backend/src/server.ts) and on Vercel
 * (api/index.ts).
 */
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestId);
  app.use(
    (helmet as any)({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '25mb' }));
  app.use(cookieParser());
  app.use(accessLog);
  const sendOk = (_req: express.Request, res: express.Response) => {
    res.json({ status: 'ok', service: 'dnasset-hrms', time: new Date().toISOString() });
  };
  app.get('/', sendOk);
  app.get('/api', sendOk);
  app.get('/api/index', sendOk);
  app.get('/health', sendOk);
  app.use('/api', healthRouter);
  // Everything below needs the database.
  app.use('/api', async (_req, _res, next) => {
    try {
      loadEnv();
      await connectDb();
      next();
    } catch (e) {
      next(e);
    }
  });
  app.put('/api/v1/files/local-upload', express.raw({ type: '*/*', limit: '6mb' }), putLocalUpload);
  app.get('/api/v1/files/local-download', getLocalDownload);
  app.use('/api/v1', loadSession, csrf, apiRouter);
  app.use(notFoundApi);
  app.use(errorHandler);
  return app;
}

const defaultApp = createApp();
export default defaultApp;
