import { useState } from 'react';
import { Async, Card, Kpi, Pill, Table } from '../../components/ui';
import { useGet } from '../../hooks/data';
import type { EmployeeOptionOut } from '../../services/api/employees';
import type { KpiOut, ReviewOut } from '../../services/api/insights';
import { toQueryString } from '../../services/api/queryString';
import { GoalBuilderModal, InitiateCycleModal, SubmitReviewModal } from './GoalAndReviewModals';

interface GoalsAndReviewsPanelProps {
  readonly canReview: boolean;
  readonly canCalibrate: boolean;
  readonly meEmployeeId: string | null;
}

function defaultCycleCode(): string {
  const now = new Date();
  return `${now.getFullYear()}-${now.getMonth() < 6 ? 'H1' : 'H2'}`;
}

export function GoalsAndReviewsPanel({
  canReview,
  canCalibrate,
  meEmployeeId,
}: GoalsAndReviewsPanelProps) {
  const [cycleFilter, setCycleFilter] = useState(defaultCycleCode());
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [goalOpen, setGoalOpen] = useState(false);
  const [initOpen, setInitOpen] = useState(false);
  const [activeReview, setActiveReview] = useState<ReviewOut | null>(null);

  const employeesQ = useGet<EmployeeOptionOut[]>(canReview ? '/employees?view=options' : null);
  const kpisQ = useGet<KpiOut[]>('/performance/kpis');
  const reviewsPath = `/performance/reviews${toQueryString({
    employee_id: employeeFilter || undefined,
    review_cycle_code: cycleFilter.trim() || undefined,
  })}`;
  const reviewsQ = useGet<ReviewOut[]>(reviewsPath);

  const employees = employeesQ.data ?? [];
  const kpis = kpisQ.data ?? [];

  const empLabelOf = (empId: string): string => {
    const match = employees.find((e) => e.employee_id === empId);
    return match ? `${match.display_name} (${match.employee_number})` : empId;
  };

  return (
    <>
      <Card
        title="Appraisal Cycles & Reviews"
        actions={
          <div className="inline">
            <button type="button" className="btn" onClick={() => setGoalOpen(true)}>
              Set Goals (100%)
            </button>
            {canReview && (
              <button type="button" className="btn primary" onClick={() => setInitOpen(true)}>
                Initiate Cycle
              </button>
            )}
          </div>
        }
      >
        <div className="grid-form" style={{ marginBottom: 12 }}>
          <div className="fld">
            <label htmlFor="perf-cycle-filter">Review cycle</label>
            <input
              id="perf-cycle-filter"
              value={cycleFilter}
              onChange={(e) => setCycleFilter(e.target.value)}
              placeholder="2026-H2"
            />
          </div>
          {canReview && (
            <div className="fld">
              <label htmlFor="perf-emp-filter">Employee scope</label>
              <select
                id="perf-emp-filter"
                value={employeeFilter}
                onChange={(e) => setEmployeeFilter(e.target.value)}
              >
                <option value="">All visible reviews</option>
                {employees.map((e) => (
                  <option key={e.employee_id} value={e.employee_id}>
                    {e.display_name} ({e.employee_number})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <Async q={reviewsQ}>
          {(rows) => (
            <>
              <div className="kpis" style={{ marginBottom: 12 }}>
                <Kpi label="Visible reviews" value={rows.length} />
                <Kpi label="Draft" value={rows.filter((r) => r.review_status === 'DRAFT').length} />
                <Kpi label="Submitted" value={rows.filter((r) => r.review_status === 'SUBMITTED').length} />
                <Kpi
                  label="Calibrated / Shared"
                  value={rows.filter((r) => r.review_status === 'CALIBRATED' || r.review_status === 'SHARED').length}
                />
              </div>
              <Table
                rows={rows}
                keyOf={(r) => r.review_id}
                empty="No performance reviews found for this cycle and scope."
                cols={[
                  { h: 'Cycle', k: 'review_cycle_code' },
                  { h: 'Employee', f: (r) => empLabelOf(r.employee_id) },
                  { h: 'Reviewer', f: (r) => empLabelOf(r.reviewer_employee_id) },
                  { h: 'Type', f: (r) => <span className="tag">{r.reviewer_type}</span> },
                  { h: 'Rating', f: (r) => (r.rating != null ? `${r.rating}/5` : '—'), num: true },
                  { h: 'Status', f: (r) => <Pill>{r.review_status}</Pill> },
                  { h: 'Comments', f: (r) => r.comments ?? <span className="muted">—</span> },
                  {
                    h: 'Actions',
                    f: (r) => (
                      <button type="button" className="btn sm" onClick={() => setActiveReview(r)}>
                        Submit / Edit
                      </button>
                    ),
                  },
                ]}
              />
            </>
          )}
        </Async>
      </Card>

      {goalOpen && (
        <GoalBuilderModal
          employees={employees}
          kpis={kpis}
          canReview={canReview}
          meEmployeeId={meEmployeeId}
          initialEmployeeId={employeeFilter || meEmployeeId || employees[0]?.employee_id || ''}
          initialCycle={cycleFilter.trim() || defaultCycleCode()}
          onClose={() => setGoalOpen(false)}
        />
      )}

      {initOpen && (
        <InitiateCycleModal
          employees={employees}
          initialEmployeeId={employeeFilter || employees[0]?.employee_id || meEmployeeId || ''}
          initialCycle={cycleFilter.trim() || defaultCycleCode()}
          onClose={() => setInitOpen(false)}
        />
      )}

      {activeReview && (
        <SubmitReviewModal
          review={activeReview}
          employeeLabel={empLabelOf(activeReview.employee_id)}
          canCalibrate={canCalibrate}
          onClose={() => setActiveReview(null)}
        />
      )}
    </>
  );
}
