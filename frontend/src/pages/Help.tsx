import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Card, Empty, PageHead, Pill, Progress, Table } from '../components/ui';

/**
 * Acceptance scenarios adapted from the reference test guide. Names refer to the
 * fictional development seed (npm run seed:dev); on a real deployment use your own people.
 * Ticks are a personal checklist kept in this browser only.
 */
const GUIDE: [string, string, string[], string?][] = [
  ['First HR sign-in', 'HR admin', ['Run npm run bootstrap:admin -- --email you@company.in --name "Your Name" once against the target database.', 'Open the one-time setup link it prints, choose a password (12+ characters) and sign in.', 'Dashboard shows headcount, present today, pending approvals and open positions.'], '/'],
  ['Create an employee and invite them', 'HR admin', ['Employees → Add employee. Try an invalid PAN (ABC123) or a duplicate email to see validation.', 'Save. The next EMP code is assigned and a one-time setup link is shown once. Nothing is emailed.', 'Onboarding now lists a 10-step checklist for the new joiner.'], '/employees'],
  ['Employee self-service', 'New employee', ['Open the setup link, set a password, sign in.', 'Check in from the dashboard, then check out. Times are recorded by the server in IST.', 'My workspace → update mobile; bank changes need your password again. Tick your own onboarding tasks.'], '/me'],
  ['Access is enforced by the server', 'Any', ['As an employee, open /employees or /payroll directly: the API returns 403 and the page shows the error, not data.', 'As a manager, Employees lists only direct reports, without salary, PAN or bank details.', 'Approvals never shows your own requests, and approving your own request via the API is rejected.'], '/approvals'],
  ['Leave application and approval', 'Employee → manager', ['Apply CL for two working days next week. The balance shows it as pending.', 'Try an overlapping request: it is refused.', 'As the manager: Approvals → Approve. The balance is reduced and status is Approved.'], '/leave'],
  ['Attendance regularisation', 'Employee → manager', ['Attendance → a past day with no record → Request correction.', 'As the manager approve it. The register now shows the corrected times.'], '/attendance'],
  ['Expense paid exactly once', 'Employee → manager → HR', ['Submit a Travel claim of ₹1,200 (receipt upload works only if storage is configured).', 'Manager approves it.', 'HR calculates payroll for the month: the line includes the reimbursement. Lock the run: the claim becomes Paid via payroll.', 'Mark paid is no longer offered for it, and a second run cannot include it again.'], '/expenses'],
  ['Payroll and payslips', 'HR → employee', ['Compensation → Calculator: ₹12,00,000, Karnataka. Check basic, HRA, PF, PT, TDS and take-home.', 'Payroll → calculate a draft. Review warnings (missing attendance, unverified rules).', 'Lock the run. Locked lines cannot change; corrections go through adjustments in a later run.', 'Sign in as an employee: Payroll → My payslips → open, print or download.'], '/payroll'],
  ['Statutory compliance', 'HR', ['Statutory compliance → pick the locked month. Review PF, ESI, PT by state and TDS.', 'Data checks list missing UAN/PAN. Fix the employee record and recalculate a later run.', 'Download the CSV exports and record a filing reference. No portal submission happens.'], '/compliance'],
  ['Recruitment to hire', 'HR', ['Recruitment → Requisitions: open a role with one opening.', 'Pipeline: move a candidate Applied → Screening → Interview → Offer.', 'Offers: draft from a template, edit and save a version, download, mark Sent, then Accepted.', 'Hire: one step creates the employee, login link, onboarding, benefits and training. A second hire on the same requisition is refused when it is full.'], '/recruitment'],
  ['Performance cycle', 'Employee → manager', ['Add goals totalling exactly 100% and submit.', 'Self-assess each goal 1–5 and submit.', 'As the manager rate each goal and complete the review. The overall rating is the weighted average.'], '/performance'],
  ['Learning', 'HR → employee', ['Add a mandatory course: it is assigned to every current employee.', 'As an employee mark it complete. The compliance report updates.'], '/learning'],
  ['Compensation revision', 'HR', ['Compensation → Revisions → add +10% effective the 16th of a future month.', 'Calculate that month: pay is prorated across the change day by day.'], '/compensation'],
  ['Assets', 'HR → employee', ['Add a laptop; registering the same serial again is refused.', 'Assign it; assigning it to a second person is refused.', 'As the employee, Assets lists it.'], '/assets'],
  ['Confidential POSH case', 'Employee → manager → HR', ['As an employee raise a POSH complaint.', 'As their manager: the case is not visible.', 'As HR without case access: not visible. Grant case access in Settings → Accounts, then add a private note and set In progress. The employee does not see the private note.'], '/cases'],
  ['Offboarding and full and final', 'Employee → manager → HR', ['Employee resigns from Offboarding. Manager approves with a last working day.', 'HR records the asset return, exit interview and clearance tasks. Settlement is blocked while anything is open.', 'On or after the last day, review the preview (unpaid salary days, EL encashment, gratuity, notice recovery) and settle.', 'The employee is Exited, their login is disabled and existing sessions end.'], '/offboarding'],
  ['Backup and restore', 'Administrator', ['Follow the README: mongodump against Atlas into a dated folder outside the repository.', 'Restore into a new, empty database name with mongorestore --nsFrom/--nsTo and point a local .env at it to verify.'], '/settings'],
];
const KEY = 'hrms-guide';

