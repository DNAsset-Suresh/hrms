import { Router } from 'express';
import { authRouter, usersRouter } from './auth.routes.js';
import { employeesRouter } from './employees.routes.js';
import { timeRouter } from './time.routes.js';
import { workLocationRouter } from './workLocation.routes.js';
import { expensesRouter } from './expenses.routes.js';
import { approvalsRouter } from './approvals.routes.js';
import { payrollRouter } from './payroll.routes.js';
import { compensationRouter } from './compensation.routes.js';
import { talentRouter } from './talent.routes.js';
import { growthRouter } from './growth.routes.js';
import { workplaceRouter } from './workplace.routes.js';
import { adminRouter } from './admin.routes.js';
import { dashboardRouter } from './dashboard.routes.js';
import { filesRouter } from './files.routes.js';
import { notificationsRouter } from './notifications.routes.js';
import { tasksRouter } from './tasks.routes.js';
import { workReportsRouter } from './workReports.routes.js';

export const apiRouter = Router();
apiRouter.use('/auth', authRouter);
apiRouter.use('/users', usersRouter);
apiRouter.use('/employees', employeesRouter);
apiRouter.use('/', timeRouter); // /attendance, /leave, /holidays
apiRouter.use('/work-locations', workLocationRouter);
apiRouter.use('/expenses', expensesRouter);
apiRouter.use('/approvals', approvalsRouter);
apiRouter.use('/payroll', payrollRouter);
apiRouter.use('/compensation', compensationRouter);
apiRouter.use('/talent', talentRouter);
apiRouter.use('/', growthRouter); // /performance, /learning
apiRouter.use('/', workplaceRouter); // /cases, /assets, /exits
apiRouter.use('/admin', adminRouter);
apiRouter.use('/', dashboardRouter); // /dashboard, /analytics
apiRouter.use('/files', filesRouter);
apiRouter.use('/notifications', notificationsRouter);
apiRouter.use('/tasks', tasksRouter);
apiRouter.use('/work-reports', workReportsRouter);
