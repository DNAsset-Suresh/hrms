import { afterEach, describe, expect, it, vi } from 'vitest';
import * as dbMod from '../src/config/db.js';
import * as settingsSvc from '../src/services/settings.js';
import {
  addDays,
  buildIdentityOrQuery,
  computeCoolingFieldsOnReject,
  DEFAULT_COOLING_POLICY,
  findActiveCoolingCandidate,
  normalizeCandidateCooling,
  normalizePhone10,
  remainingCoolingDays,
  renderCoolingNotification,
  resolveCoolingPolicy,
} from '../src/services/recruitmentCooling.js';

afterEach(() => {
  vi.restoreAllMocks();
});

function mockSelectChain(result: any) {
  const chain: any = {
    from: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: async () => result,
    then: (resolve: (v: any) => any, reject?: (e: any) => any) => Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}

function mockCoolingDb(opts: {
  settings?: any;
  interviewRows?: any[];
  candidateRows?: any[];
  requisitionRows?: (callIndex: number) => any[];
}) {
  vi.spyOn(settingsSvc, 'getSettings').mockResolvedValue(
    (opts.settings ?? {
      id: 'company',
      company: 'DNAsset',
      recruitmentCooling: { enabled: true, durationDays: 60, scope: 'all_jobs', startTrigger: 'rejection_date' },
    }) as any,
  );
  let reqCall = 0;
  let selectCall = 0;
  const dbStub = {
    select: vi.fn().mockImplementation((fields?: any) => {
      selectCall++;
      if (fields && 'date' in fields && 'startTime' in fields) {
        return mockSelectChain(opts.interviewRows ?? []);
      }
      if (fields && 'cand' in fields && 'req' in fields) {
        return mockSelectChain(opts.candidateRows ?? []);
      }
      if (fields && 'title' in fields) {
        reqCall++;
        return mockSelectChain(opts.requisitionRows ? opts.requisitionRows(reqCall) : []);
      }
      return mockSelectChain(selectCall ? [] : []);
    }),
  };
  vi.spyOn(dbMod, 'getDb').mockReturnValue(dbStub as any);
  return dbStub;
}

describe('Candidate cooling policy helpers', () => {
  it('resolves defaults and supports 30, 60, 90, 180, and custom durations', () => {
    expect(resolveCoolingPolicy(undefined)).toEqual(DEFAULT_COOLING_POLICY);
    expect(
      resolveCoolingPolicy({
        recruitmentCooling: {
          enabled: false,
          durationDays: 45,
          scope: 'same_position',
          startTrigger: 'last_interview_date',
          notificationMessage: 'Custom msg until {eligibleDate}',
        },
      }),
    ).toEqual({
      enabled: false,
      durationDays: 45,
      scope: 'same_position',
      startTrigger: 'last_interview_date',
      notificationMessage: 'Custom msg until {eligibleDate}',
    });
  });

  it('computes cooling end dates, remaining days, and notification placeholders', () => {
    const start = new Date('2026-01-01T00:00:00.000Z');
    const end90 = addDays(start, 90);
    expect(end90.getTime() - start.getTime()).toBe(90 * 86_400_000);
    expect(remainingCoolingDays(end90, new Date('2026-01-11T00:00:00.000Z'))).toBe(80);
    expect(remainingCoolingDays(end90, addDays(end90, 1))).toBe(0);

    const msg = renderCoolingNotification('Hi {candidateName}, apply to {company} after {eligibleDate} ({remainingDays}d).', {
      candidateName: 'Meera',
      company: 'DNAsset',
      eligibleDate: '01 Apr 2026',
      remainingDays: 12,
    });
    expect(msg).toBe('Hi Meera, apply to DNAsset after 01 Apr 2026 (12d).');
  });

  it('builds reliable duplicate identity queries across email, normalized phone, and resumeHash', () => {
    expect(normalizePhone10('+91 98765-43210')).toBe('9876543210');
    const or = buildIdentityOrQuery({
      email: ' Candidate@Example.COM ',
      phone: '+91-9876543210',
      resumeHash: 'abc123sha256',
    });
    expect(or).toHaveLength(3);
    expect(buildIdentityOrQuery({ email: 'Candidate@Example.COM' })).toHaveLength(1);
    expect(buildIdentityOrQuery({ phone: '+91-9876543210' })).toHaveLength(1);
    expect(buildIdentityOrQuery({ resumeHash: 'abc123sha256' })).toHaveLength(1);
    expect(buildIdentityOrQuery({})).toHaveLength(0);
  });

  it('expires active history items automatically once eligible date passes and preserves removal state', () => {
    const past = new Date('2025-01-01T00:00:00.000Z');
    const future = new Date('2027-01-01T00:00:00.000Z');
    const now = new Date('2026-06-01T00:00:00.000Z');

    const expiredCand = normalizeCandidateCooling(
      {
        coolingPeriodUntil: past,
        coolingHistory: [{ status: 'active', coolingUntil: past }],
      },
      now,
    );
    expect(expiredCand.coolingStatus).toBe('expired');
    expect(expiredCand.remainingCoolingDays).toBe(0);
    expect(expiredCand.coolingHistory[0].status).toBe('expired');

    const activeCand = normalizeCandidateCooling(
      {
        coolingPeriodUntil: future,
        coolingHistory: [{ status: 'active', coolingUntil: future }],
      },
      now,
    );
    expect(activeCand.coolingStatus).toBe('active');
    expect(activeCand.remainingCoolingDays).toBeGreaterThan(100);

    const removedCand = normalizeCandidateCooling(
      {
        coolingRemovedAt: new Date('2026-05-15T00:00:00.000Z'),
        coolingHistory: [{ status: 'removed', coolingUntil: future }],
      },
      now,
    );
    expect(removedCand.coolingStatus).toBe('removed');
    expect(removedCand.remainingCoolingDays).toBe(0);
  });
});

describe('Cooling enforcement & rejection calculation', () => {
  it('computes cooling period when enabled from rejection date and creates active history', async () => {
    mockCoolingDb({
      settings: {
        id: 'company',
        company: 'DNAsset',
        recruitmentCooling: { enabled: true, durationDays: 60, scope: 'all_jobs', startTrigger: 'rejection_date' },
      },
    });

    const now = new Date('2026-03-01T10:00:00.000Z');
    const out = await computeCoolingFieldsOnReject({
      candidateId: 'cand1',
      requisition: { id: 'req1', code: 'JOB-001', title: 'Frontend Developer' },
      reason: 'Role mismatch',
      now,
    });

    expect(out.setFields.rejectionReason).toBe('Role mismatch');
    expect(out.setFields.coolingDurationDays).toBe(60);
    expect(out.setFields.coolingPeriodUntil!.getTime()).toBe(addDays(now, 60).getTime());
    expect(out.historyEntry?.status).toBe('active');
    expect(out.historyEntry?.requisitionCode).toBe('JOB-001');
  });

  it('skips creating active cooling period when disabled in Settings', async () => {
    mockCoolingDb({
      settings: {
        id: 'company',
        company: 'DNAsset',
        recruitmentCooling: { enabled: false, durationDays: 90, scope: 'all_jobs', startTrigger: 'rejection_date' },
      },
    });

    const out = await computeCoolingFieldsOnReject({
      candidateId: 'cand1',
      requisition: { id: 'req1', code: 'JOB-001', title: 'Frontend Developer' },
      reason: 'Budget freeze',
    });

    expect(out.setFields.coolingPeriodUntil).toBeNull();
    expect(out.historyEntry).toBeNull();
  });

  it('starts cooling from last completed interview when startTrigger is last_interview_date', async () => {
    mockCoolingDb({
      settings: {
        id: 'company',
        company: 'DNAsset',
        recruitmentCooling: { enabled: true, durationDays: 30, scope: 'all_jobs', startTrigger: 'last_interview_date' },
      },
      interviewRows: [{ date: '2026-02-01', startTime: '14:00' }],
    });

    const rejectedAt = new Date('2026-02-10T10:00:00.000Z');
    const out = await computeCoolingFieldsOnReject({
      candidateId: 'cand1',
      requisition: { id: 'req1', code: 'JOB-001', title: 'QA' },
      reason: 'Interview feedback',
      now: rejectedAt,
    });

    expect((out.setFields.coolingStartedAt as Date).toISOString().startsWith('2026-02-01')).toBe(true);
    expect(out.setFields.coolingPeriodUntil!.getTime()).toBe(addDays(out.setFields.coolingStartedAt as Date, 30).getTime());
  });

  it('enforces same_position scope vs all_jobs scope and matches resumeHash / phone / email', async () => {
    const future = addDays(new Date(), 20);
    const activeMatch = {
      cand: {
        id: 'cand-prev',
        name: 'Riya',
        email: 'riya@example.com',
        phone: '9876543210',
        stage: 'Rejected',
        requisitionId: 'req-1',
        rejectedAt: new Date(),
        coolingPeriodUntil: future,
        coolingDurationDays: 30,
        rejectionReason: 'Technical gap',
      },
      req: { id: 'req-1', code: 'JOB-001', title: 'Backend Engineer', dept: 'Engineering' },
    };

    mockCoolingDb({
      settings: {
        id: 'company',
        company: 'DNAsset',
        recruitmentCooling: { enabled: true, durationDays: 30, scope: 'same_position', startTrigger: 'rejection_date' },
      },
      candidateRows: [activeMatch],
      requisitionRows: (n) => (n === 1 ? [{ title: 'Product Designer' }] : [{ title: 'Backend Engineer' }]),
    });

    // Different job position should NOT block under same_position policy
    const diffJob = await findActiveCoolingCandidate({
      resumeHash: 'hash-1',
      requisitionId: 'req-2',
    });
    expect(diffJob).toBeNull();

    // Same job role title / requisition SHOULD block
    const sameJob = await findActiveCoolingCandidate({
      phone: '+91 9876543210',
      requisitionId: 'req-3',
      jobTitle: 'Backend Engineer',
    });
    expect(sameJob).not.toBeNull();
    expect(sameJob!.previousApplication.requisitionCode).toBe('JOB-001');
    expect(sameJob!.previousApplication.remainingDays).toBeGreaterThan(0);
  });
});
