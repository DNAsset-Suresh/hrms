import type { Request } from 'express';
import type { ModulePermissions, Role } from '../db/schema/common.js';

export type AuthContext = {
  userId: string;
  sessionId: string;
  role: Role;
  email: string;
  displayName: string;
  employeeId: string | null;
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
