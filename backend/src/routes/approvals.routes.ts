import { Router } from 'express';
import * as controller from '../controllers/approvals.controller.js';
import { requireAuth } from '../middleware/auth.js';

export const approvalsRouter = Router();
approvalsRouter.use(requireAuth);
approvalsRouter.get('/', controller.getRoot);
