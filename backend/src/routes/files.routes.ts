import { Router } from 'express';
import * as controller from '../controllers/files.controller.js';
import { requireAuth } from '../middleware/auth.js';

export const filesRouter = Router();
filesRouter.use(requireAuth);
filesRouter.get('/status', controller.getStatus);
filesRouter.post('/upload-url', controller.postUploadUrl);
filesRouter.post('/:id/complete', controller.postByIdComplete);
filesRouter.get('/:id/download', controller.getByIdDownload);
