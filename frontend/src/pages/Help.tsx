import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Card, Empty, PageHead, Pill, Progress, Table } from '../components/ui';
import { useI18n } from '../hooks/i18n';

interface GuideScenario {
  readonly num: number;
  readonly title: string;
  readonly who: string;
  readonly steps: readonly string[];
  readonly targetPath?: string;
}

const GUIDE: readonly GuideScenario[] = [
  {
    num: 1,
    title: 'FastAPI SSO & Dev Persona Sign-in',
    who: 'HR admin',
    steps: [
      'Initialize local PostgreSQL 19 schema via Alembic and seed reference rows.',
      'Sign in via Entra SSO or development persona switcher backed by GET /api/v1/auth/me.',
      'Dashboard displays role-scoped FastAPI counts, IST date, and pending SOPs.',
    ],
    targetPath: '/',
  },
  {
    num: 2,
    title: 'Create Employee, Assignments & Statutory Unmask',
    who: 'HR admin',
    steps: [
      'Employees -> Add employee under an active company, branch, and designation.',
      'Open Employee Profiles to inspect assignments and trigger purpose-audited statutory ID unmask.',
      'Onboarding lists the auto-assigned joiner checklist for the new hire.',
    ],
    targetPath: '/employees',
  },
  {
    num: 3,
    title: '6-Step PDP Access Enforcement & SoD',
    who: 'Any',
    steps: [
      'Restricted modules reject unauthorized roles via FastAPI 403 PDP decisions recorded in hr_policy_decisions.',
      'Managers inspect only direct/dotted reports; restricted medical/statutory views require X-Access-Purpose.',
      'Approvals enforces Segregation of Duties (SoD), blocking self-approval with an explicit alert.',
    ],
    targetPath: '/approvals',
  },
  {
    num: 4,
    title: 'Leave Application, Approval & Medical Doc Audit',
    who: 'Employee -> Manager -> HR',
    steps: [
      'Apply leave in Leave; balances validate ledger availability and LOP confirmation.',
      'Recommend or Approve from Leave or Approvals; ledger balance updates atomically.',
      'Open medical certificates with mandatory X-Access-Purpose logged to hr_restricted_access_log.',
    ],
    targetPath: '/leave',
  },
  {
    num: 5,
    title: 'Payroll Run, Dual-Control Finalisation & FMS Boundary',
    who: 'HR / Payroll -> Finance',
    steps: [
      'Create Payroll Period and run Payroll execute against locked Attendance period.',
      'Submit run (with variance note if > 5%) and have a second reviewer Finalise under SoD.',
      'Inspect Expenses & Branch Finance projections exposed read-only to BTP FMS.',
    ],
    targetPath: '/payroll',
  },
  {
    num: 6,
    title: 'Performance Goals (100%), KPIs & SOPs',
    who: 'Employee -> Manager',
    steps: [
      'Set cycle goals totaling exactly 100% weight via PUT /api/v1/performance/goals.',
      'Initiate review cycle and submit Self/Manager/HR reviews.',
      'Publish and acknowledge mandatory SOPs and record KPI actuals.',
    ],
    targetPath: '/performance',
  },
  {
    num: 7,
    title: 'Executive Summary Rollups, AI Channel & PG19 Backup',
    who: 'Executive / Admin',
    steps: [
      'Query consolidated rollups (<= 366 days, k >= 5 suppression) and create purpose-logged CSV/XLSX exports.',
      'Test high-impact prompt guardrails in AI Assistant (HR-SCR-15) logged to hr_ai_interactions.',
      'Verify PostgreSQL 19 backups via pg_dump / pg_restore and Alembic migration status.',
    ],
    targetPath: '/analytics',
  },
];

const KEY = 'hrms-guide';

export function Help() {
  const { scenarioId } = useParams<{ scenarioId?: string }>();
  const navigate = useNavigate();
  const { t } = useI18n();
  const [done, setDone] = useState<Record<number, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(KEY) || '{}') as Record<number, boolean>;
    } catch {
      return {};
    }
  });

  const toggle = (num: number) => {
    const next = { ...done, [num]: !done[num] };
    setDone(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Personal checklist storage is optional.
    }
  };

  if (scenarioId) {
    const idx = Number(scenarioId) - 1;
    const item = Number.isInteger(idx) && idx >= 0 && idx < GUIDE.length ? GUIDE[idx] : null;
    if (!item) {
      return (
        <>
          <PageHead
            title="Scenario not found"
            actions={<button type="button" className="btn" onClick={() => navigate('/help')}>← Back to Help</button>}
          />
          <Empty>That acceptance test scenario does not exist.</Empty>
        </>
      );
    }
    return (
      <>
        <PageHead
          title={`Scenario ${item.num}: ${item.title}`}
          desc={`Role: ${item.who}`}
          actions={
            <div className="inline">
              <button type="button" className="btn" onClick={() => navigate('/help')}>← Back to Help</button>
              {idx > 0 && <button type="button" className="btn" onClick={() => navigate(`/help/${idx}`)}>‹ Previous</button>}
              {idx < GUIDE.length - 1 && <button type="button" className="btn" onClick={() => navigate(`/help/${idx + 2}`)}>Next ›</button>}
              {item.targetPath && <Link className="btn primary" to={item.targetPath}>Open Module</Link>}
            </div>
          }
        />
        <Card
          title="Acceptance Test Steps"
          actions={
            <label className="chk">
              <input type="checkbox" checked={Boolean(done[item.num])} onChange={() => toggle(item.num)} />
              Passed
            </label>
          }
        >
          <ol className="steps" style={{ display: 'grid', gap: 10 }}>
            {item.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHead
        title={t('help.title', 'Help & acceptance tests')}
        desc="FastAPI + PostgreSQL 19 end-to-end verification checklist across HR R1/R2/R3."
      />
      <div className="row">
        <Progress done={Object.values(done).filter(Boolean).length} total={GUIDE.length} label="Scenario checklist progress" />
      </div>
      <Card title="Acceptance Test Scenarios">
        <Table<GuideScenario>
          rows={[...GUIDE]}
          keyOf={(r) => String(r.num)}
          cols={[
            { h: 'Scenario', f: (r) => <Link className="link mono" to={`/help/${r.num}`}>Scenario {r.num}</Link> },
            { h: 'Title', f: (r) => <Link className="link" to={`/help/${r.num}`}><b>{r.title}</b></Link> },
            { h: 'Role', f: (r) => <Pill>{r.who}</Pill> },
            { h: 'Steps', f: (r) => r.steps.length, num: true },
            {
              h: 'Status',
              f: (r) => (
                <label className="chk">
                  <input type="checkbox" checked={Boolean(done[r.num])} onChange={() => toggle(r.num)} />
                  {done[r.num] ? <Pill kind="good">Passed</Pill> : <span className="sm muted">Pending</span>}
                </label>
              ),
            },
            {
              h: 'Actions',
              f: (r) => (
                <button type="button" className="btn sm primary" onClick={() => navigate(`/help/${r.num}`)}>
                  Open
                </button>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}
