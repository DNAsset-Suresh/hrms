import type { Request } from 'express';
import type { Types } from 'mongoose';
import type { ModulePermissions, Role } from '../models/common.js';

export type AuthContext = {
  userId: Types.ObjectId;
  sessionId: Types.ObjectId;
  role: Role;
  email: string;
  displayName: string;
  employeeId: Types.ObjectId | null;
  permissions: string[];
  modulePermissions?: ModulePermissions;
  isSuperAdmin: boolean;
  csrfToken: string;
};

declare module 'express-serve-static-core' {
  interface Request {
    id: string;
    auth?: AuthContext;
  }
}

export function ctx(req: Request): AuthContext {
  if (!req.auth) throw new Error('auth context missing');
  return req.auth;
}
