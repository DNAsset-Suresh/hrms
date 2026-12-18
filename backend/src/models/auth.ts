import { Schema, model } from 'mongoose';
import { ObjectId, ROLES } from './common.js';

const userSchema = new Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true },
    passwordHash: { type: String, default: null },
    role: { type: String, enum: ROLES, required: true },
    employeeId: { type: ObjectId, ref: 'Employee', default: null },
    displayName: { type: String, required: true },
    status: { type: String, enum: ['invited', 'active', 'disabled'], default: 'invited' },
    // Extra, explicitly granted capabilities. 'cases' = confidential cases, 'super_admin' = manages HR admin permissions.
    permissions: { type: [String], default: [] },
    // Granular per-category permissions for HR Admin accounts (undefined = unrestricted legacy/Super Admin).
    modulePermissions: { type: Schema.Types.Mixed, default: undefined },
    invite: { tokenHash: String, expiresAt: Date },
    passwordChangedAt: Date,
    lastLoginAt: Date,
  },
  { timestamps: true },
);
userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ employeeId: 1 }, { unique: true, partialFilterExpression: { employeeId: { $type: 'objectId' } } });
userSchema.index({ 'invite.tokenHash': 1 }, { sparse: true });
export const User = model('User', userSchema);

const sessionSchema = new Schema({
  tokenHash: { type: String, required: true, unique: true },
  userId: { type: ObjectId, ref: 'User', required: true, index: true },
  csrfToken: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
  lastSeenAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true },
  ip: String,
  userAgent: String,
});
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const Session = model('Session', sessionSchema);

const throttleSchema = new Schema({
  key: { type: String, required: true, unique: true },
  count: { type: Number, default: 0 },
  lockedUntil: Date,
  expiresAt: { type: Date, required: true },
});
throttleSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const LoginThrottle = model('LoginThrottle', throttleSchema);

const counterSchema = new Schema({ _id: { type: String, required: true }, seq: { type: Number, default: 0 } });
export const Counter = model('Counter', counterSchema);

const idemSchema = new Schema({
  key: { type: String, required: true, unique: true },
  userId: { type: ObjectId, required: true },
  response: Schema.Types.Mixed,
  status: Number,
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 },
});
export const IdempotencyKey = model('IdempotencyKey', idemSchema);
