import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Card, PageHead, Pill, Table, Tabs, useToast } from '../components/ui';
import { SalaryBreakdown } from '../features/compensation/SalaryBreakdown';
import { useMe } from '../hooks/auth';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import { ApiError } from '../services/api';
import type { EmployeeOptionOut } from '../services/api/employees';
import {
  assignEmployeeSalary,
  createSalaryComponent,
  createSalaryStructure,
  type CalculationType,
  type ComponentType,
  type EmployeeSalaryOut,
  type SalaryComponentOut,
  type SalaryStructureOut,
} from '../services/api/payroll';
import { fdate, todayIST } from '../services/format';

type CompTab = 'calculator' | 'structures';
const STATES = ['Tamil Nadu', 'Karnataka', 'Maharashtra', 'Telangana', 'Delhi', 'Kerala'];

export function Compensation() {
  const me = useMe();
  const { t } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const canConfigure = me.user.role === 'hr' || me.user.permissions.includes('payroll.configure');
  const canReadPayroll = me.user.permissions.includes('payroll.configure') || me.user.permissions.includes('payroll.view');

  const [tab, setTab] = useState<CompTab>('calculator');
  const [ctcInput, setCtcInput] = useState('1200000');
  const [stateName, setStateName] = useState('Tamil Nadu');

  const employeesQ = useGet<EmployeeOptionOut[]>(canConfigure ? '/employees?view=options' : null);
  const fetchPayrollMaster = tab === 'structures' && canReadPayroll;
  const componentsQ = useGet<SalaryComponentOut[]>(fetchPayrollMaster ? '/payroll/components' : null);
  const structuresQ = useGet<SalaryStructureOut[]>(fetchPayrollMaster ? '/payroll/structures' : null);
  const salariesQ = useGet<EmployeeSalaryOut[]>(fetchPayrollMaster ? '/payroll/salaries' : null, {
    headers: { 'X-Access-Purpose': 'Compensation structure & CTC review' },
  });

  const [compCode, setCompCode] = useState('');
  const [compType, setCompType] = useState<ComponentType>('EARNING');
  const [calcType, setCalcType] = useState<CalculationType>('FIXED');
  const [createdComponentId, setCreatedComponentId] = useState('');

  const [structName, setStructName] = useState('');
  const [structCompId, setStructCompId] = useState('');
  const [createdStructId, setCreatedStructId] = useState('');

  const [salEmpId, setSalEmpId] = useState('');
  const [salStructId, setSalStructId] = useState('');
  const [salCtc, setSalCtc] = useState('1200000');
  const [approverId, setApproverId] = useState('');
  const [assignedId, setAssignedId] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleCreateComponent = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!compCode.trim()) return;
    setBusy(true);
    setError('');
    try {
      const comp = await createSalaryComponent({
        component_code: compCode.trim().toUpperCase(),
        component_type: compType,
        calculation_type: calcType,
        payslip_order: 1,
      });
      setCreatedComponentId(comp.component_id);
      setStructCompId(comp.component_id);
      void queryClient.invalidateQueries({ queryKey: ['api', '/payroll/components'] });
      toast('Salary component created');
      setCompCode('');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not create salary component.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateStructure = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!structName.trim() || !structCompId.trim()) return;
    setBusy(true);
    setError('');
    try {
      const st = await createSalaryStructure({
        structure_name: structName.trim(),
        valid_from: todayIST(),
        components: [{ component_id: structCompId.trim() }],
      });
      setCreatedStructId(st.salary_structure_id);
      setSalStructId(st.salary_structure_id);
      void queryClient.invalidateQueries({ queryKey: ['api', '/payroll/structures'] });
      toast('Salary structure created');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not create salary structure.');
    } finally {
      setBusy(false);
    }
  };

  const handleAssignSalary = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!salEmpId || !salStructId.trim() || !approverId.trim()) {
      setError('Employee, structure UUID, and approver UUID (SoD) are required.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const sal = await assignEmployeeSalary({
        employee_id: salEmpId,
        salary_structure_id: salStructId.trim(),
        annual_ctc: Number(salCtc) || 0,
        currency_code: 'INR',
        valid_from: todayIST(),
        approved_by_user_id: approverId.trim(),
      });
      setAssignedId(sal.employee_salary_id);
      void queryClient.invalidateQueries({ queryKey: ['api', '/payroll/salaries'] });
      toast('Employee salary assigned');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not assign salary.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead
        title={t('comp.title', 'Compensation & benefits')}
        desc={t('comp.desc', 'HR-FSD-023 · Salary components, effective-dated structures, CTC assignments, and Indian statutory preview.')}
      />

      <Tabs<CompTab>
        tabs={[
          ['calculator', 'CTC Breakdown Preview'],
          ...(canConfigure ? ([['structures', 'Components & Structures']] as [CompTab, string][]) : []),
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'calculator' && (
        <Card title="Monthly Statutory Preview (Client Estimate)">
          <div className="grid-form" style={{ marginBottom: 14 }}>
            <div className="fld">
              <label htmlFor="comp-ctc">Annual CTC (INR)</label>
              <input id="comp-ctc" type="number" min={0} value={ctcInput} onChange={(e) => setCtcInput(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="comp-state">Work state</label>
              <select id="comp-state" value={stateName} onChange={(e) => setStateName(e.target.value)}>
                {STATES.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
          </div>
          <SalaryBreakdown estimate={{ annualCtc: Number(ctcInput) || 0, state: stateName }} />
        </Card>
      )}

      {tab === 'structures' && canConfigure && (
        <div className="stack">
          {error && <div className="alert bad" role="alert">{error}</div>}

          <Card title="1. Create Salary Component">
            <form className="filters" onSubmit={(e) => void handleCreateComponent(e)}>
              <input
                aria-label="Component code"
                placeholder="Component code (e.g. BASIC)"
                value={compCode}
                onChange={(e) => setCompCode(e.target.value)}
                required
              />
              <select aria-label="Component type" value={compType} onChange={(e) => setCompType(e.target.value as ComponentType)}>
                <option value="EARNING">EARNING</option>
                <option value="DEDUCTION">DEDUCTION</option>
                <option value="EMPLOYER_CONTRIBUTION">EMPLOYER_CONTRIBUTION</option>
                <option value="REIMBURSEMENT">REIMBURSEMENT</option>
              </select>
              <select aria-label="Calculation type" value={calcType} onChange={(e) => setCalcType(e.target.value as CalculationType)}>
                <option value="FIXED">FIXED</option>
                <option value="PERCENT_OF">PERCENT_OF</option>
                <option value="FORMULA">FORMULA</option>
                <option value="STATUTORY">STATUTORY</option>
              </select>
              <button type="submit" className="btn sm primary" disabled={busy}>Create component</button>
            </form>
            {createdComponentId && (
              <div className="sm muted" style={{ marginTop: 8 }}>
                Created component: <span className="mono">{createdComponentId}</span>
              </div>
            )}
            {(componentsQ.data ?? []).length > 0 && (
              <div style={{ marginTop: 12 }}>
                <Table<SalaryComponentOut>
                  rows={componentsQ.data ?? []}
                  keyOf={(c) => c.component_id}
                  cols={[
                    { h: 'Code', f: (c) => <b>{c.component_code}</b> },
                    { h: 'Type', f: (c) => <Pill>{c.component_type}</Pill> },
                    { h: 'Calc', f: (c) => c.calculation_type },
                    { h: 'Order', f: (c) => c.payslip_order, num: true },
                  ]}
                />
              </div>
            )}
          </Card>

          <Card title="2. Create Effective-Dated Salary Structure">
            <form className="filters" onSubmit={(e) => void handleCreateStructure(e)}>
              <input aria-label="Structure name" placeholder="Structure name" value={structName} onChange={(e) => setStructName(e.target.value)} required />
              <input aria-label="Component UUID" placeholder="Component UUID" value={structCompId} onChange={(e) => setStructCompId(e.target.value)} required />
              <button type="submit" className="btn sm" disabled={busy}>Create structure</button>
            </form>
            {createdStructId && (
              <div className="sm muted" style={{ marginTop: 8 }}>
                Created structure: <span className="mono">{createdStructId}</span>
              </div>
            )}
            {(structuresQ.data ?? []).length > 0 && (
              <div style={{ marginTop: 12 }}>
                <Table<SalaryStructureOut>
                  rows={structuresQ.data ?? []}
                  keyOf={(st) => st.salary_structure_id}
                  cols={[
                    { h: 'Structure', f: (st) => <b>{st.structure_name}</b> },
                    { h: 'Valid From', f: (st) => fdate(st.valid_from) },
                    { h: 'Valid Until', f: (st) => (st.valid_until ? fdate(st.valid_until) : 'Active') },
                  ]}
                />
              </div>
            )}
          </Card>

          <Card title="3. Assign Employee CTC (Dual-Control SoD)">
            <form className="filters" onSubmit={(e) => void handleAssignSalary(e)}>
              <select aria-label="Salary employee" value={salEmpId} onChange={(e) => setSalEmpId(e.target.value)}>
                <option value="">Select employee…</option>
                {(employeesQ.data ?? []).map((emp) => (
                  <option key={emp.employee_id} value={emp.employee_id}>
                    {emp.display_name} ({emp.employee_number})
                  </option>
                ))}
              </select>
              <input aria-label="Salary structure UUID" placeholder="Structure UUID" value={salStructId} onChange={(e) => setSalStructId(e.target.value)} />
              <input aria-label="Assigned Annual CTC" type="number" min={0} value={salCtc} onChange={(e) => setSalCtc(e.target.value)} />
              <input aria-label="Approver User UUID" placeholder="Approver User UUID (SoD)" value={approverId} onChange={(e) => setApproverId(e.target.value)} />
              <button type="submit" className="btn sm primary" disabled={busy}>Assign salary</button>
            </form>
            {assignedId && (
              <div className="sm muted" style={{ marginTop: 8 }}>
                Assigned salary ID: <span className="mono">{assignedId}</span>
              </div>
            )}
            {(salariesQ.data ?? []).length > 0 && (
              <div style={{ marginTop: 12 }}>
                <Table<EmployeeSalaryOut>
                  rows={salariesQ.data ?? []}
                  keyOf={(sal) => sal.employee_salary_id}
                  cols={[
                    {
                      h: 'Employee',
                      f: (sal) => {
                        const match = (employeesQ.data ?? []).find((emp) => emp.employee_id === sal.employee_id);
                        return <b>{match ? `${match.display_name} (${match.employee_number})` : sal.employee_id}</b>;
                      },
                    },
                    { h: 'Annual CTC', f: (sal) => `${sal.currency_code} ${sal.annual_ctc}`, num: true },
                    { h: 'Valid From', f: (sal) => fdate(sal.valid_from) },
                    { h: 'Approved By', f: (sal) => <span className="mono sm">{sal.approved_by_user_id}</span> },
                  ]}
                />
              </div>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
