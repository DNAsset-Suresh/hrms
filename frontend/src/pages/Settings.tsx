import { useState } from 'react';
import { useAction, useDialog, useGet } from '../hooks/data';
import { Async, Card, Confirm, FormModal, KV, Modal, PageHead, Table, Tabs, useToast } from '../components/ui';
import { del, download, patch, post, put } from '../services/api';
import { AccountManagement } from '../features/accounts/AccountManagement';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

function Company({ s }: { s: any }) {
  const act = useAction();
  const [dlg, open, close] = useDialog<string>();
  const save = (body: any) => act(() => put('/admin/settings', body), 'Settings saved');
  return (
    <div className="grid">
      <Card title="Company" actions={<button className="btn sm" onClick={() => open('company')}>Edit</button>}>
        <KV rows={[['Name', s.company], ['Tagline', s.tagline], ['Address', s.address || '—'], ['Weekend', s.weekendDays.map((d: number) => DAYS[d]).join(', ')], ['Notice period', `${s.noticeDays} days`], ['Minimum joining age', `${s.minJoiningAge}`]]} />
      </Card>
      <Card title="Departments and work states" actions={<button className="btn sm" onClick={() => open('lists')}>Edit</button>}>
        <KV rows={[['Departments', s.departments.join(', ')], ['Work states', s.workStates.join(', ')]]} />
      </Card>
      <Card title="Leave policy (days per calendar year)" actions={<button className="btn sm" onClick={() => open('leave')}>Edit</button>}>
        <KV rows={[['Casual leave', s.leave.CL], ['Sick leave', s.leave.SL], ['Earned leave', s.leave.EL]]} />
      </Card>
      <Card title="Salary structure" actions={<button className="btn sm" onClick={() => open('payroll')}>Edit</button>}>
        <KV rows={[['Basic', `${s.payroll.basicPct}% of monthly CTC`], ['HRA', `${s.payroll.hraPctOfBasic}% of basic`], ['Special allowance', 'Balance of gross']]} />
      </Card>
      <Card title="Expense policy" actions={<button className="btn sm" onClick={() => open('expense')}>Edit</button>}>
        <KV rows={[['Submit within', `${s.expensePolicy.maxAgeDays} days`], ...Object.entries(s.expensePolicy.limitsPaise).map(([k, v]: any) => [k, `₹${(v / 100).toLocaleString('en-IN')}`] as [string, string])]} />
      </Card>
      <Card title="Appraisal cycle" actions={<button className="btn sm" onClick={() => open('cycle')}>Edit</button>}>
        <KV rows={[['Current cycle', s.appraisalCycle], ['All cycles', s.appraisalCycles.join(', ')]]} />
      </Card>
      {dlg === 'company' && (
        <FormModal title="Company" onClose={close} initial={{ company: s.company, tagline: s.tagline, address: s.address, noticeDays: s.noticeDays, minJoiningAge: s.minJoiningAge, ...Object.fromEntries(DAYS.map((d, i) => [`wd${i}`, s.weekendDays.includes(i)])) }}
          fields={[{ n: 'company', l: 'Company name', req: true }, { n: 'tagline', l: 'Tagline' }, { n: 'address', l: 'Address', t: 'textarea' }, { n: 'noticeDays', l: 'Notice period (days)', t: 'number', min: 0, req: true }, { n: 'minJoiningAge', l: 'Minimum joining age', t: 'number', min: 14, req: true }, ...DAYS.map((d, i) => ({ n: `wd${i}`, l: i === 0 ? 'Weekend days' : '', t: 'checkbox' as const, help: d }))]}
          onSubmit={(v) => save({ company: v.company, tagline: v.tagline, address: v.address, noticeDays: Number(v.noticeDays), minJoiningAge: Number(v.minJoiningAge), weekendDays: DAYS.map((_, i) => i).filter((i) => v[`wd${i}`]) })} />
      )}
      {dlg === 'lists' && (
        <FormModal title="Departments and work states" onClose={close} initial={{ departments: s.departments.join('\n'), workStates: s.workStates.join('\n') }}
          intro={<p className="sm muted">One per line. Departments that current employees belong to cannot be removed.</p>}
          fields={[{ n: 'departments', l: 'Departments', t: 'textarea', req: true }, { n: 'workStates', l: 'Work states', t: 'textarea', req: true }]}
          onSubmit={(v) => save({ departments: lines(v.departments), workStates: lines(v.workStates) })} />
      )}
      {dlg === 'leave' && (
        <FormModal title="Leave policy" onClose={close} initial={s.leave}
          fields={[{ n: 'CL', l: 'Casual leave', t: 'number', min: 0, req: true }, { n: 'SL', l: 'Sick leave', t: 'number', min: 0, req: true }, { n: 'EL', l: 'Earned leave', t: 'number', min: 0, req: true }]}
          onSubmit={(v) => save({ leave: { CL: Number(v.CL), SL: Number(v.SL), EL: Number(v.EL) } })} />
      )}
      {dlg === 'payroll' && (
        <FormModal title="Salary structure" onClose={close} initial={s.payroll} intro={<p className="sm muted">Applies to payroll calculated after the change. Locked payroll is never recalculated.</p>}
          fields={[{ n: 'basicPct', l: 'Basic (% of monthly CTC)', t: 'number', min: 10, max: 100, req: true }, { n: 'hraPctOfBasic', l: 'HRA (% of basic)', t: 'number', min: 0, max: 100, req: true }]}
          onSubmit={(v) => save({ payroll: { basicPct: Number(v.basicPct), hraPctOfBasic: Number(v.hraPctOfBasic) } })} />
      )}
      {dlg === 'expense' && (
        <FormModal title="Expense policy" onClose={close} initial={{ maxAgeDays: s.expensePolicy.maxAgeDays, limits: Object.entries(s.expensePolicy.limitsPaise).map(([k, v]: any) => `${k}: ${v / 100}`).join('\n') }}
          intro={<p className="sm muted">One category per line as <span className="mono">Category: limit in rupees</span>.</p>}
          fields={[{ n: 'maxAgeDays', l: 'Submit within (days)', t: 'number', min: 1, max: 365, req: true }, { n: 'limits', l: 'Categories and limits', t: 'textarea', req: true }]}
          onSubmit={async (v) => {
            const limits: Record<string, number> = {};
            for (const l of lines(v.limits)) {
              const i = l.lastIndexOf(':');
              const amt = Number(l.slice(i + 1).replace(/[,₹\s]/g, ''));
              if (i < 1 || !Number.isFinite(amt) || amt < 0) throw new Error(`Could not read "${l}".`);
              limits[l.slice(0, i).trim()] = amt;
            }
            await save({ expensePolicy: { maxAgeDays: Number(v.maxAgeDays), limits } });
          }} />
      )}
      {dlg === 'cycle' && (
        <FormModal title="Appraisal cycle" onClose={close} initial={{ appraisalCycle: s.appraisalCycle }} intro={<p className="sm muted">Switching the current cycle starts fresh goals for everyone. Earlier cycles stay readable.</p>}
          fields={[{ n: 'appraisalCycle', l: 'Current cycle (e.g. FY 2027-28)', req: true }]}
          onSubmit={(v) => save({ appraisalCycle: v.appraisalCycle })} />
      )}
    </div>
  );
}

