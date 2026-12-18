import { Schema, model } from 'mongoose';
import { ObjectId, opts } from './common.js';

export const NOTIFICATION_TYPES = [
  'task_assigned',
  'task_completed',
  'task_reminder',
  'onboarding_task',
  'leave_decision',
  'announcement',
  'hr_update',
  'work_progress',
  'work_issue',
  'exit_update',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

const notificationSchema = new Schema(
  {
    recipientEmployeeId: { type: ObjectId, ref: 'Employee', required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    title: { type: String, required: true, trim: true, maxlength: 160 },
    message: { type: String, required: true, trim: true, maxlength: 600 },
    relatedEntity: { type: String, default: '' },
    relatedId: { type: String, default: '' },
    actionUrl: { type: String, default: '' },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
    read: { type: Boolean, default: false },
    readAt: { type: Date, default: null },
    dedupeKey: { type: String },
  },
  opts,
);

notificationSchema.index({ recipientEmployeeId: 1, createdAt: -1 });
notificationSchema.index({ recipientEmployeeId: 1, read: 1, createdAt: -1 });
notificationSchema.index(
  { recipientEmployeeId: 1, dedupeKey: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string', $gt: '' } } },
);

export const Notification = model('Notification', notificationSchema);
