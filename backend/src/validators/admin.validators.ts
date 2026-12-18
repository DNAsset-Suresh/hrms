import { BANK_RE, dateStr, email, ESIC_RE, IFSC_RE, mobilePhone, optionalPattern, PAN_RE, reqStr, str, UAN_RE, z } from '../validators/common.js';

/** Request schemas for admin endpoints. */
export const importRow = z.object({
  name: reqStr(120),
  email,
  phone: mobilePhone,
  gender: z.enum(['', 'Female', 'Male', 'Non-binary', 'Prefer not to say']).optional(),
  dob: z.union([z.literal(''), dateStr]).optional(),
  doj: dateStr,
  dept: reqStr(80),
  designation: reqStr(120),
  managerCode: str(20).optional(),
  role: z.enum(['hr', 'manager', 'employee']).default('employee'),
  state: reqStr(60),
  ctc: z.coerce.number().min(0),
  pan: optionalPattern(PAN_RE, 'Invalid PAN.', true),
  uan: optionalPattern(UAN_RE, 'Invalid UAN.'),
  esic: optionalPattern(ESIC_RE, 'Invalid ESI number.'),
  bankAccount: optionalPattern(BANK_RE, 'Invalid bank account.'),
  ifsc: optionalPattern(IFSC_RE, 'Invalid IFSC.', true),
  address: str(500).optional(),
});
