import { Candidate, Interview, Requisition } from '../models/index.js';
import { getSettings } from './settings.js';

export type CoolingScope = 'all_jobs' | 'same_position';
export type CoolingStartTrigger = 'rejection_date' | 'last_interview_date';

export interface CoolingPolicy {
  enabled: boolean;
  durationDays: number;
  scope: CoolingScope;
  startTrigger: CoolingStartTrigger;
  notificationMessage: string;
}

export const DEFAULT_COOLING_MESSAGE =
  'Thank you for your interest in {company}. A candidate cooling-off period applies until {eligibleDate}. You are welcome to apply again after that date.';

export const DEFAULT_COOLING_POLICY: CoolingPolicy = {
  enabled: true,
  durationDays: 90,
  scope: 'all_jobs',
  startTrigger: 'rejection_date',
  notificationMessage: DEFAULT_COOLING_MESSAGE,
};

export function resolveCoolingPolicy(settings?: any): CoolingPolicy {
  const raw = settings?.recruitmentCooling || {};
  const duration = Number(raw.durationDays);
  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : DEFAULT_COOLING_POLICY.enabled,
    durationDays: Number.isFinite(duration) && duration >= 1 && duration <= 730 ? Math.round(duration) : DEFAULT_COOLING_POLICY.durationDays,
    scope: raw.scope === 'same_position' ? 'same_position' : 'all_jobs',
    startTrigger: raw.startTrigger === 'last_interview_date' ? 'last_interview_date' : 'rejection_date',
    notificationMessage:
      typeof raw.notificationMessage === 'string' && raw.notificationMessage.trim()
        ? raw.notificationMessage.trim()
        : DEFAULT_COOLING_MESSAGE,
  };
}

export async function getCoolingPolicy(): Promise<{ policy: CoolingPolicy; company: string }> {
  const s = await getSettings();
  return {
    policy: resolveCoolingPolicy(s),
    company: s.company || 'DNAsset',
  };
}

export function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

export function remainingCoolingDays(until?: Date | string | null, now = new Date()): number {
  if (!until) return 0;
  const diff = new Date(until).getTime() - now.getTime();
  return diff > 0 ? Math.ceil(diff / 86_400_000) : 0;
}

