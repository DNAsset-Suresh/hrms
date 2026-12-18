import type { RequestHandler } from 'express';
import { and, asc, desc, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { employees, workLocations } from '../db/schema/index.js';
import { isPgErrorCode } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { isHR } from '../services/access.js';
import { audit } from '../services/audit.js';
import { badRequest, conflict, notFound } from '../utils/errors.js';
import { objectId, parse } from '../validators/common.js';
import { workLocationAssignSchema, workLocationSchema } from '../validators/time.validators.js';

function serializeLocation(w: typeof workLocations.$inferSelect) {
  return {
    id: w.id,
    _id: w.id,
    name: w.name,
    address: w.address,
    latitude: w.latitude,
    longitude: w.longitude,
    radiusMeters: w.radiusMeters,
    active: w.active !== false,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  };
}

/**
 * List work locations.
 * HR sees all locations plus assigned employee details; managers/employees see active locations and whether assigned to them.
 * GET /api/v1/work-locations
 */
export const getWorkLocations: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const hr = isHR(c);
  const locs = await db
    .select()
    .from(workLocations)
    .where(hr ? undefined : eq(workLocations.active, true))
    .orderBy(desc(workLocations.active), asc(workLocations.name));

  if (!hr) {
    const meEmp = c.employeeId
      ? (await db.select({ workLocationId: employees.workLocationId }).from(employees).where(eq(employees.id, c.employeeId)).limit(1))[0]
      : null;
    const myLocId = meEmp?.workLocationId ? String(meEmp.workLocationId) : null;
    return res.json({
      items: locs.map((w) => ({
        ...serializeLocation(w),
        isAssigned: myLocId === w.id,
      })),
    });
  }

  const locIds = locs.map((l) => l.id);
  const assigned = locIds.length
    ? await db
        .select({
          id: employees.id,
          code: employees.code,
          name: employees.name,
          dept: employees.dept,
          workLocationId: employees.workLocationId,
        })
        .from(employees)
        .where(and(inArray(employees.workLocationId, locIds), ne(employees.status, 'Exited')))
        .orderBy(asc(employees.name))
    : [];

  const byLoc = new Map<string, { id: string; code: string; name: string; dept: string }[]>();
  for (const e of assigned) {
    const k = String(e.workLocationId);
    const list = byLoc.get(k) || [];
    list.push({ id: e.id, code: e.code, name: e.name, dept: e.dept });
    byLoc.set(k, list);
  }

  res.json({
    items: locs.map((w) => {
      const emps = byLoc.get(w.id) || [];
      return {
        ...serializeLocation(w),
        assignedCount: emps.length,
        assignedEmployees: emps,
      };
    }),
  });
};

/**
 * Create a new work location.
 * POST /api/v1/work-locations
 */
export const postWorkLocation: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const b = parse(workLocationSchema, req.body);
  const { employeeIds, ...fields } = b;

  try {
    const [loc] = await db
      .insert(workLocations)
      .values({
        ...fields,
        createdBy: c.userId,
        updatedBy: c.userId,
      })
      .returning();

    if (employeeIds?.length) {
      const validEmps = await db
        .select({ id: employees.id })
        .from(employees)
        .where(and(inArray(employees.id, employeeIds), ne(employees.status, 'Exited')));
      if (validEmps.length !== employeeIds.length) {
        throw badRequest('One or more selected employees are inactive or do not exist.');
      }
      await db.update(employees).set({ workLocationId: loc.id, updatedAt: new Date() }).where(inArray(employees.id, employeeIds));
    }

    await audit(req, 'Work location created', 'WorkLocation', loc.id, {
      name: loc.name,
      radiusMeters: loc.radiusMeters,
      active: loc.active,
      assignedCount: employeeIds?.length || 0,
    });

    res.status(201).json(serializeLocation(loc));
  } catch (e: any) {
    if (isPgErrorCode(e, '23505')) throw conflict('A work location with this name already exists.');
    throw e;
  }
};

/**
 * Update an existing work location and optionally sync employee assignments.
 * PUT /api/v1/work-locations/:id
 */
export const putWorkLocation: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(workLocationSchema, req.body);
  const { employeeIds, ...fields } = b;

  try {
    const [upd] = await db
      .update(workLocations)
      .set({ ...fields, updatedBy: c.userId, updatedAt: new Date() })
      .where(eq(workLocations.id, id))
      .returning();
    if (!upd) throw notFound('Work location');

    if (employeeIds !== undefined) {
      if (employeeIds.length) {
        const [{ count }] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(employees)
          .where(and(inArray(employees.id, employeeIds), ne(employees.status, 'Exited')));
        if (count !== employeeIds.length) {
          throw badRequest('One or more selected employees are inactive or do not exist.');
        }
      }
      await db
        .update(employees)
        .set({ workLocationId: null, updatedAt: new Date() })
        .where(
          employeeIds.length
            ? and(eq(employees.workLocationId, upd.id), notInArray(employees.id, employeeIds))
            : eq(employees.workLocationId, upd.id),
        );
      if (employeeIds.length) {
        await db.update(employees).set({ workLocationId: upd.id, updatedAt: new Date() }).where(inArray(employees.id, employeeIds));
      }
    }

    await audit(req, 'Work location updated', 'WorkLocation', upd.id, {
      name: upd.name,
      radiusMeters: upd.radiusMeters,
      active: upd.active,
      ...(employeeIds !== undefined ? { assignedCount: employeeIds.length } : {}),
    });

    res.json(serializeLocation(upd));
  } catch (e: any) {
    if (isPgErrorCode(e, '23505')) throw conflict('A work location with this name already exists.');
    throw e;
  }
};

/**
 * Assign or unassign employees for a work location.
 * POST /api/v1/work-locations/:id/assign
 */
export const postWorkLocationAssign: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(workLocationAssignSchema, req.body);
  const [loc] = await db.select().from(workLocations).where(eq(workLocations.id, id)).limit(1);
  if (!loc) throw notFound('Work location');

  if (b.employeeIds.length) {
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(employees)
      .where(and(inArray(employees.id, b.employeeIds), ne(employees.status, 'Exited')));
    if (count !== b.employeeIds.length) {
      throw badRequest('One or more selected employees are inactive or do not exist.');
    }
  }

  await db
    .update(employees)
    .set({ workLocationId: null, updatedAt: new Date() })
    .where(
      b.employeeIds.length
        ? and(eq(employees.workLocationId, loc.id), notInArray(employees.id, b.employeeIds))
        : eq(employees.workLocationId, loc.id),
    );
  if (b.employeeIds.length) {
    await db.update(employees).set({ workLocationId: loc.id, updatedAt: new Date() }).where(inArray(employees.id, b.employeeIds));
  }

  await audit(req, 'Work location employees updated', 'WorkLocation', loc.id, {
    name: loc.name,
    assignedCount: b.employeeIds.length,
  });

  res.json({ ok: true, id: loc.id, assignedCount: b.employeeIds.length });
};
