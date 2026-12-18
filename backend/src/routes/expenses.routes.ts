import { Router } from 'express';
import * as controller from '../controllers/expenses.controller.js';
import { requireAuth, requireEmployee } from '../middleware/auth.js';

export const expensesRouter = Router();
expensesRouter.use(requireAuth);
expensesRouter.get('/policy', controller.getPolicy);
expensesRouter.get('/', controller.getRoot);
expensesRouter.post('/', requireEmployee, controller.postRoot);
expensesRouter.post('/:id/:action', controller.postByIdByAction);
expensesRouter.get('/:id', controller.getById);