function Accounts() {
  return <AccountManagement />;
}

function Data() {
  const act = useAction();
  const toast = useToast();
  const exportFile = async (url: string, filename: string, msg: string) => {
    try {
      await act(() => download(url, filename), msg);
    } catch (e: any) {
      toast(e?.message || 'Export failed. Please try again.');
    }
  };
  const [selectedModule, setSelectedModule] = useState<'employees' | 'attendance' | 'leave' | 'payroll' | 'expenses'>('employees');
  const [extractData, setExtractData] = useState<any>(null);
  const [activeSheetIndex, setActiveSheetIndex] = useState(0);
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({});
  const [defaultAction, setDefaultAction] = useState<'create' | 'update' | 'skip'>('create');
  const [previewResult, setPreviewResult] = useState<any>(null);
  const [importReport, setImportReport] = useState<any>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  // File upload handler converting file to base64 for /admin/import/extract
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsProcessing(true);
    setExtractData(null);
    setPreviewResult(null);
    setImportReport(null);

    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const base64Data = (reader.result as string).split(',')[1] || '';
        const res: any = await act(
          () =>
            post('/admin/import/extract', {
              fileBase64: base64Data,
              filename: file.name,
              mimetype: file.type,
              module: selectedModule,
            }),
          `Extracted data from ${file.name}`
        );
        setExtractData(res);
        setActiveSheetIndex(0);
        setColumnMapping(res.suggestedMapping || {});
      } catch {
        // error handled by act() toast
      } finally {
        setIsProcessing(false);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  // Preview & analyze
  const handlePreview = async () => {
    if (!extractData) return;
    const currentSheet = extractData.sheetsOrPages[activeSheetIndex] || extractData.sheetsOrPages[0];
    if (!currentSheet || !currentSheet.rows?.length) return;

    setIsProcessing(true);
    try {
      const res: any = await act(
        () =>
          post('/admin/import/preview', {
            module: selectedModule,
            rows: currentSheet.rows,
            columnMapping,
            defaultAction,
          }),
        'Preview generated'
      );
      setPreviewResult(res);
    } finally {
      setIsProcessing(false);
    }
  };

  // Confirm and execute import
  const handleConfirmImport = async () => {
    if (!previewResult?.plan?.length) return;
    setIsProcessing(true);
    try {
      const res: any = await act(
        () =>
          post('/admin/import/confirm', {
            module: selectedModule,
            plan: previewResult.plan,
          }),
        'Import confirmed and executed'
      );
      setImportReport(res);
      setPreviewResult(null);
    } finally {
      setIsProcessing(false);
    }
  };

  const currentSheet = extractData?.sheetsOrPages?.[activeSheetIndex] || extractData?.sheetsOrPages?.[0];
  const availableHeaders = currentSheet?.headers || [];

  return (
    <div className="stack" style={{ gap: '1.5rem' }}>
      {/* EXPORT SECTION */}
      <Card title="Export HRMS data">
        <div className="settings-grid">
          {[
            { id: 'employees', label: 'Employees Master', desc: 'Active & exited staff, roles, joining dates, masked PAN/UAN.' },
            { id: 'attendance', label: 'Attendance Records', desc: 'Check in/out times, work modes, and daily statuses.' },
            { id: 'leave', label: 'Leave Requests', desc: 'Approved, pending & rejected leaves with day counts.' },
            { id: 'payroll', label: 'Payroll Adjustments', desc: 'Monthly bonuses, deductions, and salary adjustments.' },
            { id: 'expenses', label: 'Expense Claims', desc: 'Approved expenses with categories and INR amounts.' },
          ].map((m) => (
            <div key={m.id} className="settings-box">
              <b>{m.label}</b>
              <p className="sm muted">{m.desc}</p>
              <div className="inline" style={{ gap: '6px' }}>
                <button
                  className="btn sm"
                  onClick={() => exportFile(`/admin/export/${m.id}?format=xlsx`, `${m.id}-export.xlsx`, `Exporting ${m.label} (.xlsx)`)}
                >
                  Excel (.xlsx)
                </button>
                <button
                  className="btn sm"
                  onClick={() => exportFile(`/admin/export/${m.id}?format=pdf`, `${m.id}-report.pdf`, `Exporting ${m.label} (.pdf)`)}
                >
                  PDF Report
                </button>
                <button
                  className="btn sm ghost"
                  onClick={() => exportFile(`/admin/export/${m.id}?format=csv`, `${m.id}-export.csv`, `Exporting ${m.label} (.csv)`)}
                >
                  CSV
                </button>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* IMPORT WORKFLOW SECTION */}
      <Card title="Import data (.xlsx, .pdf, .csv)">
        <p className="sm muted">
          Complete import workflow: <b>Upload → Extract → Map fields → Validate & Preview → Confirm → Save</b>.
          Supports multi-sheet Excel workbooks and multi-page PDFs. Leading zeros in codes and bank accounts are preserved.
          Formula injection characters are safely escaped.
        </p>

        {/* Step 1: Destination Module Selection */}
        <div style={{ margin: '1rem 0' }}>
          <label style={{ fontWeight: 'bold', display: 'block', marginBottom: '6px' }}>1. Destination module</label>
          <div className="inline" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
            {(['employees', 'attendance', 'leave', 'payroll', 'expenses'] as const).map((mod) => (
              <button
                key={mod}
                className={`btn sm ${selectedModule === mod ? 'primary' : 'ghost'}`}
                onClick={() => {
                  setSelectedModule(mod);
                  setExtractData(null);
                  setPreviewResult(null);
                  setImportReport(null);
                }}
              >
                {mod.charAt(0).toUpperCase() + mod.slice(1)}
              </button>
            ))}
          </div>
        </div>

        {/* Step 2: Upload File */}
        <div style={{ margin: '1rem 0' }}>
          <label style={{ fontWeight: 'bold', display: 'block', marginBottom: '6px' }}>
            2. Choose file (.xlsx, .pdf, .csv)
          </label>
          <div className="inline" style={{ gap: '1rem' }}>
            <label className="btn sm primary" htmlFor="file-upload-input" style={{ cursor: 'pointer' }}>
              {isProcessing ? 'Processing…' : 'Select .xlsx / .pdf / .csv file'}
            </label>
            <input
              id="file-upload-input"
              type="file"
              accept=".xlsx,.pdf,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/pdf"
              className="sr-only"
              onChange={handleFileUpload}
              disabled={isProcessing}
            />
            {extractData && (
              <span className="sm">
                Loaded <b>{extractData.filename}</b> ({extractData.totalRows} records across {extractData.sheetsOrPages.length} sheets/pages)
              </span>
            )}
          </div>
        </div>

        {/* OCR Warning Alert if unreadable pages detected */}
        {extractData?.unreadablePages?.length > 0 && (
          <div className="alert bad" style={{ margin: '1rem 0' }}>
            <b>⚠️ Scanned image / unreadable content detected</b>
            <span>
              Pages {extractData.unreadablePages.join(', ')} require OCR and could not be extracted automatically.
              Readable pages were extracted.
            </span>
          </div>
        )}

        {/* Step 3: Sheet/Page Selection & Column Mapping */}
        {extractData && (
          <div className="settings-panel">
            <h4 style={{ margin: '0 0 12px 0' }}>3. Field mapping ({extractData.moduleSpec?.name})</h4>

            {extractData.sheetsOrPages.length > 1 && (
              <div className="inline" style={{ marginBottom: '1rem' }}>
                <span className="sm muted">Selected worksheet / page:</span>
                {extractData.sheetsOrPages.map((s: any, idx: number) => (
                  <button
                    key={idx}
                    className={`btn sm ${activeSheetIndex === idx ? 'primary' : 'ghost'}`}
                    onClick={() => setActiveSheetIndex(idx)}
                  >
                    {s.name} ({s.rows.length} rows)
                  </button>
                ))}
              </div>
            )}

            <p className="sm muted">
              Map destination HRMS fields to the columns extracted from your file. Required fields are marked with (*).
            </p>

            <div className="settings-grid">
              {extractData.moduleSpec?.fields?.map((f: any) => (
                <div key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <label className="sm" style={{ fontWeight: f.req ? 'bold' : 'normal' }}>
                    {f.label} {f.req && <span style={{ color: 'var(--red, #ef4444)' }}>*</span>}
                  </label>
                  <select
                    value={columnMapping[f.key] || ''}
                    onChange={(e) => setColumnMapping({ ...columnMapping, [f.key]: e.target.value })}
                  >
                    <option value="">(Skip / Not mapped)</option>
                    {availableHeaders.map((h: string) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            <div className="inline" style={{ gap: '1rem', marginTop: '1rem', alignItems: 'center' }}>
              <label className="sm"><b>Duplicate policy:</b></label>
              <select value={defaultAction} onChange={(e: any) => setDefaultAction(e.target.value)}>
                <option value="create">Create new records</option>
                <option value="update">Update existing records</option>
                <option value="skip">Skip duplicates</option>
              </select>
              <button className="btn sm primary" onClick={handlePreview} disabled={isProcessing}>
                {isProcessing ? 'Validating…' : 'Validate & Preview Import'}
              </button>
            </div>
          </div>
        )}

        {/* Step 4: Preview & Analysis Report */}
        {previewResult && (
          <div className="settings-panel">
            <h4 style={{ margin: '0 0 12px 0' }}>4. Import preview & analysis</h4>

            <div className="inline" style={{ gap: '1.5rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
              <div>Total rows: <b>{previewResult.totalRows}</b></div>
              <div>To create: <b style={{ color: 'var(--green, #22c55e)' }}>{previewResult.createCount}</b></div>
              <div>To update: <b style={{ color: 'var(--blue, #3b82f6)' }}>{previewResult.updateCount}</b></div>
              <div>To skip: <b style={{ color: 'var(--yellow, #eab308)' }}>{previewResult.skipCount}</b></div>
              {previewResult.analysis?.totalAmountPaise > 0 && (
                <div>Total amount: <b>₹{(previewResult.analysis.totalAmountPaise / 100).toLocaleString('en-IN')}</b></div>
              )}
            </div>

            {previewResult.issues?.length > 0 && (
              <div className="alert bad" style={{ marginBottom: '1rem' }}>
                <b>{previewResult.issues.length} validation issue(s) detected:</b>
                <div style={{ maxHeight: '140px', overflowY: 'auto', marginTop: '6px' }}>
                  {previewResult.issues.slice(0, 30).map((iss: any, i: number) => (
                    <div key={i} className="sm">
                      Row {iss.row}: {iss.message} ({iss.field})
                    </div>
                  ))}
                  {previewResult.issues.length > 30 && (
                    <div className="sm muted">…and {previewResult.issues.length - 30} more</div>
                  )}
                </div>
              </div>
            )}

            <div className="dlg-actions">
              <button
                className="btn primary"
                disabled={!previewResult.canCommit || isProcessing}
                onClick={handleConfirmImport}
              >
                {isProcessing ? 'Importing…' : `Confirm and commit ${previewResult.createCount + previewResult.updateCount} records`}
              </button>
              <button className="btn ghost" onClick={() => setPreviewResult(null)}>
                Cancel preview
              </button>
            </div>
          </div>
        )}

        {/* Step 5: Final Import Execution Results */}
        {importReport && (
          <div className="alert good" style={{ margin: '1.5rem 0' }}>
            <h4 style={{ margin: '0 0 8px 0' }}>Import completed</h4>
            <div className="inline" style={{ gap: '1.5rem', marginBottom: '8px' }}>
              <span>Created: <b>{importReport.added}</b></span>
              <span>Updated: <b>{importReport.updated}</b></span>
              <span>Skipped: <b>{importReport.skipped}</b></span>
              <span>Failed: <b>{importReport.failed}</b></span>
            </div>
            <p className="sm muted" style={{ margin: 0 }}>
              The database write and audit entries have been committed. Retrying this import will safely skip or update
              existing records without creating duplicates.
            </p>
          </div>
        )}
      </Card>
    </div>
  );
}

function Environment() {
  const q = useGet<any>('/admin/environment');
  return (
    <Card title="Environment">
      <Async q={q}>
        {(d) => <KV rows={[['Mode', d.nodeEnv], ['Database', d.database], ['Session length', `${d.sessionHours} hours (2 hours idle)`], ['Secure cookies', d.cookieSecure ? 'Yes' : 'No (development)'], ['File uploads', d.uploads], ['AI offer polishing', d.ai], ['Email', d.email]]} />}
      </Async>
    </Card>
  );
}

function Policies() {
  const q = useGet<any>('/admin/policies');
  const act = useAction();
  const [dlg, open, close] = useDialog<{ kind: 'new' } | { kind: 'view' | 'edit' | 'delete'; p: any }>();
  const policyFields = [
    { n: 'title', l: 'Policy title', req: true, ph: 'e.g. Annual Leave & Attendance Policy' },
    { n: 'category', l: 'Category', t: 'select' as const, o: ['HR Policy', 'POSH', 'IT & Security', 'Leave & Attendance', 'Form / Handbook'] },
    { n: 'version', l: 'Version', req: true },
    { n: 'effectiveFrom', l: 'Effective from', t: 'date' as const, req: true },
    { n: 'summary', l: 'Short summary', t: 'textarea' as const, rows: 2, ph: 'Brief overview shown in the policies list…' },
    { n: 'content', l: 'Policy content / instructions', t: 'textarea' as const, rows: 5, req: true, ph: 'Full policy guidelines, rules, and instructions…' },
    { n: 'requiresAcknowledgement', l: '', help: 'Require employee acknowledgement (notifies all active employees)', t: 'checkbox' as const, full: true },
  ];
  return (
    <Card title="HR Policies & Employee Acknowledgements" actions={<button className="btn sm primary" onClick={() => open({ kind: 'new' })}>Publish policy</button>}>
      <Async q={q}>
        {(d) => (
          <Table
            rows={d.items || []}
            empty="No HR policies published yet."
            cols={[
              { h: 'Title', f: (r: any) => <><b>{r.title}</b><div className="sm muted">{r.summary}</div></> },
              { h: 'Category', k: 'category' },
              { h: 'Version', k: 'version' },
              { h: 'Effective', k: 'effectiveFrom' },
              { h: 'Acknowledgements', f: (r: any) => r.requiresAcknowledgement ? `${r.acknowledgedCount} / ${r.totalEmployees}` : 'Optional' },
              {
                h: 'Actions',
                f: (r: any) => (
                  <div className="inline" style={{ gap: 6 }}>
                    <button type="button" className="btn sm ghost" onClick={() => open({ kind: 'view', p: r })}>View</button>
                    <button type="button" className="btn sm ghost" onClick={() => open({ kind: 'edit', p: r })}>Edit</button>
                    <button type="button" className="btn sm danger" onClick={() => open({ kind: 'delete', p: r })}>Delete</button>
                  </div>
                ),
              },
            ]}
          />
        )}
      </Async>
      {dlg?.kind === 'new' && (
        <FormModal
          title="Publish HR Policy"
          wide
          onClose={close}
          initial={{ category: 'HR Policy', version: '1.0', effectiveFrom: new Date().toISOString().slice(0, 10), requiresAcknowledgement: true }}
          fields={policyFields}
          onSubmit={(v) => act(() => post('/admin/policies', v), 'HR policy published')}
        />
      )}
      {dlg?.kind === 'view' && (
        <Modal title={dlg.p.title} wide onClose={close}>
          <div className="stack" style={{ gap: 12 }}>
            <KV rows={[['Category', dlg.p.category], ['Version', dlg.p.version], ['Effective from', dlg.p.effectiveFrom], ['Acknowledgements', dlg.p.requiresAcknowledgement ? `${dlg.p.acknowledgedCount} / ${dlg.p.totalEmployees}` : 'Optional']]} />
            {dlg.p.summary && <div className="sm muted">{dlg.p.summary}</div>}
            <div style={{ whiteSpace: 'pre-wrap', padding: 12, borderRadius: 8, background: 'var(--sunk)', border: '1px solid var(--line)', fontSize: '0.9rem' }}>
              {dlg.p.content}
            </div>
            <div className="dlg-actions">
              <button type="button" className="btn primary" onClick={close}>Close</button>
            </div>
          </div>
        </Modal>
      )}
      {dlg?.kind === 'edit' && (
        <FormModal
          title={`Edit HR Policy: ${dlg.p.title}`}
          wide
          onClose={close}
          initial={{
            title: dlg.p.title,
            category: dlg.p.category,
            version: dlg.p.version,
            effectiveFrom: dlg.p.effectiveFrom,
            summary: dlg.p.summary || '',
            content: dlg.p.content || '',
            requiresAcknowledgement: Boolean(dlg.p.requiresAcknowledgement),
          }}
          fields={policyFields}
          onSubmit={(v) => act(() => patch(`/admin/policies/${dlg.p.id}`, v), 'HR policy updated')}
        />
      )}
      {dlg?.kind === 'delete' && (
        <Confirm
          title={`Delete "${dlg.p.title}"?`}
          message="This will permanently remove the HR policy and its acknowledgement tracking from Settings and Employee Workspaces."
          danger
          ok="Delete policy"
          onClose={close}
          onConfirm={() => act(() => del(`/admin/policies/${dlg.p.id}`), 'HR policy deleted')}
        />
      )}
    </Card>
  );
}

type Tab = 'company' | 'policies' | 'accounts' | 'data' | 'env';
export function Settings() {
  const s = useGet<any>('/admin/settings');
  const [tab, setTab] = useState<Tab>('company');
  return (
    <>
      <PageHead title="Settings" />
      <Tabs tabs={[['company', 'Company'], ['policies', 'HR Policies'], ['accounts', 'Accounts'], ['data', 'Import & export'], ['env', 'Environment']]} value={tab} onChange={setTab} />
      {tab === 'company' && <Async q={s}>{(d) => <Company s={d} />}</Async>}
      {tab === 'policies' && <Policies />}
      {tab === 'accounts' && <Accounts />}
      {tab === 'data' && <Data />}
      {tab === 'env' && <Environment />}
    </>
  );
}
