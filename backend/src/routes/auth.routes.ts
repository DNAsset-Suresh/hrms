import { Router } from 'express';
import * as controller from '../controllers/auth.controller.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

export const authRouter = Router();
authRouter.post('/login', controller.postLogin);
authRouter.post('/logout', controller.postLogout);
authRouter.get('/me', requireAuth, controller.getMe);
authRouter.post('/password', requireAuth, controller.postPassword);
authRouter.post('/setup', controller.postSetup);
export const usersRouter = Router();
usersRouter.use(requireAuth, requireRole('hr'));
usersRouter.get('/', controller.getRoot);
usersRouter.post('/', controller.postCreateUser);
usersRouter.post('/provision', controller.postProvisionUser);
usersRouter.post('/:id/invite', controller.postByIdInvite);
usersRouter.patch('/:id', controller.patchById);