export function formatCoolingDate(d: Date): string {
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

export function renderCoolingNotification(
  template: string,
  vars: { candidateName?: string; company?: string; eligibleDate: string; remainingDays: number; jobTitle?: string },
): string {
  return (template || DEFAULT_COOLING_MESSAGE)
    .replace(/\{candidateName\}/gi, vars.candidateName || 'Candidate')
    .replace(/\{company\}/gi, vars.company || 'our company')
    .replace(/\{eligibleDate\}/gi, vars.eligibleDate)
    .replace(/\{remainingDays\}/gi, String(vars.remainingDays))
    .replace(/\{jobTitle\}/gi, vars.jobTitle || 'this position');
}

export function normalizePhone10(phone?: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

export function buildIdentityOrQuery(opts: { email?: string; phone?: string; resumeHash?: string }): any[] {
  const or: any[] = [];
  if (opts.email && opts.email.includes('@')) {
    or.push({ email: opts.email.trim().toLowerCase() });
  }
  const phone10 = normalizePhone10(opts.phone);
  if (phone10) {
    or.push({ phone: new RegExp(`${phone10}$`) });
  }
  if (opts.resumeHash && opts.resumeHash.trim()) {
    or.push({ resumeHash: opts.resumeHash.trim() });
  }
  return or;
}

export interface ActiveCoolingResult {
  candidate: any;
  previousApplication: {
    candidateId: string;
    requisitionId: string;
    requisitionCode: string;
    requisitionTitle: string;
    rejectedAt: Date | null;
    coolingStartedAt: Date | null;
    eligibleDate: Date;
    remainingDays: number;
    durationDays: number;
    rejectionReason: string;
  };
  candidateMessage: string;
  hrMessage: string;
}

/**
 * Checks whether a candidate currently has an active cooling-off restriction matching reliable
 * identity fields (email, normalized phone, or resume SHA-256 hash) and configured scope.
 */
export async function findActiveCoolingCandidate(opts: {
  email?: string;
  phone?: string;
  resumeHash?: string;
  requisitionId?: string;
  jobTitle?: string;
  excludeCandidateId?: string;
  candidateName?: string;
}): Promise<ActiveCoolingResult | null> {
  const { policy, company } = await getCoolingPolicy();
  if (!policy.enabled) return null;

  const or = buildIdentityOrQuery(opts);
  if (!or.length) return null;

  const now = new Date();
  const query: any = {
    $or: or,
    coolingPeriodUntil: { $gt: now },
  };
  if (opts.excludeCandidateId) {
    query._id = { $ne: opts.excludeCandidateId };
  }

  const matches = await Candidate.find(query)
    .select('name email phone stage requisitionId rejectedAt rejectionReason coolingStartedAt coolingPeriodUntil coolingDurationDays coolingScope coolingReason')
    .populate('requisitionId', 'code title dept')
    .sort({ coolingPeriodUntil: -1 })
    .lean();

  if (!matches.length) return null;

  let targetTitle = (opts.jobTitle || '').trim().toLowerCase();
  if (!targetTitle && opts.requisitionId && policy.scope === 'same_position') {
    const reqDoc = await Requisition.findById(opts.requisitionId).select('title').lean();
    targetTitle = (reqDoc?.title || '').trim().toLowerCase();
  }

  const applicable = matches.find((m: any) => {
    if (policy.scope === 'all_jobs') return true;
    if (!opts.requisitionId && !targetTitle) return true;
    const prevReqId = String(m.requisitionId?._id || m.requisitionId || '');
    const prevTitle = String(m.requisitionId?.title || '').trim().toLowerCase();
    return Boolean(
      (opts.requisitionId && prevReqId === String(opts.requisitionId)) ||
        (targetTitle && prevTitle && prevTitle === targetTitle),
    );
  });

  if (!applicable) return null;

  const eligibleDate = new Date(applicable.coolingPeriodUntil!);
  const rem = remainingCoolingDays(eligibleDate, now);
  const eligibleLabel = formatCoolingDate(eligibleDate);
  const prevReq: any = applicable.requisitionId;
  const rejectedLabel = applicable.rejectedAt ? formatCoolingDate(new Date(applicable.rejectedAt)) : 'N/A';

  const candidateMessage = renderCoolingNotification(policy.notificationMessage, {
    candidateName: opts.candidateName || applicable.name,
    company,
    eligibleDate: eligibleLabel,
    remainingDays: rem,
    jobTitle: prevReq?.title,
  });

  const prevLabel = prevReq?.code ? `${prevReq.code} (${prevReq.title})` : prevReq?.title || 'Previous opening';
  const hrMessage = `Cooling-off Active until ${eligibleLabel} (${rem} day${rem === 1 ? '' : 's'} remaining). Previous application: ${prevLabel}, rejected on ${rejectedLabel}.`;

  return {
    candidate: applicable,
    previousApplication: {
      candidateId: String(applicable._id),
      requisitionId: String(prevReq?._id || applicable.requisitionId || ''),
      requisitionCode: prevReq?.code || '',
      requisitionTitle: prevReq?.title || '',
      rejectedAt: applicable.rejectedAt || null,
      coolingStartedAt: applicable.coolingStartedAt || applicable.rejectedAt || null,
      eligibleDate,
      remainingDays: rem,
      durationDays: applicable.coolingDurationDays || policy.durationDays,
      rejectionReason: applicable.rejectionReason || applicable.coolingReason || '',
    },
    candidateMessage,
    hrMessage,
  };
}

/**
 * Computes cooling-period fields and a history entry when a candidate is rejected.
 */
export async function computeCoolingFieldsOnReject(opts: {
  candidateId: string;
  requisition?: { _id?: any; code?: string; title?: string } | null;
  reason: string;
  now?: Date;
}) {
  const { policy } = await getCoolingPolicy();
  const rejectedAt = opts.now ?? new Date();
  const reason = (opts.reason || '').trim();

  if (!policy.enabled) {
    return {
      setFields: {
        rejectedAt,
        rejectionReason: reason,
      } as Record<string, any>,
      unsetFields: {
        coolingPeriodUntil: 1,
      } as Record<string, any>,
      historyEntry: null,
    };
  }

  let coolingStartedAt = rejectedAt;
  if (policy.startTrigger === 'last_interview_date') {
    const lastIv = await Interview.findOne({ candidateId: opts.candidateId, status: 'Completed' })
      .sort({ date: -1, updatedAt: -1 })
      .select('date startTime')
      .lean();
    if (lastIv?.date) {
      const parsed = new Date(`${lastIv.date}T${lastIv.startTime || '00:00'}:00+05:30`);
      if (!Number.isNaN(parsed.getTime()) && parsed <= rejectedAt) {
        coolingStartedAt = parsed;
      }
    }
  }

  const coolingPeriodUntil = addDays(coolingStartedAt, policy.durationDays);
  const isActive = coolingPeriodUntil > rejectedAt;

  return {
    setFields: {
      rejectedAt,
      rejectionReason: reason,
      coolingStartedAt,
      coolingPeriodUntil,
      coolingDurationDays: policy.durationDays,
      coolingScope: policy.scope,
      coolingReason: reason
        ? `${reason} (${policy.durationDays}-day cooling period)`
        : `${policy.durationDays}-day cooling period`,
    } as Record<string, any>,
    unsetFields: {
      coolingRemovedAt: 1,
      coolingRemovedBy: 1,
      coolingRemovalReason: 1,
    } as Record<string, any>,
    historyEntry: {
      rejectedAt,
      coolingStartedAt,
      coolingUntil: coolingPeriodUntil,
      durationDays: policy.durationDays,
      scope: policy.scope,
      requisitionId: opts.requisition?._id || undefined,
      requisitionCode: opts.requisition?.code || '',
      requisitionTitle: opts.requisition?.title || '',
      reason,
      status: isActive ? ('active' as const) : ('expired' as const),
    },
  };
}

export type CandidateCoolingNormalized<T extends Record<string, any>> = T & {
  coolingStatus: 'none' | 'active' | 'expired' | 'removed';
  remainingCoolingDays: number;
  coolingHistory: any[];
};

/** Normalizes coolingHistory status (turns past-due 'active' entries into 'expired'). */
export function normalizeCandidateCooling<T extends Record<string, any>>(
  cand: T,
  now = new Date(),
): CandidateCoolingNormalized<T> {
  const remainingDays = remainingCoolingDays(cand.coolingPeriodUntil, now);
  const hasHadCooling = Boolean(cand.coolingPeriodUntil || cand.coolingRemovedAt || cand.coolingHistory?.length);
  let coolingStatus: 'none' | 'active' | 'expired' | 'removed' = 'none';
  if (remainingDays > 0) {
    coolingStatus = 'active';
  } else if (cand.coolingRemovedAt && (!cand.coolingPeriodUntil || new Date(cand.coolingPeriodUntil) <= new Date(cand.coolingRemovedAt))) {
    coolingStatus = 'removed';
  } else if (hasHadCooling && cand.coolingPeriodUntil && new Date(cand.coolingPeriodUntil) <= now) {
    coolingStatus = 'expired';
  } else if (cand.coolingRemovedAt) {
    coolingStatus = 'removed';
  }

  const history = Array.isArray(cand.coolingHistory)
    ? cand.coolingHistory.map((h: any) => ({
        ...h,
        status: h.status === 'active' && h.coolingUntil && new Date(h.coolingUntil) <= now ? 'expired' : h.status,
      }))
    : [];

  return {
    ...cand,
    coolingStatus,
    remainingCoolingDays: remainingDays,
    coolingHistory: history,
  };
}
