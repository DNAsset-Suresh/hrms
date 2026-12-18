import { Router } from 'express';
import * as controller from '../controllers/workReports.controller.js';
import { requireAuth, requireEmployee, requireRole } from '../middleware/auth.js';

export const workReportsRouter = Router();
workReportsRouter.use(requireAuth);
workReportsRouter.get('/', controller.getWorkReports);
workReportsRouter.get('/:id', controller.getWorkReportById);
workReportsRouter.post('/progress', requireEmployee, controller.postWorkProgress);
workReportsRouter.post('/issues', requireEmployee, controller.postWorkIssue);
workReportsRouter.post('/:id/respond', requireRole('hr', 'manager'), controller.postWorkReportRespond);
