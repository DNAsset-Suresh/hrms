import { Router } from 'express';
import * as controller from '../controllers/workLocation.controller.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

export const workLocationRouter = Router();
workLocationRouter.use(requireAuth);
workLocationRouter.get('/', controller.getWorkLocations);
workLocationRouter.post('/', requireRole('hr'), controller.postWorkLocation);
workLocationRouter.put('/:id', requireRole('hr'), controller.putWorkLocation);
workLocationRouter.post('/:id/assign', requireRole('hr'), controller.postWorkLocationAssign);
