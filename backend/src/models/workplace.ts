import { Schema, model } from 'mongoose';
import { ObjectId, dateOnly, opts } from './common.js';

export const CASE_TYPES = ['HR query', 'Payroll query', 'IT', 'Facilities', 'Grievance', 'POSH complaint'] as const;
const caseSchema = new Schema(
  {
    code: { type: String, required: true, unique: true },
    requesterId: { type: ObjectId, ref: 'Employee', required: true },
    type: { type: String, enum: CASE_TYPES, required: true },
    subject: { type: String, required: true },
    details: { type: String, required: true },
    confidential: { type: Boolean, default: false },
    priority: { type: String, enum: ['Low', 'Medium', 'High'], default: 'Medium' },
    assignedToUserId: { type: ObjectId, ref: 'User', default: null },
    status: { type: String, enum: ['Open', 'In progress', 'Resolved', 'Closed'], default: 'Open' },
    notes: [{ byUserId: { type: ObjectId, ref: 'User' }, byName: String, text: String, private: Boolean, at: { type: Date, default: Date.now } }],
    attachmentFileIds: [{ type: ObjectId, ref: 'StoredFile' }],
    resolvedAt: Date,
  },
  opts,
);
caseSchema.index({ requesterId: 1, createdAt: -1 });
export const Case = model('Case', caseSchema);

export const ASSET_STATUS = ['In stock', 'Assigned', 'Under repair', 'Retired'] as const;
const assetSchema = new Schema(
  {
    code: { type: String, required: true, unique: true },
    type: { type: String, required: true },
    model: { type: String, required: true },
    serial: { type: String, required: true, trim: true },
    purchaseDate: dateOnly,
    valuePaise: { type: Number, min: 0, default: 0 },
    status: { type: String, enum: ASSET_STATUS, default: 'In stock' },
    assignedTo: { type: ObjectId, ref: 'Employee', default: null },
    assignedOn: dateOnly,
    history: [{ action: String, employeeId: { type: ObjectId, ref: 'Employee' }, condition: String, note: String, on: dateOnly, byUserId: { type: ObjectId, ref: 'User' }, at: { type: Date, default: Date.now } }],
  },
  opts,
);
assetSchema.index({ serial: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
assetSchema.index({ assignedTo: 1 });
export const Asset = model('Asset', assetSchema);

const exitSchema = new Schema(
  {
    code: { type: String, required: true, unique: true },
    employeeId: { type: ObjectId, ref: 'Employee', required: true },
    type: {
      type: String,
      enum: ['Resignation', 'Termination', 'Retirement', 'Contract End', 'Contract end', 'Absconding', 'Other'],
      required: true,
    },
    reason: { type: String, required: true },
    remarks: { type: String, default: '' },
    initiatedBy: { type: String, enum: ['Employee', 'HR'], required: true },
    submittedOn: { ...dateOnly, required: true },
    proposedLwd: dateOnly,
    expectedLwd: dateOnly,
    lwd: dateOnly,
    actualLwd: dateOnly,
    noticeDays: Number,
    noticeWaived: { type: Boolean, default: false },
    earlyReleaseApproved: { type: Boolean, default: false },
    earlyReleaseBy: { type: ObjectId, ref: 'User' },
    earlyReleaseAt: Date,
    status: { type: String, enum: ['Submitted', 'Approved', 'Rejected', 'Withdrawn', 'Settled'], default: 'Submitted' },
    approvalStatus: { type: String, enum: ['Pending', 'Approved', 'Rejected'], default: 'Pending' },
    processStatus: {
      type: String,
      enum: ['Initiated', 'Notice Period', 'Clearance Pending', 'F&F Pending', 'Ready to Close', 'Closed', 'Cancelled'],
      default: 'Initiated',
    },
    supportingFileIds: [{ type: ObjectId, ref: 'StoredFile' }],
    reviewerId: { type: ObjectId, ref: 'User' },
    decidedAt: Date,
    decisionReason: String,
    cancellationReason: String,
    cancelledAt: Date,
    cancelledBy: { type: ObjectId, ref: 'User' },
    managerRecommendation: {
      decision: { type: String, enum: ['None', 'Recommend Approve', 'Recommend Reject'], default: 'None' },
      note: { type: String, default: '' },
      by: { type: ObjectId, ref: 'User' },
      at: Date,
    },
    approvalHistory: [
      {
        action: String,
        by: { type: ObjectId, ref: 'User' },
        byName: String,
        role: String,
        at: { type: Date, default: Date.now },
        note: String,
        fromStatus: String,
        toStatus: String,
      },
    ],
    tasks: [
      {
        key: String,
        title: String,
        department: {
          type: String,
          enum: ['IT', 'Manager', 'HR', 'Accounts', 'Asset Management'],
          default: 'HR',
        },
        owner: String,
        assignedTo: { type: ObjectId, ref: 'Employee' },
        dueDate: dateOnly,
        status: { type: String, enum: ['Pending', 'In Progress', 'Completed'], default: 'Pending' },
        doneAt: Date,
        doneBy: { type: ObjectId, ref: 'User' },
        note: String,
        supportingFileIds: [{ type: ObjectId, ref: 'StoredFile' }],
      },
    ],
    exitInterview: {
      done: Boolean,
      reasonForLeaving: String,
      feedback: String,
      hrRemarks: String,
      summary: String,
      at: Date,
      recordedBy: { type: ObjectId, ref: 'User' },
    },
    settlementAdjustments: {
      arrearsPaise: { type: Number, default: 0 },
      incentivesPaise: { type: Number, default: 0 },
      advancesLoansPaise: { type: Number, default: 0 },
      assetRecoveryPaise: { type: Number, default: 0 },
      otherAdjustmentsPaise: { type: Number, default: 0 },
      otherAdjustmentsNote: { type: String, default: '' },
      noticeRecoveryOverridePaise: { type: Number },
    },
    settlementPayment: {
      status: { type: String, enum: ['Pending', 'Approved', 'Paid'], default: 'Pending' },
      ref: { type: String, default: '' },
      paidAt: Date,
      paidBy: { type: ObjectId, ref: 'User' },
      approvedAt: Date,
      approvedBy: { type: ObjectId, ref: 'User' },
    },
    exitDocuments: [
      {
        docType: {
          type: String,
          enum: [
            'Resignation Letter',
            'Termination Letter',
            'Handover Confirmation',
            'Relieving Letter',
            'Experience Certificate',
            'F&F Settlement Statement',
            'Other',
          ],
          required: true,
        },
        title: String,
        fileId: { type: ObjectId, ref: 'StoredFile' },
        uploadedBy: { type: ObjectId, ref: 'User' },
        uploadedAt: { type: Date, default: Date.now },
      },
    ],
    accessRevokedAt: Date,
    accessRevokedBy: { type: ObjectId, ref: 'User' },
    settlement: Schema.Types.Mixed, // immutable snapshot, set once on settle
    settledAt: Date,
    settledBy: { type: ObjectId, ref: 'User' },
  },
  opts,
);
exitSchema.index({ employeeId: 1 }, { unique: true, partialFilterExpression: { status: { $in: ['Submitted', 'Approved'] } } });
export const Exit = model('Exit', exitSchema);
