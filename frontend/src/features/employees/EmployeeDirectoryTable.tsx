import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Async, Card, Pill, Table } from '../../components/ui';
import { useGet } from '../../hooks/data';
import type { EmployeeOut, EmployeeStatus } from '../../services/api/employees';
import type { BranchOut, DesignationOut } from '../../services/api/org';
import { toQueryString } from '../../services/api/queryString';
import { fdate } from '../../services/format';

const PAGE_SIZE = 50;

export interface EmployeeDirectoryTableProps {
  readonly branches: readonly BranchOut[];
  readonly designations: readonly DesignationOut[];
}

export function EmployeeDirectoryTable({ branches, designations }: EmployeeDirectoryTableProps) {
  const [search, setSearch] = useState('');
  const [branchId, setBranchId] = useState('');
  const [status, setStatus] = useState<'' | EmployeeStatus>('');
  const [offset, setOffset] = useState(0);

  const queryPath = `/employees${toQueryString({
    search: search.trim() || undefined,
    branch_id: branchId || undefined,
    status: status || undefined,
    view: 'full',
    limit: PAGE_SIZE,
    offset,
  })}`;
  const employeesQuery = useGet<EmployeeOut[]>(queryPath);

  const branchById = new Map(branches.map((b) => [b.branch_id, b.branch_name]));
  const desigById = new Map(designations.map((d) => [d.designation_id, d.title]));

  return (
    <Card title="Directory">
      <div className="filters">
        <input
          type="search"
          aria-label="Search employees"
          placeholder="Search name or employee number…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setOffset(0);
          }}
        />
        <select
          aria-label="Filter branch"
          value={branchId}
          onChange={(e) => {
            setBranchId(e.target.value);
            setOffset(0);
          }}
        >
          <option value="">All branches</option>
          {branches.map((branch) => (
            <option key={branch.branch_id} value={branch.branch_id}>
              {branch.branch_name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter employee status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as '' | EmployeeStatus);
            setOffset(0);
          }}
        >
          <option value="">All statuses</option>
          <option value="ACTIVE">ACTIVE</option>
          <option value="PRE_JOINING">PRE_JOINING</option>
          <option value="ON_NOTICE">ON_NOTICE</option>
          <option value="SEPARATED">SEPARATED</option>
        </select>
      </div>

      <Async q={employeesQuery}>
        {(rows) => (
          <>
            <Table<EmployeeOut>
              rows={rows}
              keyOf={(r) => r.employee_id}
              empty="No employees match the current filters."
              cols={[
                {
                  h: 'Emp #',
                  f: (r) => (
                    <Link className="mono" to={`/employees/profiles/${r.employee_id}`}>
                      {r.employee_number}
                    </Link>
                  ),
                },
                {
                  h: 'Full Name',
                  f: (r) => (
                    <Link to={`/employees/profiles/${r.employee_id}`}>
                      {`${r.first_name} ${r.last_name ?? ''}`.trim()}
                    </Link>
                  ),
                },
                {
                  h: 'Branch',
                  f: (r) => (r.branch_id ? (branchById.get(r.branch_id) ?? r.branch_id) : '—'),
                },
                {
                  h: 'Designation',
                  f: (r) => (r.designation_id ? (desigById.get(r.designation_id) ?? r.designation_id) : '—'),
                },
                { h: 'Type', k: 'employment_type' },
                { h: 'Joined', f: (r) => fdate(r.joining_date) },
                {
                  h: 'Status',
                  f: (r) => (
                    <Pill kind={r.employee_status === 'ACTIVE' ? 'good' : r.employee_status === 'SEPARATED' ? 'bad' : 'warn'}>
                      {r.employee_status}
                    </Pill>
                  ),
                },
              ]}
            />
            <div className="pager">
              <button
                type="button"
                className="btn sm"
                disabled={offset === 0}
                onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
              >
                Previous
              </button>
              <span className="sm">Page {Math.floor(offset / PAGE_SIZE) + 1}</span>
              <button
                type="button"
                className="btn sm"
                disabled={rows.length < PAGE_SIZE}
                onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
              >
                Next
              </button>
            </div>
          </>
        )}
      </Async>
    </Card>
  );
}
