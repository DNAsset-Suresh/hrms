import { Router } from 'express';
import * as controller from '../controllers/notifications.controller.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);
notificationsRouter.get('/', controller.getNotifications);
notificationsRouter.get('/unread-count', controller.getUnreadCount);
notificationsRouter.post('/read-all', controller.postMarkAllRead);
notificationsRouter.post('/:id/read', controller.postMarkRead);
notificationsRouter.delete('/clear-read', controller.deleteClearRead);
notificationsRouter.delete('/:id', controller.deleteNotification);
notificationsRouter.post('/announce', requireRole('hr'), controller.postAnnouncement);
