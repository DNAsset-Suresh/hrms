import { Router } from 'express';
import * as controller from '../controllers/health.controller.js';

export const healthRouter = Router();
healthRouter.get('/health', controller.getHealth);
healthRouter.get('/ready', controller.getReady);
