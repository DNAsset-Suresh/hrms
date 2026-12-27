import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Modal, useToast } from '../../components/ui';
import { ApiError, uploadFile } from '../../services/api';
import {
  createKpi,
  publishSop,
  recordKpiResult,
  type KpiOut,
  type KpiResultOut,
  type KpiSource,
  type KpiUnit,
} from '../../services/api/insights';
import type { BranchOut, DepartmentOut } from '../../services/api/org';
import { todayIST } from '../../services/format';

export function CreateKpiModal({
  branches,
  departments,
  onClose,
}: {
  readonly branches: readonly BranchOut[];
  readonly departments: readonly DepartmentOut[];
  readonly onClose: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const today = todayIST();

  const [kpiCode, setKpiCode] = useState('');
  const [kpiName, setKpiName] = useState('');
  const [kpiUnit, setKpiUnit] = useState<KpiUnit>('PERCENT');
  const [targetValue, setTargetValue] = useState('');
  const [branchId, setBranchId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [validFrom, setValidFrom] = useState(today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!kpiCode.trim() || !kpiName.trim() || !targetValue.trim()) {
      setError('KPI code, name, and target value are required.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await createKpi({
        kpi_code: kpiCode.trim(),
        kpi_name: kpiName.trim(),
        unit: kpiUnit,
        owner_branch_id: branchId || null,
        owner_department_id: departmentId || null,
        target_value: Number(targetValue),
        valid_from: validFrom,
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('KPI created');
      onClose();
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Failed to create KPI.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Create KPI Definition" onClose={onClose}>
      <form className="grid-form" noValidate onSubmit={(e) => void handleSubmit(e)}>
        <div className="fld">
          <label htmlFor="kpi-code">KPI code</label>
          <input id="kpi-code" value={kpiCode} onChange={(e) => setKpiCode(e.target.value)} required />
        </div>
        <div className="fld">
          <label htmlFor="kpi-unit">Unit</label>
          <select id="kpi-unit" value={kpiUnit} onChange={(e) => setKpiUnit(e.target.value as KpiUnit)}>
            {(['PERCENT', 'COUNT', 'AMOUNT', 'DAYS'] as const).map((u) => (
              <option key={u} value={u}>{u}</option>
            ))}
          </select>
        </div>
        <div className="fld full">
          <label htmlFor="kpi-name">KPI name</label>
          <input id="kpi-name" value={kpiName} onChange={(e) => setKpiName(e.target.value)} required />
        </div>
        <div className="fld">
          <label htmlFor="kpi-target">Target value</label>
          <input
            id="kpi-target"
            type="number"
            step="0.01"
            value={targetValue}
            onChange={(e) => setTargetValue(e.target.value)}
            required
          />
        </div>
        <div className="fld">
          <label htmlFor="kpi-from">Valid from</label>
          <input id="kpi-from" type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} required />
        </div>
        <div className="fld">
          <label htmlFor="kpi-branch">Branch scope (optional)</label>
          <select id="kpi-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">Company-wide</option>
            {branches.map((b) => (
              <option key={b.branch_id} value={b.branch_id}>{b.branch_name}</option>
            ))}
          </select>
        </div>
        <div className="fld">
          <label htmlFor="kpi-dept">Department scope (optional)</label>
          <select id="kpi-dept" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">All departments</option>
            {departments.map((d) => (
              <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
            ))}
          </select>
        </div>
        {error && <div className="form-err full" role="alert">{error}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Creating…' : 'Create KPI'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function RecordKpiResultModal({
  kpi,
  onRecorded,
  onClose,
}: {
  readonly kpi: KpiOut;
  readonly onRecorded: (saved: KpiResultOut) => void;
  readonly onClose: () => void;
}) {
  const toast = useToast();
  const today = todayIST();

  const [periodStart, setPeriodStart] = useState(today);
  const [periodEnd, setPeriodEnd] = useState(today);
  const [actualValue, setActualValue] = useState('');
  const [source, setSource] = useState<KpiSource>('MANUAL');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!actualValue.trim()) {
      setError('Actual value is required.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const saved = await recordKpiResult({
        kpi_id: kpi.kpi_id,
        period_start: periodStart,
        period_end: periodEnd,
        actual_value: Number(actualValue),
        source,
      });
      onRecorded(saved);
      toast('KPI result recorded');
      onClose();
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Failed to record KPI result.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Record Result · ${kpi.kpi_name}`} onClose={onClose}>
      <form className="grid-form" noValidate onSubmit={(e) => void handleSubmit(e)}>
        <div className="fld">
          <label htmlFor="res-start">Period start</label>
          <input id="res-start" type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} required />
        </div>
        <div className="fld">
          <label htmlFor="res-end">Period end</label>
          <input id="res-end" type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} required />
        </div>
        <div className="fld">
          <label htmlFor="res-actual">Actual value</label>
          <input
            id="res-actual"
            type="number"
            step="0.01"
            value={actualValue}
            onChange={(e) => setActualValue(e.target.value)}
            required
          />
        </div>
        <div className="fld">
          <label htmlFor="res-src">Source</label>
          <select id="res-src" value={source} onChange={(e) => setSource(e.target.value as KpiSource)}>
            {(['MANUAL', 'SALES_PLATFORM', 'CRMS'] as const).map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </div>
        {error && <div className="form-err full" role="alert">{error}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save Result'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function PublishSopModal({
  branches,
  onClose,
}: {
  readonly branches: readonly BranchOut[];
  readonly onClose: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const [title, setTitle] = useState('');
  const [docId, setDocId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [branchId, setBranchId] = useState('');
  const [ackBy, setAckBy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('SOP title is required.');
      return;
    }
    if (!file && !docId.trim()) {
      setError('Upload an SOP document or supply a registered Document UUID.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const documentId = file ? await uploadFile(file, 'document') : docId.trim();
      await publishSop({
        document_id: documentId,
        title: title.trim(),
        audience: branchId ? { branch_ids: [branchId] } : {},
        acknowledge_by: ackBy || null,
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('SOP publication issued');
      onClose();
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Failed to publish SOP.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Publish SOP Campaign" onClose={onClose}>
      <form className="grid-form" noValidate onSubmit={(e) => void handleSubmit(e)}>
        <div className="fld full">
          <label htmlFor="sop-title">SOP title</label>
          <input id="sop-title" value={title} onChange={(e) => setTitle(e.target.value)} required />
        </div>
        <div className="fld">
          <label htmlFor="sop-file">Upload document (PDF)</label>
          <input id="sop-file" type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </div>
        <div className="fld">
          <label htmlFor="sop-doc-id">Or Document UUID</label>
          <input id="sop-doc-id" value={docId} onChange={(e) => setDocId(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="sop-branch">Target branch</label>
          <select id="sop-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">All branches</option>
            {branches.map((b) => (
              <option key={b.branch_id} value={b.branch_id}>{b.branch_name}</option>
            ))}
          </select>
        </div>
        <div className="fld">
          <label htmlFor="sop-ack-by">Acknowledge by</label>
          <input id="sop-ack-by" type="date" value={ackBy} onChange={(e) => setAckBy(e.target.value)} />
        </div>
        {error && <div className="form-err full" role="alert">{error}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Publishing…' : 'Publish'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
