import { useState, type FormEvent } from 'react';
import { Card, Modal, PageHead, Pill, Table, Tabs, useToast } from '../components/ui';
import { ExitDetailModal } from '../features/offboarding/ExitDetailModal';
import { LifecycleMoversPanel } from '../features/offboarding/LifecycleMoversPanel';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import { ApiError } from '../services/api';
import type { EmployeeOptionOut } from '../services/api/employees';
import {
  getSeparation,
  initiateSeparation,
  type SeparationOut,
  type SeparationType,
} from '../services/api/lifecycle';
import type { BranchOut, DepartmentOut, DesignationOut } from '../services/api/org';
import { fdate } from '../services/format';

type OffboardingTab = 'separations' | 'movers';

export function Offboarding() {
  const { t } = useI18n();
  const toast = useToast();
  const [tab, setTab] = useState<OffboardingTab>('separations');

  const employeesQ = useGet<EmployeeOptionOut[]>('/employees?view=options');
  const branchesQ = useGet<BranchOut[]>('/org/branches');
  const departmentsQ = useGet<DepartmentOut[]>('/org/departments');
  const designationsQ = useGet<DesignationOut[]>('/org/designations');
  const separationsQ = useGet<SeparationOut[]>('/lifecycle/separations');

  const [separations, setSeparations] = useState<SeparationOut[]>([]);
  const [activeSeparationId, setActiveSeparationId] = useState<string | null>(null);
  const [lookupId, setLookupId] = useState('');
  const [initModalOpen, setInitModalOpen] = useState(false);

  const [employeeId, setEmployeeId] = useState('');
  const [separationType, setSeparationType] = useState<SeparationType>('RESIGNATION');
  const [noticeDate, setNoticeDate] = useState('2026-12-01');
  const [lastWorkingDay, setLastWorkingDay] = useState('2026-12-31');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const employees = employeesQ.data ?? [];
  const allSeparations = [
    ...separations,
    ...(separationsQ.data ?? []).filter(
      (remote) => !separations.some((local) => local.separation_id === remote.separation_id),
    ),
  ];
  const empLabelOf = (id: string) => {
    const emp = employees.find((e) => e.employee_id === id);
    return emp ? `${emp.display_name} (${emp.employee_number})` : id;
  };

  const upsertSeparation = (sep: SeparationOut) => {
    setSeparations((prev) => {
      const idx = prev.findIndex((item) => item.separation_id === sep.separation_id);
      if (idx === -1) return [sep, ...prev];
      const next = [...prev];
      next[idx] = sep;
      return next;
    });
  };

  const handleInitiate = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!employeeId || reason.trim().length < 3) {
      setError('Employee and separation reason (min 3 chars) are required.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await initiateSeparation({
        employee_id: employeeId,
        separation_type: separationType,
        notice_date: noticeDate,
        last_working_day: lastWorkingDay,
        reason: reason.trim(),
      });
      upsertSeparation(created);
      toast('Separation initiated');
      setInitModalOpen(false);
      setReason('');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not initiate separation.');
    } finally {
      setBusy(false);
    }
  };

  const handleLookup = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const id = lookupId.trim();
    if (!id) return;
    try {
      const found = await getSeparation(id);
      upsertSeparation(found);
      setActiveSeparationId(found.separation_id);
    } catch (ex: unknown) {
      toast(ex instanceof ApiError ? ex.message : 'Separation record not found.');
    }
  };

  return (
    <>
      <PageHead
        title={t('off.title', 'Offboarding & Lifecycles')}
        desc={t('off.desc', 'HR-SCR-08 · Separations, <= 1h LEAVER revocation, F&F status, and effective-dated mover events.')}
        actions={
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              setError('');
              setInitModalOpen(true);
            }}
          >
            Initiate separation
          </button>
        }
      />

      <Tabs<OffboardingTab>
        tabs={[
          ['separations', 'Separations & Exits'],
          ['movers', 'Lifecycle Movers'],
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'separations' && (
        <div className="stack">
          <Card title="Open Separation Record by ID">
            <form className="filters" onSubmit={(e) => void handleLookup(e)}>
              <input
                type="search"
                aria-label="Separation UUID"
                placeholder="Paste separation UUID…"
                value={lookupId}
                onChange={(e) => setLookupId(e.target.value)}
              />
              <button type="submit" className="btn sm">
                Load separation
              </button>
            </form>
          </Card>

          <Card title="Tracked Separations">
            <Table<SeparationOut>
              rows={allSeparations}
              keyOf={(sep) => sep.separation_id}
              empty="Initiate a separation or load an existing Separation UUID above to inspect clearance & exit execution."
              cols={[
                { h: 'Employee', f: (sep) => <b>{empLabelOf(sep.employee_id)}</b> },
                { h: 'Type', f: (sep) => sep.separation_type },
                { h: 'Last Working Day', f: (sep) => fdate(sep.last_working_day) },
                {
                  h: 'Status',
                  f: (sep) => (
                    <Pill
                      kind={
                        sep.separation_status === 'EXITED' ||
                        sep.separation_status === 'CLEARED' ||
                        sep.separation_status === 'CLOSED'
                          ? 'good'
                          : 'warn'
                      }
                    >
                      {sep.separation_status}
                    </Pill>
                  ),
                },
                { h: 'F&F', f: (sep) => <Pill>{sep.fnf_status}</Pill> },
                {
                  h: 'Actions',
                  f: (sep) => (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => setActiveSeparationId(sep.separation_id)}
                    >
                      Inspect exit
                    </button>
                  ),
                },
              ]}
            />
          </Card>
        </div>
      )}

      {tab === 'movers' && (
        <LifecycleMoversPanel
          employees={employees}
          branches={branchesQ.data ?? []}
          departments={departmentsQ.data ?? []}
          designations={designationsQ.data ?? []}
        />
      )}

      {activeSeparationId && (
        <ExitDetailModal
          separationId={activeSeparationId}
          onClose={() => setActiveSeparationId(null)}
          onUpdated={upsertSeparation}
        />
      )}

      {initModalOpen && (
        <Modal title="Initiate Employee Separation" onClose={() => setInitModalOpen(false)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleInitiate(e)}>
            <div className="fld full">
              <label htmlFor="sep-emp">Employee <span className="req">*</span></label>
              <select id="sep-emp" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} required>
                <option value="">Select employee…</option>
                {employees.map((emp) => (
                  <option key={emp.employee_id} value={emp.employee_id}>
                    {emp.display_name} ({emp.employee_number})
                  </option>
                ))}
              </select>
            </div>
            <div className="fld full">
              <label htmlFor="sep-type">Separation type</label>
              <select
                id="sep-type"
                value={separationType}
                onChange={(e) => setSeparationType(e.target.value as SeparationType)}
              >
                <option value="RESIGNATION">RESIGNATION</option>
                <option value="TERMINATION">TERMINATION</option>
                <option value="RETIREMENT">RETIREMENT</option>
                <option value="END_OF_CONTRACT">END_OF_CONTRACT</option>
                <option value="DEATH">DEATH</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="sep-notice">Notice date</label>
              <input id="sep-notice" type="date" value={noticeDate} onChange={(e) => setNoticeDate(e.target.value)} required />
            </div>
            <div className="fld">
              <label htmlFor="sep-lwd">Last working day</label>
              <input id="sep-lwd" type="date" value={lastWorkingDay} onChange={(e) => setLastWorkingDay(e.target.value)} required />
            </div>
            <div className="fld full">
              <label htmlFor="sep-reason">Reason <span className="req">*</span></label>
              <textarea id="sep-reason" value={reason} onChange={(e) => setReason(e.target.value)} required />
            </div>
            {error && <div className="form-err full" role="alert">{error}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setInitModalOpen(false)} disabled={busy}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>
                {busy ? 'Submitting…' : 'Submit separation'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
