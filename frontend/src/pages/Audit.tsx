import { useState } from 'react';
import { useGet } from '../hooks/data';
import { Async, Card, PageHead, Table } from '../components/ui';
import { fdt, inr } from '../services/format';

function formatKey(key: string) {
  const cleaned = key.replace(/Paise$/, '');
  const spaced = cleaned.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
}

function AuditDetail({ detail }: { detail?: Record<string, any> | null }) {
  if (!detail) return null;
  const entries = Object.entries(detail).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (!entries.length) return null;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 8px', alignItems: 'center' }}>
      {entries.map(([k, v]) => {
        const label = formatKey(k);
        let val: string;
        if (k.endsWith('Paise') && typeof v === 'number') val = inr(v);
        else if (typeof v === 'boolean') val = v ? 'Yes' : 'No';
        else if (typeof v === 'object') val = JSON.stringify(v);
        else val = String(v);
        return (
          <span
            key={k}
            className="sm"
            style={{
              display: 'inline-flex',
              gap: 4,
              padding: '2px 7px',
              borderRadius: 6,
              background: 'var(--bg-2)',
              border: '1px solid var(--line)',
              whiteSpace: val.length > 28 ? 'normal' : 'nowrap',
              wordBreak: val.length > 28 ? 'break-word' : 'normal',
            }}
          >
            <span className="muted">{label}:</span>
            <span>{val}</span>
          </span>
        );
      })}
    </div>
  );
}

export function Audit() {
  const [f, setF] = useState({ q: '', entity: '', from: '', to: '', hideAuth: '1' });
  const [page, setPage] = useState(1);
  const params = new URLSearchParams(Object.entries({ ...f, page: String(page) }).filter(([, v]) => v));
  const q = useGet<any>(`/admin/audit?${params}`);
  const set = (k: string, v: string) => { setF({ ...f, [k]: v }); setPage(1); };
  return (
    <>
      <PageHead title="Audit trail" />
      <Card title="Events">
        <div className="filters">
          <label className="sr-only" htmlFor="au-q">Search</label><input id="au-q" type="search" placeholder="Action or person" value={f.q} onChange={(e) => set('q', e.target.value)} />
          <label className="sr-only" htmlFor="au-e">Record type</label>
          <select id="au-e" value={f.entity} onChange={(e) => set('entity', e.target.value)}><option value="">All records</option>{['User', 'Employee', 'Attendance', 'AttendanceCorrection', 'Leave', 'Expense', 'PayrollRun', 'PayrollAdjustment', 'StatutoryRuleSet', 'ComplianceFiling', 'SalaryRevision', 'BenefitPlan', 'Requisition', 'Candidate', 'Offer', 'Onboarding', 'Appraisal', 'Course', 'Case', 'Asset', 'Exit', 'Settings', 'StoredFile'].map((x) => <option key={x}>{x}</option>)}</select>
          <label className="sr-only" htmlFor="au-f">From</label><input id="au-f" type="date" value={f.from} onChange={(e) => set('from', e.target.value)} />
          <label className="sr-only" htmlFor="au-t">To</label><input id="au-t" type="date" value={f.to} onChange={(e) => set('to', e.target.value)} />
          <label className="inline sm" style={{ gap: 6, cursor: 'pointer' }}>
            <input type="checkbox" checked={f.hideAuth === '1'} onChange={(e) => set('hideAuth', e.target.checked ? '1' : '0')} />
            <span>Hide sign-in / sign-out</span>
          </label>
        </div>
        <Async q={q}>
          {(d) => (
            <>
              <Table
                rows={d.items}
                empty="No matching events."
                cols={[
                  { h: 'When', f: (r: any) => <span className="nowrap">{fdt(r.at)}</span> },
                  { h: 'Who', f: (r: any) => <span className="nowrap">{r.actorLabel || 'System'}</span> },
                  { h: 'Action', f: (r: any) => <span className="nowrap">{r.action}</span> },
                  { h: 'Record', f: (r: any) => <span className="sm nowrap">{r.entity}</span> },
                  { h: 'Detail', f: (r: any) => <AuditDetail detail={r.detail} /> },
                ]}
              />
              <div className="pager">
                <button className="btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                <span className="sm">Page {d.page} of {Math.max(1, Math.ceil(d.total / d.limit))} · {d.total} events</span>
                <button className="btn sm" disabled={page * d.limit >= d.total} onClick={() => setPage(page + 1)}>Next</button>
              </div>
              <p className="sm muted">{d.retention}</p>
            </>
          )}
        </Async>
      </Card>
    </>
  );
}
