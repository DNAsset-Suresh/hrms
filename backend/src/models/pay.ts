import { Schema, model } from 'mongoose';
import { ObjectId, dateOnly, opts } from './common.js';

/** Effective-dated statutory rule set. Values are configuration, not certified law. */
const ruleSchema = new Schema(
  {
    effectiveFrom: { ...dateOnly, required: true, unique: true },
    effectiveTo: { ...dateOnly, default: '' },
    rules: { type: Schema.Types.Mixed, required: true },
    ruleMeta: { type: Schema.Types.Mixed, default: null },
    source: { type: String, required: true },
    notes: { type: String, default: '' },
    verified: { type: Boolean, default: false },
    createdBy: { type: ObjectId, ref: 'User' },
  },
  opts,
);
export const StatutoryRuleSet = model('StatutoryRuleSet', ruleSchema);

const runSchema = new Schema(
  {
    period: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    kind: { type: String, enum: ['Regular', 'Adjustment', 'Off-cycle', 'Supplemental'], default: 'Regular' },
    status: {
      type: String,
      enum: ['Draft', 'Pending Approval', 'Approved', 'Processing', 'Paid', 'Rejected', 'Failed', 'Locked'],
      default: 'Draft',
    },
    runCode: String,
    title: String,
    paymentType: String,
    paymentDate: dateOnly,
    amountMode: String,
    reason: String,
    hrNotes: String,
    attachmentFileId: { type: ObjectId, ref: 'StoredFile' },
    paymentRef: String,
    paidAt: Date,
    failureReason: String,
    rejectionReason: String,
    approvalHistory: [
      {
        action: String,
        by: { type: ObjectId, ref: 'User' },
        byName: String,
        at: Date,
        note: String,
      },
    ],
    ruleSetId: { type: ObjectId, ref: 'StatutoryRuleSet' },
    ruleSnapshot: Schema.Types.Mixed,
    totals: Schema.Types.Mixed,
    calculatedAt: Date,
    calculatedBy: { type: ObjectId, ref: 'User' },
    lockedAt: Date,
    lockedBy: { type: ObjectId, ref: 'User' },
    note: String,
  },
  opts,
);
runSchema.index({ period: 1 }, { unique: true, partialFilterExpression: { kind: 'Regular' } });
runSchema.index({ kind: 1, createdAt: -1 });
export const PayrollRun = model('PayrollRun', runSchema);

const lineSchema = new Schema(
  {
    runId: { type: ObjectId, ref: 'PayrollRun', required: true },
    period: { type: String, required: true },
    kind: { type: String, enum: ['Regular', 'Off-cycle', 'Supplemental'], default: 'Regular' },
    runCode: String,
    title: String,
    paymentType: String,
    paymentDate: String,
    paymentRef: String,
    paidAt: Date,
    amountMode: String,
    outstandingBalancePaise: Number,
    status: {
      type: String,
      enum: ['Draft', 'Pending Approval', 'Approved', 'Processing', 'Paid', 'Rejected', 'Failed', 'Locked'],
      default: 'Draft',
    },
    employeeId: { type: ObjectId, ref: 'Employee', required: true },
    // Snapshot of identity and compensation at calculation time (immutable once locked).
    snapshot: Schema.Types.Mixed,
    daysInPeriod: Number,
    eligibleDays: Number,
    lopDays: Number,
    paidDays: Number,
    earnings: Schema.Types.Mixed, // { basic, hra, special } paise
    grossPaise: Number,
    reimbursementPaise: Number,
    expenseIds: [{ type: ObjectId, ref: 'Expense' }],
    deductions: Schema.Types.Mixed, // { pf, esi, pt, tds }
    employer: Schema.Types.Mixed, // { epf, eps, esi }
    totalDeductionsPaise: Number,
    netPaise: Number,
    warnings: [String],
  },
  opts,
);
lineSchema.index({ runId: 1, employeeId: 1 }, { unique: true });
lineSchema.index({ employeeId: 1, period: 1 });
export const PayrollLine = model('PayrollLine', lineSchema);

const filingSchema = new Schema(
  {
    period: { type: String, required: true },
    kind: { type: String, required: true },
    label: String,
    dueDate: dateOnly,
    status: { type: String, enum: ['Pending', 'Filed'], default: 'Pending' },
    reference: String,
    filedOn: dateOnly,
    byUserId: { type: ObjectId, ref: 'User' },
  },
  opts,
);
filingSchema.index({ period: 1, kind: 1 }, { unique: true });
export const ComplianceFiling = model('ComplianceFiling', filingSchema);

export const EXPENSE_STATUS = ['Submitted', 'Approved', 'Rejected', 'Paid', 'Cancelled'] as const;
const expenseSchema = new Schema(
  {
    employeeId: { type: ObjectId, ref: 'Employee', required: true },
    category: { type: String, required: true },
    date: { ...dateOnly, required: true },
    amountPaise: { type: Number, required: true, min: 1 },
    description: { type: String, required: true },
    receiptFileId: { type: ObjectId, ref: 'StoredFile' },
    warnings: [String],
    status: { type: String, enum: EXPENSE_STATUS, default: 'Submitted' },
    reviewerId: { type: ObjectId, ref: 'User' },
    decidedAt: Date,
    decisionReason: String,
    // Exactly-once payment: set by a conditional update from Approved -> Paid.
    payment: {
      via: { type: String, enum: ['payroll', 'direct', 'settlement'] },
      ref: String,
      at: Date,
      byUserId: { type: ObjectId, ref: 'User' },
    },
    // Reserved by a draft payroll run; cleared on recalculation.
    reservedByRunId: { type: ObjectId, ref: 'PayrollRun', default: null },
  },
  opts,
);
expenseSchema.index({ employeeId: 1, status: 1 });
expenseSchema.index({ status: 1, createdAt: -1 });
export const Expense = model('Expense', expenseSchema);

/** Explicit correction workflow for locked payroll: applied once in the next regular run. */
const adjSchema = new Schema(
  {
    employeeId: { type: ObjectId, ref: 'Employee', required: true },
    sourcePeriod: { type: String, required: true },
    amountPaise: { type: Number, required: true }, // positive = arrears, negative = recovery
    reason: { type: String, required: true },
    status: { type: String, enum: ['Pending', 'Applied', 'Cancelled'], default: 'Pending' },
    appliedRunId: { type: ObjectId, ref: 'PayrollRun' },
    createdBy: { type: ObjectId, ref: 'User' },
  },
  opts,
);
adjSchema.index({ status: 1, employeeId: 1 });
export const PayrollAdjustment = model('PayrollAdjustment', adjSchema);
