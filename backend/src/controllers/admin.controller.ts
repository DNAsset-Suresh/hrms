import type { RequestHandler } from 'express';
import { and, asc, desc, eq, gte, ilike, inArray, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { describeEnv, loadEnv } from '../config/env.js';
import {
  attendances,
  auditEvents,
  employees,
  expenses,
  hrPolicies,
  hrPolicyAcknowledgements,
  leaves,
  payrollLines,
  settings,
} from '../db/schema/index.js';
import { POLICY_CATEGORIES } from '../db/schema/common.js';
import { escapeLike, fromDbDate, withId, withIds } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { audit } from '../services/audit.js';
import { createEmployeeRecords } from '../services/employees.js';
import {
  confirmAndExecuteImport,
  createExcelWorkbook,
  createPdfReport,
  extractUploadedFile,
  MODULE_SPECS,
  previewAndAnalyzeImport,
  suggestColumnMapping,
} from '../services/importExport.js';
import { notifyPolicyPublished } from '../services/notifications.js';
import { getSettings } from '../services/settings.js';
import { withTxn } from '../services/txn.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, notFound } from '../utils/errors.js';
import { mask } from '../utils/mask.js';
import { formatINR } from '../utils/money.js';
import { importRow } from '../validators/admin.validators.js';
import { dateStr, objectId, parse, reqStr, str, z } from '../validators/common.js';

/** Settings visible to all signed-in users (no secrets in here).
 * GET /api/v1/admin/settings
 */
export const getSettings2: RequestHandler = async (_req, res) => {
  const s = await getSettings();
  res.json(s);
};

/** PUT /api/v1/admin/settings */
export const putSettings: RequestHandler = async (req, res) => {
  const db = getDb();
  const b = parse(
    z.object({
      company: reqStr(120).optional(),
      tagline: str(200).optional(),
      address: str(500).optional(),
      departments: z.array(reqStr(80)).min(1).max(100).optional(),
      workStates: z.array(reqStr(60)).min(1).max(40).optional(),
      weekendDays: z.array(z.number().int().min(0).max(6)).max(3).optional(),
      noticeDays: z.number().int().min(0).max(365).optional(),
      minJoiningAge: z.number().int().min(14).max(60).optional(),
      leave: z.object({ CL: z.number().min(0).max(60), SL: z.number().min(0).max(60), EL: z.number().min(0).max(60) }).optional(),
      payroll: z.object({ basicPct: z.number().min(10).max(100), hraPctOfBasic: z.number().min(0).max(100) }).optional(),
      expensePolicy: z.object({ maxAgeDays: z.number().int().min(1).max(365), limits: z.record(z.string().max(60), z.number().min(0).max(1e7)) }).optional(),
      appraisalCycle: reqStr(40).optional(),
      appraisalCycles: z.array(reqStr(40)).max(20).optional(),
      recruitmentCooling: z
        .object({
          enabled: z.boolean(),
          durationDays: z.coerce.number().int().min(1).max(730),
          scope: z.enum(['all_jobs', 'same_position']),
          startTrigger: z.enum(['rejection_date', 'last_interview_date']),
          notificationMessage: reqStr(1000),
        })
        .optional(),
    }),
    req.body,
  );
  const s = await getSettings();
  if (b.departments) {
    const used = await db
      .selectDistinct({ dept: employees.dept })
      .from(employees)
      .where(ne(employees.status, 'Exited'));
    const removed = used.map((u) => u.dept).filter((d) => !b.departments!.includes(d));
    if (removed.length) throw badRequest(`Departments in use cannot be removed: ${removed.join(', ')}.`);
  }
  const { expensePolicy, ...rest } = b;
  const upd: Partial<typeof settings.$inferInsert> = {
    ...rest,
    updatedAt: new Date(),
  };
  if (expensePolicy) {
    upd.expensePolicy = {
      maxAgeDays: expensePolicy.maxAgeDays,
      limitsPaise: Object.fromEntries(Object.entries(expensePolicy.limits).map(([k, v]) => [k, Math.round(v * 100)])),
    };
  }
  if (b.appraisalCycle && !(b.appraisalCycles || s.appraisalCycles).includes(b.appraisalCycle)) {
    upd.appraisalCycles = [...(b.appraisalCycles || s.appraisalCycles), b.appraisalCycle];
  }
  await db
    .insert(settings)
    .values({ id: 'company', ...upd })
    .onConflictDoUpdate({
      target: settings.id,
      set: upd,
    });
  await audit(req, 'Settings updated', 'Settings', 'company', { fields: Object.keys(b) });
  res.json(await getSettings());
};

/** Truthful environment information (replaces the prototype's demo-security page).
 * GET /api/v1/admin/environment
 */
export const getEnvironment: RequestHandler = (_req, res) => {
  const env = loadEnv();
  const emailStatus = env.email.isConfigured
    ? `Enabled (SMTP host: ${env.email.smtp.host}:${env.email.smtp.port})`
    : 'Not configured: missing SMTP_HOST, SMTP_USER, SMTP_PASS (setup links and offer letters are shared manually).';
  const aiStatus = env.gemini
    ? `Enabled (Google Gemini: ${env.gemini.model})`
    : env.anthropic
      ? `Enabled (${env.anthropic.model})`
      : 'Disabled (GEMINI_API_KEY not set)';

  res.json({
    ...describeEnv(env),
    sessionHours: env.sessionTtlHours,
    cookieSecure: env.isProd,
    uploads: env.storage ? 'Private S3-compatible storage with signed URLs' : 'Local disk storage (signed URLs)',
    ai: aiStatus,
    email: emailStatus,
  });
};

/** GET /api/v1/admin/audit */
export const getAudit: RequestHandler = async (req, res) => {
  const db = getDb();
  const q = parse(
    z.object({
      q: str(80).optional(),
      entity: str(40).optional(),
      from: dateStr.optional(),
      to: dateStr.optional(),
      hideAuth: z.enum(['0', '1']).optional(),
      page: z.coerce.number().int().min(1).default(1),
    }),
    req.query,
  );
  const conds = [];
  if (q.entity) conds.push(eq(auditEvents.entity, q.entity));
  if (q.hideAuth === '1') conds.push(notInArray(auditEvents.action, ['Signed in', 'Signed out']));
  if (q.q) {
    const pattern = `%${escapeLike(q.q)}%`;
    conds.push(or(ilike(auditEvents.action, pattern), ilike(auditEvents.actorLabel, pattern), ilike(auditEvents.entityId, pattern)));
  }
  if (q.from) conds.push(gte(auditEvents.at, new Date(q.from + 'T00:00:00+05:30')));
  if (q.to) conds.push(lte(auditEvents.at, new Date(q.to + 'T23:59:59+05:30')));

  const whereClause = conds.length ? and(...conds) : undefined;
  const limit = 50;
  const [items, totalRows] = await Promise.all([
    db
      .select()
      .from(auditEvents)
      .where(whereClause)
      .orderBy(desc(auditEvents.at))
      .offset((q.page - 1) * limit)
      .limit(limit),
    db.select({ count: sql<number>`count(*)::int` }).from(auditEvents).where(whereClause),
  ]);
  res.json({ items: withIds(items), total: totalRows[0]?.count ?? 0, page: q.page, limit, retention: '' });
};

/** Scoped export: employee master with masked identifiers. Cases and notes are never exported.
 * GET /api/v1/admin/export/employees
 */
export const getExportEmployees: RequestHandler = async (req, res) => {
  const db = getDb();
  const items = await db.select().from(employees).orderBy(asc(employees.code));
  const rows = [['code', 'name', 'email', 'phone', 'gender', 'dob', 'doj', 'dept', 'designation', 'managerCode', 'role', 'state', 'status', 'lwd', 'pan', 'uan', 'bankAccount', 'ifsc']];
  const byId = new Map(items.map((e) => [e.id, e.code]));
  for (const e of items) {
    rows.push([
      e.code,
      e.name,
      e.email,
      e.phone,
      e.gender,
      fromDbDate(e.dob),
      fromDbDate(e.doj),
      e.dept,
      e.designation,
      e.managerId ? byId.get(e.managerId) || '' : '',
      e.role,
      e.state,
      e.status,
      fromDbDate(e.lwd),
      mask(e.pan || ''),
      mask(e.uan || ''),
      mask(e.bankAccount || ''),
      e.ifsc || '',
    ]);
  }
  const csv = rows
    .map((r) =>
      r
        .map((v) => {
          const s = String(v ?? '');
          const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
          return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
        })
        .join(','),
    )
    .join('\r\n');
  await audit(req, 'Employee export downloaded', 'Employee', null, { rows: items.length });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="employees.csv"');
  res.send('\uFEFF' + csv);
};

/** Validated import: dry run by default; nothing is written unless every row is valid and commit=true.
 * POST /api/v1/admin/import/employees
 */
export const postImportEmployees: RequestHandler = async (req, res) => {
  const db = getDb();
  const b = parse(z.object({ rows: z.array(z.record(z.string(), z.any())).min(1).max(1000), commit: z.boolean().default(false) }), req.body);
  const errors: { row: number; message: string }[] = [];
  const parsed: any[] = [];
  const seen = new Set<string>();
  for (const [i, r] of b.rows.entries()) {
    const p = importRow.safeParse(r);
    if (!p.success) {
      errors.push({ row: i + 1, message: p.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ') });
      continue;
    }
    if (seen.has(p.data.email)) errors.push({ row: i + 1, message: 'Duplicate email in file.' });
    seen.add(p.data.email);
    const [exists] = await db.select({ id: employees.id }).from(employees).where(eq(employees.email, p.data.email)).limit(1);
    if (exists) errors.push({ row: i + 1, message: `Email ${p.data.email} already exists.` });
    parsed.push(p.data);
  }
  if (errors.length || !b.commit) return res.json({ valid: errors.length === 0, errors, rows: parsed.length, committed: false });
  const created: string[] = [];
  await withTxn(async (tx) => {
    created.length = 0;
    for (const r of parsed) {
      const mgr = r.managerCode
        ? (await tx.select({ id: employees.id }).from(employees).where(eq(employees.code, r.managerCode)).limit(1))[0] ?? null
        : null;
      if (r.managerCode && !mgr) throw badRequest(`Manager ${r.managerCode} not found.`);
      const { emp } = await createEmployeeRecords(req, { ...r, ctcPaise: Math.round(r.ctc * 100), managerId: mgr ? mgr.id : null }, tx);
      created.push(emp.code);
    }
  });
  await audit(req, 'Employees imported', 'Employee', null, { count: created.length });
  res.json({ valid: true, committed: true, created, note: 'Each imported employee must set a password through a setup link issued from Accounts.' });
};

/** Extracts sheets/pages and suggested column mapping from uploaded .xlsx, .pdf, or .csv
 * POST /api/v1/admin/import/extract
 */
export const postImportExtract: RequestHandler = async (req, res) => {
  const b = parse(
    z.object({
      fileBase64: z.string().min(1, 'File content is required'),
      filename: reqStr(200),
      mimetype: str(100).optional(),
      module: z.enum(['employees', 'attendance', 'leave', 'payroll', 'expenses']).default('employees'),
    }),
    req.body,
  );
  const buffer = Buffer.from(b.fileBase64, 'base64');
  const extracted = await extractUploadedFile(buffer, b.filename, b.mimetype);

  const primaryHeaders = extracted.sheetsOrPages[0]?.headers || [];
  const suggestedMapping = suggestColumnMapping(b.module, primaryHeaders);

  res.json({
    ...extracted,
    module: b.module,
    moduleSpec: MODULE_SPECS[b.module],
    suggestedMapping,
  });
};

/** Validates and analyzes extracted records before any database writes
 * POST /api/v1/admin/import/preview
 */
export const postImportPreview: RequestHandler = async (req, res) => {
  const b = parse(
    z.object({
      module: z.enum(['employees', 'attendance', 'leave', 'payroll', 'expenses']),
      rows: z
        .array(
          z.object({
            values: z.record(z.string(), z.any()),
            meta: z.object({
              sourceFile: z.string().default('uploaded'),
              sheetOrPage: z.string().default('Sheet1'),
              row: z.number().int().default(1),
            }),
          }),
        )
        .min(1)
        .max(5000),
      columnMapping: z.record(z.string(), z.string()),
      defaultAction: z.enum(['create', 'update', 'skip']).default('create'),
    }),
    req.body,
  );

  const analysis = await previewAndAnalyzeImport(b.module, b.rows, b.columnMapping, b.defaultAction);
  res.json(analysis);
};

/** Confirms and commits the import plan into the database with audit
 * POST /api/v1/admin/import/confirm
 */
export const postImportConfirm: RequestHandler = async (req, res) => {
  const b = parse(
    z.object({
      module: z.enum(['employees', 'attendance', 'leave', 'payroll', 'expenses']),
      plan: z
        .array(
          z.object({
            row: z.number().int(),
            source: z.object({
              sourceFile: z.string(),
              sheetOrPage: z.string(),
              row: z.number().int(),
            }),
            targetIdentifier: z.string().default(''),
            action: z.enum(['create', 'update', 'skip']),
            reason: z.string().default(''),
            data: z.record(z.string(), z.any()),
            issues: z.array(z.string()).default([]),
          }),
        )
        .min(1)
        .max(5000),
    }),
    req.body,
  );

  const result = await confirmAndExecuteImport(req, b.module, b.plan as any);
  res.json(result);
};

/** Universal export endpoint for employees, attendance, leave, payroll, or expenses in xlsx, pdf, or csv
 * GET /api/v1/admin/export/:module
 */
export const getExportModule: RequestHandler = async (req, res) => {
  const db = getDb();
  const mod = parse(z.enum(['employees', 'attendance', 'leave', 'payroll', 'expenses']), req.params.module);
  const q = parse(
    z.object({
      format: z.enum(['xlsx', 'pdf', 'csv']).default('xlsx'),
      dept: str(80).optional(),
      status: str(40).optional(),
      period: str(20).optional(),
      from: dateStr.optional(),
      to: dateStr.optional(),
    }),
    req.query,
  );

  let title = `${mod.toUpperCase()} REPORT`;
  let headers: string[] = [];
  let rows: (string | number | null | undefined)[][] = [];
  let totals: Record<string, string | number> = {};

  if (mod === 'employees') {
    title = 'DNAsset HRMS — Employee Master';
    const conds = [];
    if (q.dept) conds.push(eq(employees.dept, q.dept));
    if (q.status && q.status !== 'All') conds.push(eq(employees.status, q.status));
    const items = await db
      .select()
      .from(employees)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(asc(employees.code));
    headers = ['Code', 'Name', 'Email', 'Phone', 'Gender', 'DOB', 'DOJ', 'Department', 'Designation', 'Role', 'State', 'Status', 'Annual CTC (₹)', 'PAN', 'UAN', 'Bank Account', 'IFSC'];
    rows = items.map((e) => [
      e.code,
      e.name,
      e.email,
      e.phone || '',
      e.gender || '',
      fromDbDate(e.dob),
      fromDbDate(e.doj),
      e.dept,
      e.designation,
      e.role,
      e.state,
      e.status,
      e.ctcPaise ? e.ctcPaise / 100 : 0,
      mask(e.pan || ''),
      mask(e.uan || ''),
      mask(e.bankAccount || ''),
      e.ifsc || '',
    ]);
    const totalCtc = items.reduce((sum, e) => sum + (e.ctcPaise || 0), 0);
    totals = { Code: 'Total', 'Annual CTC (₹)': formatINR(totalCtc) };
  } else if (mod === 'attendance') {
    title = 'DNAsset HRMS — Attendance Register';
    const conds = [];
    if (q.from) conds.push(gte(attendances.date, q.from));
    if (q.to) conds.push(lte(attendances.date, q.to));
    const [atts, emps] = await Promise.all([
      db
        .select()
        .from(attendances)
        .where(conds.length ? and(...conds) : undefined)
        .orderBy(desc(attendances.date))
        .limit(10000),
      db.select({ id: employees.id, code: employees.code, name: employees.name, dept: employees.dept }).from(employees),
    ]);
    const empMap = new Map(emps.map((e) => [e.id, e]));
    headers = ['Date', 'Employee Code', 'Employee Name', 'Department', 'In Time', 'Out Time', 'Mode', 'Status', 'Work Location', 'Distance (m)', 'GPS Status', 'GPS Review'];
    rows = atts.map((a) => {
      const emp = empMap.get(a.employeeId);
      return [
        fromDbDate(a.date),
        emp?.code || '',
        emp?.name || '',
        emp?.dept || '',
        a.inTime || '',
        a.outTime || '',
        a.mode || '',
        a.status || '',
        a.workLocationSnapshot?.name || '',
        a.distanceMeters ?? '',
        a.gpsStatus || '',
        a.gpsReviewStatus || '',
      ];
    });
    totals = { Date: 'Total Records', 'Employee Code': rows.length };
  } else if (mod === 'leave') {
    title = 'DNAsset HRMS — Leave Register';
    const [leaveRows, emps] = await Promise.all([
      db.select().from(leaves).orderBy(desc(leaves.from)).limit(10000),
      db.select({ id: employees.id, code: employees.code, name: employees.name, dept: employees.dept }).from(employees),
    ]);
    const empMap = new Map(emps.map((e) => [e.id, e]));
    headers = ['Leave ID', 'Employee Code', 'Employee Name', 'Type', 'From', 'To', 'Days', 'Status', 'Reason'];
    let totalDays = 0;
    rows = leaveRows.map((l) => {
      const emp = empMap.get(l.employeeId);
      const days = Number(l.days || 1);
      totalDays += days;
      return [l.id.slice(-6), emp?.code || '', emp?.name || '', l.type, fromDbDate(l.from), fromDbDate(l.to), days, l.status, l.reason || ''];
    });
    totals = { 'Leave ID': 'Total', Days: totalDays };
  } else if (mod === 'payroll') {
    title = 'DNAsset HRMS — Payroll Register';
    const lines = await db
      .select()
      .from(payrollLines)
      .where(q.period ? eq(payrollLines.period, q.period) : undefined)
      .orderBy(desc(payrollLines.period), asc(payrollLines.employeeId))
      .limit(10000);
    headers = ['Period', 'Employee Code', 'Employee Name', 'Basic (₹)', 'HRA (₹)', 'Special (₹)', 'Gross (₹)', 'Net Pay (₹)'];
    let totalGross = 0;
    let totalNet = 0;
    rows = lines.map((l) => {
      const gross = (l.grossPaise || 0) / 100;
      const net = (l.netPaise || 0) / 100;
      totalGross += l.grossPaise || 0;
      totalNet += l.netPaise || 0;
      return [
        l.period,
        l.snapshot?.code || '',
        l.snapshot?.name || '',
        ((l.earnings?.basic || 0) / 100).toFixed(2),
        ((l.earnings?.hra || 0) / 100).toFixed(2),
        ((l.earnings?.special || 0) / 100).toFixed(2),
        gross.toFixed(2),
        net.toFixed(2),
      ];
    });
    totals = { Period: 'Total', 'Gross (₹)': formatINR(totalGross), 'Net Pay (₹)': formatINR(totalNet) };
  } else if (mod === 'expenses') {
    title = 'DNAsset HRMS — Expense Register';
    const [exps, emps] = await Promise.all([
      db.select().from(expenses).orderBy(desc(expenses.date)).limit(10000),
      db.select({ id: employees.id, code: employees.code, name: employees.name, dept: employees.dept }).from(employees),
    ]);
    const empMap = new Map(emps.map((e) => [e.id, e]));
    headers = ['Claim ID', 'Employee Code', 'Employee Name', 'Date', 'Category', 'Amount (₹)', 'Status', 'Description'];
    let totalAmt = 0;
    rows = exps.map((x) => {
      const amt = (x.amountPaise || 0) / 100;
      totalAmt += x.amountPaise || 0;
      const emp = empMap.get(x.employeeId);
      return ['', emp?.code || '', emp?.name || '', fromDbDate(x.date), x.category, amt.toFixed(2), x.status, x.description || ''];
    });
    totals = { 'Claim ID': 'Total', 'Amount (₹)': formatINR(totalAmt) };
  }

  await audit(req, `${mod} exported as ${q.format}`, 'Export', null, { module: mod, format: q.format, rows: rows.length });

  if (q.format === 'xlsx') {
    const buffer = await createExcelWorkbook(title, [{ name: mod, headers, rows }]);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${mod}-${todayIST()}.xlsx"`);
    return res.send(buffer);
  }

  if (q.format === 'pdf') {
    const subtitle = `Comprehensive ${mod} report`;
    const buffer = await createPdfReport(title, subtitle, headers, rows, { totals, filters: q.dept || q.period || q.status });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${mod}-${todayIST()}.pdf"`);
    return res.send(buffer);
  }

  // Fallback to CSV
  const csvRows = [headers, ...rows];
  const csv = csvRows
    .map((r) =>
      r
        .map((v) => {
          const s = String(v ?? '');
          const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
          return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
        })
        .join(','),
    )
    .join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${mod}-${todayIST()}.csv"`);
  res.send('\uFEFF' + csv);
};

// ---------------- HR Policies & Acknowledgements ----------------

/** GET /api/v1/admin/policies */
export const getPolicies: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const [items, activeCountRows] = await Promise.all([
    db
      .select()
      .from(hrPolicies)
      .where(eq(hrPolicies.active, true))
      .orderBy(desc(hrPolicies.effectiveFrom), desc(hrPolicies.createdAt)),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(employees)
      .where(notInArray(employees.status, ['Exited', 'Inactive'])),
  ]);
  const activeCount = activeCountRows[0]?.count ?? 0;
  const policyIds = items.map((p) => p.id);
  const ackRows = policyIds.length
    ? await db.select().from(hrPolicyAcknowledgements).where(inArray(hrPolicyAcknowledgements.policyId, policyIds))
    : [];
  const ackMap = new Map<string, (typeof ackRows)[number][]>();
  for (const a of ackRows) {
    const list = ackMap.get(a.policyId) || [];
    list.push(a);
    ackMap.set(a.policyId, list);
  }
  res.json({
    items: items.map((p) => {
      const acks = ackMap.get(p.id) || [];
      const currentVersionAcks = acks.filter((a) => a.version === p.version);
      const acknowledgedByMe = c.employeeId
        ? currentVersionAcks.some((a) => String(a.employeeId) === String(c.employeeId))
        : false;
      return {
        ...withId(p),
        effectiveFrom: fromDbDate(p.effectiveFrom),
        acknowledgements: withIds(acks),
        acknowledgedCount: currentVersionAcks.length,
        totalEmployees: activeCount,
        acknowledgedByMe,
      };
    }),
  });
};

/** POST /api/v1/admin/policies */
export const postPolicy: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const b = parse(
    z.object({
      title: reqStr(160),
      category: z.enum(POLICY_CATEGORIES).default('HR Policy'),
      version: reqStr(20).default('1.0'),
      effectiveFrom: dateStr,
      summary: str(500).optional().default(''),
      content: reqStr(12000),
      requiresAcknowledgement: z.boolean().default(true),
    }),
    req.body,
  );
  const [p] = await db
    .insert(hrPolicies)
    .values({
      title: b.title,
      category: b.category,
      version: b.version,
      effectiveFrom: b.effectiveFrom,
      summary: b.summary,
      content: b.content,
      requiresAcknowledgement: b.requiresAcknowledgement,
      createdBy: c.userId,
    })
    .returning();
  await audit(req, 'HR policy published', 'HrPolicy', p.id, { title: b.title, version: b.version });
  if (b.requiresAcknowledgement) {
    await notifyPolicyPublished({ policyId: p.id, title: b.title, version: b.version, senderUserId: c.userId });
  }
  res.status(201).json({ ...withId(p), effectiveFrom: fromDbDate(p.effectiveFrom) });
};

/** PATCH /api/v1/admin/policies/:id */
export const patchPolicy: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      title: reqStr(160).optional(),
      category: z.enum(POLICY_CATEGORIES).optional(),
      version: reqStr(20).optional(),
      effectiveFrom: dateStr.optional(),
      summary: str(500).optional(),
      content: reqStr(12000).optional(),
      requiresAcknowledgement: z.boolean().optional(),
    }),
    req.body,
  );
  const [p] = await db
    .update(hrPolicies)
    .set({ ...b, updatedAt: new Date() })
    .where(eq(hrPolicies.id, id))
    .returning();
  if (!p) throw notFound('Policy');
  await audit(req, 'HR policy updated', 'HrPolicy', id, { title: p.title, version: p.version });
  res.json({ ...withId(p), effectiveFrom: fromDbDate(p.effectiveFrom) });
};

/** DELETE /api/v1/admin/policies/:id */
export const deletePolicy: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [p] = await db.delete(hrPolicies).where(eq(hrPolicies.id, id)).returning();
  if (!p) throw notFound('Policy');
  await audit(req, 'HR policy deleted', 'HrPolicy', id, { title: p.title, version: p.version });
  res.json({ ok: true });
};

/** POST /api/v1/admin/policies/:id/acknowledge */
export const postPolicyAcknowledge: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw badRequest('Only linked employee accounts can acknowledge policies.');
  const id = parse(objectId, req.params.id);
  const [p] = await db.select().from(hrPolicies).where(and(eq(hrPolicies.id, id), eq(hrPolicies.active, true))).limit(1);
  if (!p) throw notFound('Policy');
  const inserted = await db
    .insert(hrPolicyAcknowledgements)
    .values({ policyId: p.id, employeeId: c.employeeId, version: p.version })
    .onConflictDoNothing()
    .returning();
  if (inserted.length) {
    await audit(req, 'HR policy acknowledged', 'HrPolicy', p.id, { version: p.version });
  }
  res.json({ ok: true, id: p.id, acknowledgedByMe: true });
};