export function Help() {
  const { scenarioId } = useParams<{ scenarioId?: string }>();
  const navigate = useNavigate();
  const [done, setDone] = useState<Record<number, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; }
  });
  const toggle = (i: number) => {
    const next = { ...done, [i]: !done[i] };
    setDone(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* personal checklist only */ }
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
    const [title, who, steps, targetPath] = item;
    return (
      <>
        <PageHead
          title={`Scenario ${idx + 1}: ${title}`}
          desc={`Role: ${who}`}
          actions={
            <div className="inline">
              <button type="button" className="btn" onClick={() => navigate('/help')}>
                ← Back to Help
              </button>
              {idx > 0 && (
                <button type="button" className="btn" onClick={() => navigate(`/help/${idx}`)}>
                  ‹ Previous
                </button>
              )}
              {idx < GUIDE.length - 1 && (
                <button type="button" className="btn" onClick={() => navigate(`/help/${idx + 2}`)}>
                  Next ›
                </button>
              )}
              {targetPath && (
                <Link className="btn primary" to={targetPath}>
                  Open Module
                </Link>
              )}
            </div>
          }
        />
        <Card
          title="Acceptance Test Steps"
          actions={
            <label className="chk">
              <input type="checkbox" checked={!!done[idx]} onChange={() => toggle(idx)} />
              Passed
            </label>
          }
        >
          <ol className="steps" style={{ display: 'grid', gap: 10 }}>
            {steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHead title="Help & acceptance tests" />
      <div className="row"><Progress done={Object.values(done).filter(Boolean).length} total={GUIDE.length} /></div>
      <Card title="Acceptance Test Scenarios">
        <Table
          rows={GUIDE.map(([title, who, steps], i) => ({ i, num: i + 1, title, who, stepCount: steps.length }))}
          keyOf={(r: any) => String(r.num)}
          cols={[
            {
              h: 'Scenario',
              f: (r: any) => (
                <Link className="link mono" to={`/help/${r.num}`}>
                  Scenario {r.num}
                </Link>
              ),
            },
            {
              h: 'Title',
              f: (r: any) => (
                <Link className="link" to={`/help/${r.num}`}>
                  <b>{r.title}</b>
                </Link>
              ),
            },
            { h: 'Role', f: (r: any) => <Pill>{r.who}</Pill> },
            { h: 'Steps', k: 'stepCount', num: true },
            {
              h: 'Status',
              f: (r: any) => (
                <label className="chk">
                  <input type="checkbox" checked={!!done[r.i]} onChange={() => toggle(r.i)} />
                  {done[r.i] ? <Pill kind="good">Passed</Pill> : <span className="sm muted">Pending</span>}
                </label>
              ),
            },
            {
              h: '',
              f: (r: any) => (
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
