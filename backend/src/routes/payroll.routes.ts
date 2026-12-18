import { Router } from 'express';
import * as controller from '../controllers/payroll.controller.js';
import { requireAuth, requireEmployee, requirePermission, requireRole } from '../middleware/auth.js';

export const payrollRouter = Router();
payrollRouter.use(requireAuth);
payrollRouter.get('/runs', requireRole('hr'), requirePermission('payroll', 'view'), controller.getRuns);
payrollRouter.post('/runs', requireRole('hr'), requirePermission('payroll', 'create'), controller.postRuns);
payrollRouter.get('/runs/:id', requireRole('hr'), requirePermission('payroll', 'view'), controller.getRunsById);
payrollRouter.post('/runs/:id/recalculate', requireRole('hr'), requirePermission('payroll', 'edit'), controller.postRunsByIdRecalculate);
payrollRouter.post('/runs/:id/lock', requireRole('hr'), requirePermission('payroll', 'approve'), controller.postRunsByIdLock);
payrollRouter.delete('/runs/:id', requireRole('hr'), requirePermission('payroll', 'delete'), controller.deleteRunsById);
payrollRouter.get('/adjustments', requireRole('hr'), requirePermission('payroll', 'view'), controller.getAdjustments);
payrollRouter.post('/adjustments', requireRole('hr'), requirePermission('payroll', 'create'), controller.postAdjustments);
payrollRouter.patch('/adjustments/:id', requireRole('hr'), requirePermission('payroll', 'edit'), controller.patchAdjustmentsById);
payrollRouter.post('/adjustments/:id/cancel', requireRole('hr'), requirePermission('payroll', 'edit'), controller.postAdjustmentsByIdCancel);
payrollRouter.delete('/adjustments/:id', requireRole('hr'), requirePermission('payroll', 'delete'), controller.deleteAdjustmentsById);
payrollRouter.get('/payslips', requireEmployee, controller.getPayslips);
payrollRouter.get('/payslips/:lineId', controller.getPayslipsByLineId);
payrollRouter.get('/rules', requireRole('hr'), requirePermission('payroll', 'view'), controller.getRules);
payrollRouter.post('/rules', requireRole('hr'), requirePermission('payroll', 'edit'), controller.postRules);
payrollRouter.get('/compliance', requireRole('hr'), requirePermission('payroll', 'view'), controller.getCompliance);
payrollRouter.post('/compliance/:period/:kind/filed', requireRole('hr'), requirePermission('payroll', 'approve'), controller.postComplianceByPeriodByKindFiled);
payrollRouter.get('/compliance/:period/export/:kind', requireRole('hr'), requirePermission('payroll', 'view'), controller.getComplianceByPeriodExportByKind);

// Off-cycle, Supplemental & History
payrollRouter.get('/history', requireRole('hr'), requirePermission('payroll', 'view'), controller.getPayrollHistory);
payrollRouter.get('/special', requireRole('hr'), requirePermission('payroll', 'view'), controller.getSpecialRuns);
payrollRouter.get('/special/:id', requireRole('hr'), requirePermission('payroll', 'view'), controller.getSpecialRunById);
payrollRouter.post('/special/preview-offcycle', requireRole('hr'), requirePermission('payroll', 'view'), controller.postPreviewOffcycle);
payrollRouter.post('/special/offcycle', requireRole('hr'), requirePermission('payroll', 'create'), controller.postOffcycleRun);
payrollRouter.post('/special/preview-supplemental', requireRole('hr'), requirePermission('payroll', 'view'), controller.postPreviewSupplemental);
payrollRouter.post('/special/supplemental', requireRole('hr'), requirePermission('payroll', 'create'), controller.postSupplementalRun);
payrollRouter.patch('/special/:id', requireRole('hr'), requirePermission('payroll', 'edit'), controller.patchSpecialRun);
payrollRouter.post('/special/:id/:action', requireRole('hr'), requirePermission('payroll', 'approve'), controller.postSpecialRunAction);
payrollRouter.delete('/special/:id', requireRole('hr'), requirePermission('payroll', 'delete'), controller.deleteSpecialRun);
