import { Schema, model } from 'mongoose';
import { ObjectId, ROLES, dateOnly, opts } from './common.js';

export const EMP_STATUS = ['Active', 'On Probation', 'Notice', 'Notice Period', 'Resigned', 'Inactive', 'Exited'] as const;
export const EMPLOYMENT_TYPES = ['Full-Time', 'Part-Time', 'Contract', 'Intern'] as const;
export const EMPLOYEE_DOC_CATEGORIES = ['Identity', 'Education', 'Experience', 'Offer Letter', 'Other'] as const;

const profileChangeRequestSchema = new Schema(
  {
    field: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    currentValue: { type: String, default: '' },
    requestedValue: { type: String, required: true, trim: true },
    reason: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Pending', 'Approved', 'Rejected'], default: 'Pending' },
    requestedAt: { type: Date, default: Date.now },
    decidedAt: { type: Date, default: null },
    decidedBy: { type: String, default: '' },
    decisionNote: { type: String, trim: true, default: '' },
  },
  { _id: true },
);

const emergencyContactSchema = new Schema(
  {
    name: { type: String, trim: true, default: '' },
    relation: { type: String, trim: true, default: '' },
    phone: { type: String, trim: true, default: '' },
  },
  { _id: false },
);

const employeeSchema = new Schema(
  {
    code: { type: String, required: true }, // EMP0001, allocated atomically, never reused
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    personalEmail: { type: String, lowercase: true, trim: true, default: '' },
    phone: { type: String, default: '' },
    gender: { type: String, enum: ['', 'Female', 'Male', 'Non-binary', 'Prefer not to say'], default: '' },
    dob: { ...dateOnly, default: '' },
    doj: { ...dateOnly, required: true },
    dept: { type: String, required: true },
    designation: { type: String, required: true },
    employmentType: { type: String, enum: EMPLOYMENT_TYPES, default: 'Full-Time' },
    managerId: { type: ObjectId, ref: 'Employee', default: null },
    role: { type: String, enum: ROLES, default: 'employee' },
    state: { type: String, default: 'Karnataka' },
    workLocationId: { type: ObjectId, ref: 'WorkLocation', default: null },
    profilePhoto: { type: String, default: '' },
    emergencyContact: { type: emergencyContactSchema, default: () => ({ name: '', relation: '', phone: '' }) },
    taxProfile: {
      regime: { type: String, enum: ['New', 'Old'], default: 'New' },
      declaredDeductionsPaise: { type: Number, min: 0, default: 0 },
      notes: { type: String, trim: true, default: '' },
    },
    ctcPaise: { type: Number, required: true, min: 0 },
    pan: { type: String },
    uan: { type: String },
    esic: { type: String },
    bankAccount: { type: String },
    ifsc: { type: String },
    address: { type: String, default: '' },
    status: { type: String, enum: EMP_STATUS, default: 'Active' },
    probationMonths: { type: Number, min: 0, max: 36, default: 6 },
    probationEndDate: { ...dateOnly, default: '' },
    confirmationDate: { ...dateOnly, default: '' },
    lwd: { ...dateOnly, default: '' },
    exitedAt: Date,
    deactivatedAt: { type: Date, default: null },
    deactivationReason: { type: String, trim: true, default: '' },
    profileChangeRequests: { type: [profileChangeRequestSchema], default: [] },
    // Bumped inside leave transactions so concurrent reservations conflict.
    leaveLock: { type: Number, default: 0 },
  },
  opts,
);
employeeSchema.index({ code: 1 }, { unique: true });
employeeSchema.index({ email: 1 }, { unique: true });
employeeSchema.index({ pan: 1 }, { unique: true, partialFilterExpression: { pan: { $type: 'string', $gt: '' } } });
employeeSchema.index({ uan: 1 }, { unique: true, partialFilterExpression: { uan: { $type: 'string', $gt: '' } } });
employeeSchema.index({ managerId: 1, status: 1 });
employeeSchema.index({ dept: 1, status: 1 });
employeeSchema.index({ workLocationId: 1 });
employeeSchema.index({ name: 'text', email: 'text', code: 'text', designation: 'text' });
export const Employee = model('Employee', employeeSchema);

const planSchema = new Schema({ dept: { type: String, required: true, unique: true }, headcount: { type: Number, min: 0, required: true }, budgetPaise: { type: Number, min: 0, required: true } }, opts);
export const WorkforcePlan = model('WorkforcePlan', planSchema);

const revisionSchema = new Schema(
  {
    employeeId: { type: ObjectId, ref: 'Employee', required: true },
    previousCtcPaise: { type: Number, required: true },
    ctcPaise: { type: Number, required: true, min: 0 },
    effectiveFrom: { ...dateOnly, required: true },
    reason: { type: String, required: true },
    byUserId: { type: ObjectId, ref: 'User' },
  },
  opts,
);
revisionSchema.index({ employeeId: 1, effectiveFrom: 1 }, { unique: true });
export const SalaryRevision = model('SalaryRevision', revisionSchema);

const benefitSchema = new Schema(
  { name: { type: String, required: true, unique: true }, kind: { type: String, default: 'Insurance' }, description: String, employerCostPaise: { type: Number, default: 0, min: 0 }, auto: { type: Boolean, default: false }, active: { type: Boolean, default: true } },
  opts,
);
export const BenefitPlan = model('BenefitPlan', benefitSchema);
const benEnrollSchema = new Schema({ employeeId: { type: ObjectId, ref: 'Employee', required: true }, planId: { type: ObjectId, ref: 'BenefitPlan', required: true }, since: dateOnly, status: { type: String, enum: ['Enrolled', 'Ended'], default: 'Enrolled' } }, opts);
benEnrollSchema.index({ employeeId: 1, planId: 1 }, { unique: true });
export const BenefitEnrollment = model('BenefitEnrollment', benEnrollSchema);

const employeeDocumentSchema = new Schema(
  {
    employeeId: { type: ObjectId, ref: 'Employee', required: true },
    category: { type: String, enum: EMPLOYEE_DOC_CATEGORIES, required: true },
    title: { type: String, required: true, trim: true, maxlength: 150 },
    filename: { type: String, required: true, trim: true, maxlength: 200 },
    contentType: { type: String, required: true, maxlength: 100 },
    size: { type: Number, required: true, min: 1 },
    dataBase64: { type: String, required: true },
    expiryDate: { ...dateOnly, default: '' },
    uploadedBy: { type: ObjectId, ref: 'User', required: true },
  },
  opts,
);
employeeDocumentSchema.index({ employeeId: 1, createdAt: -1 });
export const EmployeeDocument = model('EmployeeDocument', employeeDocumentSchema);
