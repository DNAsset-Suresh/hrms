import { Schema, model } from 'mongoose';
import { ObjectId, dateOnly, opts } from './common.js';

export const TASK_PRIORITIES = ['Low', 'Medium', 'High'] as const;
export const TASK_STATUSES = ['Open', 'In Progress', 'Completed'] as const;

const taskSchema = new Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, default: '', trim: true, maxlength: 2000 },
    assignedTo: { type: ObjectId, ref: 'Employee', required: true },
    assignedByUserId: { type: ObjectId, ref: 'User', required: true },
    assignedByEmployeeId: { type: ObjectId, ref: 'Employee', default: null },
    assignedByName: { type: String, required: true },
    assignedByRole: { type: String, enum: ['hr', 'manager'], required: true },
    assignedDate: { ...dateOnly, required: true },
    dueDate: { ...dateOnly, required: true },
    priority: { type: String, enum: TASK_PRIORITIES, default: 'Medium' },
    status: { type: String, enum: TASK_STATUSES, default: 'Open' },
    completedAt: { type: Date, default: null },
  },
  opts,
);

taskSchema.index({ assignedTo: 1, status: 1, dueDate: 1 });
taskSchema.index({ assignedByEmployeeId: 1, createdAt: -1 });
taskSchema.index({ createdAt: -1 });

export const Task = model('Task', taskSchema);
