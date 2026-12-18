import type { RequestHandler } from 'express';
import { ctx } from '../middleware/context.js';
import { Employee, WorkLocation } from '../models/index.js';
import { isHR } from '../services/access.js';
import { audit } from '../services/audit.js';
import { badRequest, conflict, notFound } from '../utils/errors.js';
import { objectId, parse } from '../validators/common.js';
import { workLocationAssignSchema, workLocationSchema } from '../validators/time.validators.js';

function serializeLocation(w: any) {
  return {
    id: String(w._id),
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
  const hr = isHR(c);
  const filter = hr ? {} : { active: true };
  const locs = await WorkLocation.find(filter).sort({ active: -1, name: 1 }).lean();

  if (!hr) {
    const meEmp = c.employeeId ? await Employee.findById(c.employeeId, { workLocationId: 1 }).lean() : null;
    const myLocId = meEmp?.workLocationId ? String(meEmp.workLocationId) : null;
    return res.json({
      items: locs.map((w) => ({
        ...serializeLocation(w),
        isAssigned: myLocId === String(w._id),
      })),
    });
  }

  const assigned = await Employee.find(
    { workLocationId: { $in: locs.map((l) => l._id) }, status: { $ne: 'Exited' } },
    { code: 1, name: 1, dept: 1, workLocationId: 1 },
  )
    .sort({ name: 1 })
    .lean();

  const byLoc = new Map<string, { id: string; code: string; name: string; dept: string }[]>();
  for (const e of assigned) {
    const k = String(e.workLocationId);
    const list = byLoc.get(k) || [];
    list.push({ id: String(e._id), code: e.code, name: e.name, dept: e.dept });
    byLoc.set(k, list);
  }

  res.json({
    items: locs.map((w) => {
      const emps = byLoc.get(String(w._id)) || [];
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
  const b = parse(workLocationSchema, req.body);
  const { employeeIds, ...fields } = b;

  try {
    const loc = await WorkLocation.create({
      ...fields,
      createdBy: c.userId,
      updatedBy: c.userId,
    });

    if (employeeIds?.length) {
      const validEmps = await Employee.find({ _id: { $in: employeeIds }, status: { $ne: 'Exited' } }, { _id: 1 }).lean();
      if (validEmps.length !== employeeIds.length) {
        throw badRequest('One or more selected employees are inactive or do not exist.');
      }
      await Employee.updateMany({ _id: { $in: employeeIds } }, { workLocationId: loc._id });
    }

    await audit(req, 'Work location created', 'WorkLocation', loc._id, {
      name: loc.name,
      radiusMeters: loc.radiusMeters,
      active: loc.active,
      assignedCount: employeeIds?.length || 0,
    });

    res.status(201).json(serializeLocation(loc.toObject()));
  } catch (e: any) {
    if (e?.code === 11000) throw conflict('A work location with this name already exists.');
    throw e;
  }
};

/**
 * Update an existing work location and optionally sync employee assignments.
 * PUT /api/v1/work-locations/:id
 */
export const putWorkLocation: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const b = parse(workLocationSchema, req.body);
  const { employeeIds, ...fields } = b;

  try {
    const upd = await WorkLocation.findByIdAndUpdate(
      id,
      { ...fields, updatedBy: c.userId },
      { returnDocument: 'after', runValidators: true },
    );
    if (!upd) throw notFound('Work location');

    if (employeeIds !== undefined) {
      if (employeeIds.length) {
        const validCount = await Employee.countDocuments({ _id: { $in: employeeIds }, status: { $ne: 'Exited' } });
        if (validCount !== employeeIds.length) {
          throw badRequest('One or more selected employees are inactive or do not exist.');
        }
      }
      await Employee.updateMany({ workLocationId: upd._id, _id: { $nin: employeeIds } }, { workLocationId: null });
      if (employeeIds.length) {
        await Employee.updateMany({ _id: { $in: employeeIds } }, { workLocationId: upd._id });
      }
    }

    await audit(req, 'Work location updated', 'WorkLocation', upd._id, {
      name: upd.name,
      radiusMeters: upd.radiusMeters,
      active: upd.active,
      ...(employeeIds !== undefined ? { assignedCount: employeeIds.length } : {}),
    });

    res.json(serializeLocation(upd.toObject()));
  } catch (e: any) {
    if (e?.code === 11000) throw conflict('A work location with this name already exists.');
    throw e;
  }
};

/**
 * Assign or unassign employees for a work location.
 * POST /api/v1/work-locations/:id/assign
 */
export const postWorkLocationAssign: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const b = parse(workLocationAssignSchema, req.body);
  const loc = await WorkLocation.findById(id).lean();
  if (!loc) throw notFound('Work location');

  if (b.employeeIds.length) {
    const validCount = await Employee.countDocuments({ _id: { $in: b.employeeIds }, status: { $ne: 'Exited' } });
    if (validCount !== b.employeeIds.length) {
      throw badRequest('One or more selected employees are inactive or do not exist.');
    }
  }

  await Employee.updateMany({ workLocationId: loc._id, _id: { $nin: b.employeeIds } }, { workLocationId: null });
  if (b.employeeIds.length) {
    await Employee.updateMany({ _id: { $in: b.employeeIds } }, { workLocationId: loc._id });
  }

  await audit(req, 'Work location employees updated', 'WorkLocation', loc._id, {
    name: loc.name,
    assignedCount: b.employeeIds.length,
  });

  res.json({ ok: true, id: String(loc._id), assignedCount: b.employeeIds.length });
};
