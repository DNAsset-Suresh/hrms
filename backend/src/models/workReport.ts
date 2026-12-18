import { Schema, model } from 'mongoose';
import { ObjectId, dateOnly, opts } from './common.js';

export const WORK_REPORT_KINDS = ['progress', 'issue'] as const;
export const WORK_REPORT_STATUSES = ['Pending', 'In Progress', 'Resolved'] as const;
export const ISSUE_CATEGORIES = [
  'Work Issue',
  'Blocker / Delay',
  'Resource / Material',
  'Technical Support',
  'Assistance Needed',
] as const;

const responseSchema = new Schema(
  {
    byUserId: { type: ObjectId, ref: 'User', required: true },
    byName: { type: String, required: true },
    byRole: { type: String, required: true },
    text: { type: String, required: true, trim: true, maxlength: 2000 },
    at: { type: Date, default: Date.now },
  },
  { _id: true },
);

const workReportSchema = new Schema(
  {
    kind: { type: String, enum: WORK_REPORT_KINDS, required: true },
    employeeId: { type: ObjectId, ref: 'Employee', required: true },
    taskId: { type: ObjectId, ref: 'Task', default: null },
    taskTitle: { type: String, default: '', trim: true, maxlength: 200 },
    reportDate: { ...dateOnly, required: true },
    // Work progress fields
    completionPct: { type: Number, min: 0, max: 100, default: null },
    remarks: { type: String, default: '', trim: true, maxlength: 1000 },
    // Issue & additional requirement fields
    issueCategory: { type: String, enum: ['', ...ISSUE_CATEGORIES], default: '' },
    title: { type: String, default: '', trim: true, maxlength: 200 },
    description: { type: String, required: true, trim: true, maxlength: 4000 },
    attachmentFileId: { type: ObjectId, ref: 'StoredFile', default: null },
    // HR review & tracking
    status: { type: String, enum: WORK_REPORT_STATUSES, default: 'Pending' },
    responses: [responseSchema],
    reviewedBy: { type: ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
  },
  opts,
);

workReportSchema.index({ employeeId: 1, createdAt: -1 });
workReportSchema.index({ kind: 1, status: 1, createdAt: -1 });
workReportSchema.index({ status: 1, createdAt: -1 });

export const WorkReport = model('WorkReport', workReportSchema);
