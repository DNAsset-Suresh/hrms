import { BANK_RE, dateStr, email, ESIC_RE, IFSC_RE, mobilePhone, objectId, optionalPattern, PAN_RE, reqStr, rupeesToPaise, str, UAN_RE, z } from '../validators/common.js';
import { EMP_STATUS, EMPLOYEE_DOC_CATEGORIES, EMPLOYMENT_TYPES } from '../db/schema/common.js';

/** Request schemas for employees endpoints. */
export const emergencyContactSchema = z.object({
  name: str(120).optional(),
  relation: str(60).optional(),
  phone: mobilePhone.optional(),
});

export const idFields = {
  pan: optionalPattern(PAN_RE, 'PAN must look like ABCDE1234F.', true),
  uan: optionalPattern(UAN_RE, 'UAN must be 12 digits.'),
  esic: optionalPattern(ESIC_RE, 'ESI IP number must be 10 digits.'),
  bankAccount: optionalPattern(BANK_RE, 'Bank account number must be 9 to 18 digits.'),
  ifsc: optionalPattern(IFSC_RE, 'IFSC must look like HDFC0001234.', true),
};

export const baseFields = {
  name: reqStr(120),
  email,
  personalEmail: z.union([z.literal(''), email]).optional(),
  phone: mobilePhone,
  gender: z.enum(['', 'Female', 'Male', 'Non-binary', 'Prefer not to say']).optional(),
  dob: z.union([z.literal(''), dateStr]).optional(),
  dept: reqStr(80),
  designation: reqStr(120),
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  managerId: z.union([z.literal(''), objectId]).nullable().optional(),
  role: z.enum(['hr', 'manager', 'employee']),
  state: reqStr(60),
  workLocationId: z.union([z.literal(''), objectId]).nullable().optional(),
  address: str(500).optional(),
  emergencyContact: emergencyContactSchema.optional(),
  probationMonths: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? undefined : v),
    z.coerce.number().int().min(0).max(36).optional(),
  ),
  probationEndDate: z.union([z.literal(''), dateStr]).optional(),
  confirmationDate: z.union([z.literal(''), dateStr]).optional(),
  ...idFields,
};

export const selfProfileSchema = z.object({
  phone: mobilePhone.optional(),
  personalEmail: z.union([z.literal(''), email]).optional(),
  address: str(500).optional(),
  emergencyContact: emergencyContactSchema.optional(),
});

export const photoUploadSchema = z.object({
  dataUrl: z.string().min(10).max(2_500_000, 'Profile photo must be under 1.5 MB.'),
});

export const documentUploadSchema = z.object({
  category: z.enum(EMPLOYEE_DOC_CATEGORIES),
  title: reqStr(150),
  filename: reqStr(200),
  contentType: z.enum(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']),
  size: z.number().int().min(1).max(5 * 1024 * 1024, 'Document must be 5 MB or smaller.'),
  dataBase64: z.string().min(4).max(7_500_000, 'Document payload exceeds 5 MB limit.'),
  expiryDate: z.union([z.literal(''), dateStr]).optional().default(''),
});

export const createSchema = z.object({
  ...baseFields,
  doj: dateStr,
  ctc: rupeesToPaise,
  status: z.enum(['Active', 'On Probation']).optional(),
  createLogin: z.boolean().optional().default(true),
});

export const updateSchema = z.object({
  ...baseFields,
  doj: dateStr.optional(),
  code: z.string().trim().min(2).max(30).regex(/^[A-Za-z0-9_-]+$/, 'Employee ID may only contain letters, numbers, hyphens and underscores.').optional(),
  status: z.enum(EMP_STATUS).optional(),
  lwd: z.union([z.literal(''), dateStr]).optional(),
}).partial();

export const CONTROLLED_CHANGE_FIELDS = ['name', 'dob', 'gender', 'email', 'pan', 'uan', 'esic'] as const;
export const changeRequestSchema = z.object({
  field: z.enum(CONTROLLED_CHANGE_FIELDS),
  requestedValue: reqStr(200),
  reason: reqStr(400),
});

export const decideChangeRequestSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: str(400).optional(),
});
