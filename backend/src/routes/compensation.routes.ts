import { Router } from 'express';
import * as controller from '../controllers/compensation.controller.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

export const compensationRouter = Router();
compensationRouter.use(requireAuth);
compensationRouter.get('/calculator', controller.getCalculator);
compensationRouter.get('/employee/:id', controller.getEmployeeById);
compensationRouter.post('/revisions', requireRole('hr'), controller.postRevisions);
compensationRouter.get('/revisions', requireRole('hr'), controller.getRevisions);
compensationRouter.get('/benefits', controller.getBenefits);
compensationRouter.post('/benefits', requireRole('hr'), controller.postBenefits);
compensationRouter.patch('/benefits/:planId', requireRole('hr'), controller.patchBenefitsByPlanId);
compensationRouter.delete('/benefits/:planId', requireRole('hr'), controller.deleteBenefitsByPlanId);
compensationRouter.post('/benefits/:planId/enroll', controller.postBenefitsByPlanIdEnroll);
compensationRouter.post('/benefits/:planId/leave', controller.postBenefitsByPlanIdLeave);
