import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { Async, Card, Confirm, FormModal, KV, PageHead, Pill, Table, type Field } from '../components/ui';
import { SetupLinkNotice } from '../features/accounts/SetupLinkNotice';
import { useMe } from '../hooks/auth';
import { useAction, useGet } from '../hooks/data';
import { useEmployeeOptions, useSettings, useWorkLocationOptions } from '../hooks/options';
import { del, get, patch, post, put } from '../services/api';
import { fdate, fdt, initials, inr, ROLE_LABEL } from '../services/format';
import { employeeFields } from './Employees';

type ProfileTab =
  | 'overview'
  | 'employment'
  | 'organization'
  | 'documents'
  | 'account'
  | 'history';

const DOC_CATEGORIES = ['Identity', 'Education', 'Experience', 'Offer Letter', 'Other'] as const;

function formatBytes(bytes: number) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Resizes an uploaded image file to max 320px JPEG data URL for lightweight profile photo storage. */
function resizeImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const max = 320;
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Could not process image.'));
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.86));
      };
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.src = String(reader.result || '');
    };
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf('base64,');
      resolve(idx !== -1 ? res.slice(idx + 7) : res);
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

function ProfileDirectory() {
  const me = useMe();
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [status, setStatus] = useState('Current');
  const [employmentType, setEmploymentType] = useState('');
  const [page, setPage] = useState(1);
  const settings = useSettings();
  const list = useGet<any>(
    `/employees?page=${page}&limit=24&status=${status}` +
    `${dept ? `&dept=${encodeURIComponent(dept)}` : ''}` +
    `${employmentType ? `&employmentType=${encodeURIComponent(employmentType)}` : ''}` +
    `${q ? `&q=${encodeURIComponent(q)}` : ''}`,
  );

  if (me.user.role === 'employee') {
    if (me.employee?.id) return <Navigate to={`/employees/profiles/${me.employee.id}`} replace />;
    return (
      <>
        <PageHead title="Employee Profile" />
        <div className="alert info">
          <b>No employee record linked</b>
          <span>Your login account is not linked to an employee profile yet.</span>
        </div>
      </>
    );
  }

  return (
    <>
      <PageHead
        title="Employee Profiles"

        actions={<Link className="btn" to="/employees">Employee List</Link>}
      />
      <div className="filters">
        <input
          type="search"
          placeholder="Search name, email, ID, designation"
          aria-label="Search employee profiles"
          value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }}
        />
        <select aria-label="Department" value={dept} onChange={(e) => { setDept(e.target.value); setPage(1); }}>
          <option value="">All departments</option>
          {(settings.data?.departments || []).map((d: string) => <option key={d}>{d}</option>)}
        </select>
        <select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          {['Current', 'Active', 'On Probation', 'Notice Period', 'Notice', 'Resigned', 'Inactive', 'Exited', 'All'].map((s) => <option key={s}>{s}</option>)}
        </select>
        <select aria-label="Employment type" value={employmentType} onChange={(e) => { setEmploymentType(e.target.value); setPage(1); }}>
          <option value="">All types</option>
          {['Full-Time', 'Part-Time', 'Contract', 'Intern'].map((t) => <option key={t}>{t}</option>)}
        </select>
      </div>
      <Async q={list}>
        {(d) => (
          <>
            {!d.items?.length ? (
              <div className="empty">No employee profiles match these filters.</div>
            ) : (
              <div className="emp-prof-grid">
                {d.items.map((e: any) => (
                  <Link key={e.id} to={`/employees/profiles/${e.id}`} className="emp-prof-card">
                    <div className="emp-prof-card-top">
                      {e.profilePhoto ? (
                        <img src={e.profilePhoto} alt={e.name} className="emp-avatar" />
                      ) : (
                        <span className="emp-avatar emp-avatar-ini">{initials(e.name)}</span>
                      )}
                      <div className="emp-prof-card-meta">
                        <strong>{e.name}</strong>
                        <span className="sm muted">{e.designation}</span>
                        <span className="mono sm muted">{e.code} · {e.dept}</span>
                      </div>
                    </div>
                    <div className="emp-prof-card-foot">
                      <Pill>{e.status}</Pill>
                      <span className="sm muted">{e.loginStatus === 'none' ? 'No login' : `Login: ${e.loginStatus}`}</span>
                    </div>
                  </Link>
                ))}
              </div>
            )}
            <div className="pager">
              <span className="sm muted">{d.total} total</span>
              <button className="btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <span className="sm">Page {page} of {Math.max(1, Math.ceil(d.total / d.limit))}</span>
              <button className="btn sm" disabled={page * d.limit >= d.total} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          </>
        )}
      </Async>
    </>
  );
}

function IndividualProfile({ id }: { id: string }) {
  const me = useMe();
  const nav = useNavigate();
  const act = useAction();
  const isHR = me.user.role === 'hr';
  const isSelf = me.employee?.id === id;
  const canViewPrivate = isHR || isSelf;

  const q = useGet<any>(isSelf ? '/employees/me' : `/employees/${id}`);
  const docsQ = useGet<any>(canViewPrivate ? `/employees/${id}/documents` : null);
  const historyQ = useGet<any>(canViewPrivate ? `/employees/${id}/history` : null);
  const settings = useSettings();
  const { opts } = useEmployeeOptions(isHR);
  const { opts: workLocOpts } = useWorkLocationOptions(isHR);

  const [tab, setTab] = useState<ProfileTab>('overview');
  const [reveal, setReveal] = useState<any>(null);
  const [link, setLink] = useState('');
  const [editKind, setEditKind] = useState<'none' | 'hr' | 'self' | 'changeReq' | 'deactivate'>('none');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [docFilter, setDocFilter] = useState<string>('All');
  const [docTitle, setDocTitle] = useState('');
  const [docCategory, setDocCategory] = useState<(typeof DOC_CATEGORIES)[number]>('Identity');
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docExpiry, setDocExpiry] = useState('');
  const [docBusy, setDocBusy] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setReveal(null);
    setLink('');
    setTab('overview');
  }, [id]);

  const handlePhotoChange = async (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return;
    const dataUrl = await resizeImageToDataUrl(file);
    await act(() => put(`/employees/${id}/photo`, { dataUrl }), 'Profile photo updated');
  };

  const handleDocumentUpload = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!docFile || !docTitle.trim()) return;
    setDocBusy(true);
    try {
      const dataBase64 = await readFileAsBase64(docFile);
      await act(
        () =>
          post(`/employees/${id}/documents`, {
            category: docCategory,
            title: docTitle.trim(),
            filename: docFile.name,
            contentType: docFile.type || 'application/pdf',
            size: docFile.size,
            dataBase64,
            expiryDate: docExpiry,
          }),
        'Document uploaded',
      );
      setDocTitle('');
      setDocFile(null);
      setDocExpiry('');
      if (docInputRef.current) docInputRef.current.value = '';
    } finally {
      setDocBusy(false);
    }
  };

  const handleDownloadDoc = async (docId: string) => {
    const res = await get<any>(`/employees/${id}/documents/${docId}/download`);
    const a = document.createElement('a');
    a.href = `data:${res.contentType};base64,${res.dataBase64}`;
    a.download = res.filename;
    a.click();
  };

  const hrEditFields = (): Field[] => [
    { n: 'code', l: 'Employee ID', req: true },
    { n: 'doj', l: 'Date of joining', t: 'date', req: true },
    ...employeeFields(settings.data, opts('No manager').filter(([v]) => v !== id), false, workLocOpts('None (no office geofence)')),
    { n: 'personalEmail', l: 'Personal email', t: 'email' },
    { n: 'emergencyName', l: 'Emergency contact name' },
    { n: 'emergencyRelation', l: 'Emergency contact relation' },
    { n: 'emergencyPhone', l: 'Emergency contact phone', ph: '10 digits' },
  ];

  const selfEditFields: Field[] = [
    { n: 'phone', l: 'Mobile number', ph: '10 digits, starts 6–9' },
    { n: 'personalEmail', l: 'Personal email', t: 'email' },
    { n: 'address', l: 'Residential address', t: 'textarea' },
    { n: 'emergencyName', l: 'Emergency contact name' },
    { n: 'emergencyRelation', l: 'Emergency contact relation' },
    { n: 'emergencyPhone', l: 'Emergency contact phone', ph: '10 digits' },
  ];

  return (
    <>
      <PageHead
        title="Employee Profile"
        actions={
          <div className="row">
            {me.user.role !== 'employee' && (
              <>
                <Link className="btn" to="/employees/profiles">All Profiles</Link>
                <Link className="btn" to="/employees">Employee List</Link>
              </>
            )}
          </div>
        }
      />
      <Async q={q}>
        {(e) => {
          const isReadOnly = e.status === 'Exited' || e.status === 'Inactive';
          const canEditPhoto = (isHR || isSelf) && !isReadOnly;
          const docs = (docsQ.data?.items || []).filter((d: any) => docFilter === 'All' || d.category === docFilter);
          const changeReqs = e.profileChangeRequests || [];
          const pendingReqs = changeReqs.filter((r: any) => r.status === 'Pending');

          return (
            <div className="emp-prof-shell">
              {/* 1. Profile Overview */}
              <section className="card emp-prof-hero">
                <div className="emp-prof-hero-main">
                  <div className="emp-prof-avatar-col">
                    {e.profilePhoto ? (
                      <img src={e.profilePhoto} alt={e.name} className="emp-avatar lg" />
                    ) : (
                      <span className="emp-avatar lg emp-avatar-ini">{initials(e.name)}</span>
                    )}
                    {canEditPhoto && (
                      <div className="emp-prof-photo-actions">
                        <input
                          ref={photoInputRef}
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          style={{ display: 'none' }}
                          onChange={handlePhotoChange}
                        />
                        <button type="button" className="btn sm" onClick={() => photoInputRef.current?.click()}>
                          {e.profilePhoto ? 'Change photo' : 'Upload photo'}
                        </button>
                        {e.profilePhoto && (
                          <button
                            type="button"
                            className="btn ghost sm"
                            onClick={() => act(() => del(`/employees/${id}/photo`), 'Photo removed')}
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="emp-prof-hero-info">
                    <div className="row">
                      <h2 className="emp-prof-name">{e.name}</h2>
                      <span className="mono pill">{e.code}</span>
                      <Pill>{e.status}</Pill>
                    </div>
                    <p className="emp-prof-role">{e.designation} · {e.dept}</p>
                    <div className="emp-prof-meta-strip">
                      <span><b>Reporting Manager:</b> {e.manager ? `${e.manager.name} (${e.manager.code})` : 'None'}</span>
                      <span><b>Joined:</b> {fdate(e.doj)}</span>
                      <span><b>Type:</b> {e.employmentType || 'Full-Time'}</span>
                    </div>
                  </div>
                </div>

                <div className="emp-prof-hero-actions">
                  {isHR && !isReadOnly && (
                    <button type="button" className="btn primary sm" onClick={() => setEditKind('hr')}>Edit Profile</button>
                  )}
                  {!isHR && isSelf && !isReadOnly && (
                    <>
                      <button type="button" className="btn primary sm" onClick={() => setEditKind('self')}>Edit Contact Info</button>
                      <button type="button" className="btn sm" onClick={() => setEditKind('changeReq')}>Request Profile Change</button>
                    </>
                  )}
                  {isHR && !e.account && !isReadOnly && (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={async () => {
                        const r: any = await act(() => post(`/employees/${id}/activate-account`), 'Login account created');
                        if (r.setupUrl) setLink(r.setupUrl);
                      }}
                    >
                      Activate Login
                    </button>
                  )}
                  {isHR && e.account && e.account.status !== 'disabled' && !isSelf && (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={async () => {
                        const r: any = await act(() => post(`/users/${e.account.id}/invite`), 'Setup link issued');
                        setLink(r.setupUrl);
                      }}
                    >
                      {e.account.status === 'active' ? 'Password Recovery Link' : 'Password Recovery Link'}
                    </button>
                  )}
                  {isHR && !isSelf && e.status !== 'Exited' && e.status !== 'Inactive' && (
                    <button type="button" className="btn sm" onClick={() => setEditKind('deactivate')}>Deactivate</button>
                  )}
                  {isHR && e.status === 'Inactive' && (
                    <button
                      type="button"
                      className="btn primary sm"
                      onClick={() => act(() => post(`/employees/${id}/reactivate`, { status: 'Active' }), 'Employee reactivated')}
                    >
                      Reactivate
                    </button>
                  )}
                  {isHR && !isSelf && (
                    <button type="button" className="btn sm danger" onClick={() => setConfirmDelete(true)}>Delete</button>
                  )}
                </div>
              </section>

              {link && <SetupLinkNotice url={link} />}

              {e.status === 'Inactive' && (
                <div className="alert warn">
                  <b>Employee Inactive</b>
                  <span>
                    Deactivated{e.deactivatedAt ? ` on ${fdt(e.deactivatedAt)}` : ''}{e.deactivationReason ? ` — ${e.deactivationReason}` : ''}. Login is disabled while historical records are preserved.
                  </span>
                </div>
              )}

              {e.restricted && (
                <div className="alert info">
                  <b>Manager view</b>
                  <span>Personal, statutory, pay, document, account, and change history details are restricted to HR and the employee.</span>
                </div>
              )}

              {/* Organized Profile Sections */}
              <div className="emp-prof-tabs" role="tablist" aria-label="Employee profile sections">
                {(
                  [
                    ['overview', 'Profile Overview'],
                    ['employment', 'Employment Information'],
                    ['organization', 'Organization Details'],
                    ...(canViewPrivate
                      ? [
                        ['documents', 'Documents'],
                        ['account', 'Account & Permissions'],
                        ['history', `Employment History${pendingReqs.length ? ` (${pendingReqs.length})` : ''}`],
                      ]
                      : []),
                  ] as [ProfileTab, string][]
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={tab === k}
                    className={`emp-prof-tab ${tab === k ? 'on' : ''}`}
                    onClick={() => setTab(k)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {tab === 'overview' && (
                <div className="grid">
                  <Card title="Profile Overview">
                    <KV
                      rows={[
                        ['Employee ID', <span className="mono" key="c">{e.code}</span>],
                        ['Full Name', e.name],
                        ['Department', e.dept],
                        ['Designation', e.designation],
                        ['Reporting Manager', e.manager ? `${e.manager.name} (${e.manager.code})` : 'None'],
                        ['Employment Status', <Pill key="s">{e.status}</Pill>],
                        ['Date of Joining', fdate(e.doj)],
                        ['Work Location', e.workLocation ? `${e.workLocation.name} (${e.workLocation.radiusMeters}m)` : 'None'],
                        ['Employment Type', e.employmentType || 'Full-Time'],
                      ]}
                    />
                    <div className="row" style={{ marginTop: 10 }}>
                      {isHR && <Link className="btn sm" to={`/compensation?employee=${id}`}>Compensation</Link>}
                      <Link className="btn sm" to="/attendance">Attendance</Link>
                    </div>
                  </Card>

                  <Card
                    title="Personal Information"
                    actions={
                      !isReadOnly && (isHR || isSelf) ? (
                        <button type="button" className="btn sm" onClick={() => setEditKind(isHR ? 'hr' : 'changeReq')}>
                          {isHR ? 'Edit' : 'Request change'}
                        </button>
                      ) : undefined
                    }
                  >
                    <KV
                      rows={[
                        ['Full Name', e.name],
                        ['Gender', e.gender || '—'],
                        ...(!e.restricted
                          ? ([
                            ['Date of Birth', fdate(e.dob)],
                            ['Personal Email', e.personalEmail || '—'],
                            ['Emergency Contact', e.emergencyContact?.name ? `${e.emergencyContact.name}${e.emergencyContact.relation ? ` (${e.emergencyContact.relation})` : ''} · ${e.emergencyContact.phone || '—'}` : '—'],
                          ] as [string, any][])
                          : []),
                      ]}
                    />
                  </Card>

                  <Card
                    title="Contact Information"
                    actions={
                      !isReadOnly && (isHR || isSelf) ? (
                        <button type="button" className="btn sm" onClick={() => setEditKind(isHR ? 'hr' : 'self')}>Edit</button>
                      ) : undefined
                    }
                  >
                    <KV
                      rows={[
                        ['Official Email', e.email],
                        ['Personal Phone', e.phone || '—'],
                        ...(!e.restricted
                          ? ([
                            ['Personal Email', e.personalEmail || '—'],
                            ['Residential Address', e.address || '—'],
                            ['Emergency Contact Name', e.emergencyContact?.name || '—'],
                            ['Relationship', e.emergencyContact?.relation || '—'],
                            ['Emergency Phone', e.emergencyContact?.phone || '—'],
                          ] as [string, any][])
                          : []),
                      ]}
                    />
                  </Card>

                  {!e.restricted && (
                    <Card
                      title="Pay & Statutory Details"
                      actions={
                        <button
                          type="button"
                          className="btn sm"
                          onClick={async () => {
                            if (reveal) setReveal(null);
                            else setReveal(await act(() => post(`/employees/${id}/reveal`)));
                          }}
                        >
                          {reveal ? 'Hide numbers' : 'Show full numbers'}
                        </button>
                      }
                    >
                      <KV
                        rows={[
                          ['Annual CTC', inr(e.ctcPaise)],
                          ['PAN', reveal?.pan ?? e.pan],
                          ['UAN', reveal?.uan ?? e.uan],
                          ['ESI IP', reveal?.esic ?? e.esic],
                          ['Bank Account', reveal?.bankAccount ?? e.bankAccount],
                          ['IFSC', e.ifsc || '—'],
                        ]}
                      />
                    </Card>
                  )}
                </div>
              )}

              {tab === 'employment' && (
                <Card
                  title="Employment Information"
                  actions={isHR && !isReadOnly ? <button type="button" className="btn sm" onClick={() => setEditKind('hr')}>Edit</button> : undefined}
                >
                  <KV
                    rows={[
                      ['Employee ID', <span className="mono" key="c">{e.code}</span>],
                      ['Date of Joining', fdate(e.doj)],
                      ['Employment Type', e.employmentType || 'Full-Time'],
                      ['Probation Period', `${e.probationMonths ?? 6} months`],
                      ['Probation End Date', e.probationEndDate ? fdate(e.probationEndDate) : '—'],
                      ['Confirmation Date', e.confirmationDate ? fdate(e.confirmationDate) : '—'],
                      ['Employment Status', <Pill key="st">{e.status}</Pill>],
                      ['Last Working Day', e.lwd ? fdate(e.lwd) : '—'],
                    ]}
                  />
                </Card>
              )}

              {tab === 'organization' && (
                <Card
                  title="Organization Details"
                  actions={isHR && !isReadOnly ? <button type="button" className="btn sm" onClick={() => setEditKind('hr')}>Edit</button> : undefined}
                >
                  <KV
                    rows={[
                      ['Department', e.dept],
                      ['Designation', e.designation],
                      ['Reporting Manager', e.manager ? `${e.manager.name} (${e.manager.code})` : 'None'],
                      ['Work Location', e.workLocation ? `${e.workLocation.name} (${e.workLocation.radiusMeters}m)` : 'None'],
                      ['Work State', e.state || '—'],
                    ]}
                  />
                </Card>
              )}

              {tab === 'documents' && canViewPrivate && (
                <div className="emp-prof-docs-layout">
                  <Card title="Documents">
                    <div className="row" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 6 }}>
                      {['All', ...DOC_CATEGORIES].map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          className={`btn sm ${docFilter === cat ? 'primary' : ''}`}
                          onClick={() => setDocFilter(cat)}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                    <Async q={docsQ}>
                      {() =>
                        !docs.length ? (
                          <div className="empty">No documents uploaded in this category yet.</div>
                        ) : (
                          <div className="emp-doc-list">
                            {docs.map((doc: any) => (
                              <div key={doc.id} className="emp-doc-item">
                                <div className="emp-doc-info">
                                  <div className="row" style={{ gap: 8 }}>
                                    <Pill>{doc.category}</Pill>
                                    <strong>{doc.title}</strong>
                                  </div>
                                  <span className="sm muted">
                                    {doc.filename} · {formatBytes(doc.size)} · Uploaded {fdt(doc.createdAt)}
                                    {doc.expiryDate ? ` · Expires ${fdate(doc.expiryDate)}` : ''}
                                  </span>
                                </div>
                                <div className="row">
                                  <button type="button" className="btn sm" onClick={() => handleDownloadDoc(doc.id)}>Download</button>
                                  {(isHR || (isSelf && doc.category !== 'Offer Letter')) && (
                                    <button
                                      type="button"
                                      className="btn sm danger"
                                      onClick={() => act(() => del(`/employees/${id}/documents/${doc.id}`), 'Document deleted')}
                                    >
                                      Delete
                                    </button>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        )
                      }
                    </Async>
                  </Card>

                  {!isReadOnly && (
                    <Card title="Upload Document">
                      <form onSubmit={handleDocumentUpload} className="emp-doc-form">
                        <label>
                          <span>Category</span>
                          <select value={docCategory} onChange={(ev) => setDocCategory(ev.target.value as any)}>
                            {DOC_CATEGORIES.filter((c) => isHR || c !== 'Offer Letter').map((c) => (
                              <option key={c} value={c}>{c}</option>
                            ))}
                          </select>
                        </label>
                        <label>
                          <span>Document Title</span>
                          <input
                            type="text"
                            required
                            maxLength={150}
                            placeholder="e.g. Aadhaar Card, B.Tech Degree, Offer Letter"
                            value={docTitle}
                            onChange={(ev) => setDocTitle(ev.target.value)}
                          />
                        </label>
                        <label>
                          <span>File (PDF, JPG, PNG, WebP · max 5 MB)</span>
                          <input
                            ref={docInputRef}
                            type="file"
                            required
                            accept=".pdf,.jpg,.jpeg,.png,.webp"
                            onChange={(ev) => setDocFile(ev.target.files?.[0] || null)}
                          />
                        </label>
                        <label>
                          <span>Expiry Date (optional, triggers 30-day reminder)</span>
                          <input
                            type="date"
                            value={docExpiry}
                            onChange={(ev) => setDocExpiry(ev.target.value)}
                          />
                        </label>
                        <button type="submit" className="btn primary" disabled={docBusy || !docFile || !docTitle.trim()}>
                          {docBusy ? 'Uploading…' : 'Upload Document'}
                        </button>
                      </form>
                    </Card>
                  )}
                </div>
              )}

              {tab === 'account' && canViewPrivate && (
                <Card
                  title="Account & Permissions"
                  actions={
                    isHR && !e.account && !isReadOnly ? (
                      <button
                        type="button"
                        className="btn primary sm"
                        onClick={async () => {
                          const r: any = await act(() => post(`/employees/${id}/activate-account`), 'Login account created');
                          if (r.setupUrl) setLink(r.setupUrl);
                        }}
                      >
                        Create &amp; Activate Login
                      </button>
                    ) : undefined
                  }
                >
                  <KV
                    rows={[
                      ['Account Activation Status', e.account ? <Pill key="as">{e.account.status}</Pill> : <Pill key="no">No login access</Pill>],
                      ['Login Status', e.account?.lastLoginAt ? `Active · Last login ${fdt(e.account.lastLoginAt)}` : e.account?.status === 'active' ? 'Active (no recent login recorded)' : e.account ? 'Not yet activated' : 'Employee record created without login access'],
                      ['Assigned Role', ROLE_LABEL[e.account?.role || e.role]],
                      ['Extra Permissions', e.account?.permissions?.length ? e.account.permissions.join(', ') : 'Standard role permissions'],
                      ['Official Login Email', e.email],
                    ]}
                  />
                </Card>
              )}

              {tab === 'history' && canViewPrivate && (
                <div style={{ display: 'grid', gap: 14 }}>
                  <Card
                    title="Controlled Profile Change Requests (HR Approval)"
                    actions={
                      isSelf && !isReadOnly ? (
                        <button type="button" className="btn sm" onClick={() => setEditKind('changeReq')}>New Request</button>
                      ) : undefined
                    }
                  >
                    <Table
                      rows={changeReqs}
                      empty="No profile change requests submitted."
                      cols={[
                        { h: 'Field', k: 'label' },
                        { h: 'Requested Value', k: 'requestedValue' },
                        { h: 'Reason', k: 'reason' },
                        { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> },
                        { h: 'Submitted', f: (r: any) => fdt(r.requestedAt) },
                        ...(isHR
                          ? [
                            {
                              h: 'Action',
                              f: (r: any) =>
                                r.status === 'Pending' ? (
                                  <div className="inline">
                                    <button
                                      type="button"
                                      className="btn sm"
                                      onClick={() => act(() => post(`/employees/${id}/change-requests/${r._id}/decide`, { decision: 'approve' }), 'Change approved')}
                                    >
                                      Approve
                                    </button>
                                    <button
                                      type="button"
                                      className="btn sm danger"
                                      onClick={() => act(() => post(`/employees/${id}/change-requests/${r._id}/decide`, { decision: 'reject' }), 'Change rejected')}
                                    >
                                      Reject
                                    </button>
                                  </div>
                                ) : (
                                  <span className="sm muted">{r.decidedBy || '—'}</span>
                                ),
                            },
                          ]
                          : []),
                      ]}
                    />
                  </Card>

                  <Card title="Employment & Profile Change History">
                    <Async q={historyQ}>
                      {(hd) => (
                        <Table
                          rows={hd.items || []}
                          empty="No profile change history recorded yet."
                          cols={[
                            { h: 'When', f: (r: any) => fdt(r.at) },
                            { h: 'Action', k: 'action' },
                            { h: 'Changed By', f: (r: any) => r.actorLabel || 'System' },
                            { h: 'Details', f: (r: any) => (r.detail?.fields ? `Fields: ${r.detail.fields.join(', ')}` : r.detail?.reason || r.detail?.field || '—') },
                          ]}
                        />
                      )}
                    </Async>
                  </Card>
                </div>
              )}

              {editKind === 'hr' && (
                <FormModal
                  title={`Edit ${e.name}`}
                  wide
                  onClose={() => setEditKind('none')}
                  initial={{
                    ...e,
                    pan: '',
                    uan: '',
                    esic: '',
                    bankAccount: '',
                    managerId: e.managerId || '',
                    workLocationId: e.workLocationId || '',
                    emergencyName: e.emergencyContact?.name || '',
                    emergencyRelation: e.emergencyContact?.relation || '',
                    emergencyPhone: e.emergencyContact?.phone || '',
                  }}
                  intro={<p className="sm muted">Identifier fields are blank for safety; leave blank to keep current values.</p>}
                  fields={hrEditFields()}
                  onSubmit={(v) => {
                    const body: any = {
                      ...v,
                      version: e.version,
                      probationMonths: v.probationMonths !== undefined && v.probationMonths !== '' ? Number(v.probationMonths) : undefined,
                      emergencyContact: {
                        name: v.emergencyName || '',
                        relation: v.emergencyRelation || '',
                        phone: v.emergencyPhone || '',
                      },
                    };
                    for (const k of ['pan', 'uan', 'esic', 'bankAccount']) if (!body[k]) delete body[k];
                    for (const k of ['id', 'lwd', 'manager', 'workLocation', 'account', 'restricted', 'ctcPaise', 'profilePhoto', 'emergencyName', 'emergencyRelation', 'emergencyPhone', 'profileChangeRequests', 'taxProfile', 'deactivatedAt', 'deactivationReason']) delete body[k];
                    return act(() => patch(`/employees/${id}`, body), 'Profile updated');
                  }}
                />
              )}

              {editKind === 'self' && (
                <FormModal
                  title="Update Personal & Contact Information"
                  onClose={() => setEditKind('none')}
                  initial={{
                    phone: e.phone || '',
                    personalEmail: e.personalEmail || '',
                    address: e.address || '',
                    emergencyName: e.emergencyContact?.name || '',
                    emergencyRelation: e.emergencyContact?.relation || '',
                    emergencyPhone: e.emergencyContact?.phone || '',
                  }}
                  fields={selfEditFields}
                  onSubmit={(v) =>
                    act(
                      () =>
                        patch('/employees/me/profile', {
                          phone: v.phone || '',
                          personalEmail: v.personalEmail || '',
                          address: v.address || '',
                          emergencyContact: {
                            name: v.emergencyName || '',
                            relation: v.emergencyRelation || '',
                            phone: v.emergencyPhone || '',
                          },
                        }),
                      'Contact information updated',
                    )
                  }
                />
              )}

              {editKind === 'changeReq' && (
                <FormModal
                  title="Request Controlled Profile Change"
                  onClose={() => setEditKind('none')}
                  intro={<p className="sm muted">Changes to official identity or statutory fields require HR approval.</p>}
                  fields={[
                    {
                      n: 'field',
                      l: 'Field to update',
                      t: 'select',
                      req: true,
                      o: [
                        ['name', 'Full name'],
                        ['dob', 'Date of birth (YYYY-MM-DD)'],
                        ['gender', 'Gender'],
                        ['email', 'Official email'],
                        ['pan', 'PAN'],
                        ['uan', 'UAN'],
                        ['esic', 'ESI IP'],
                      ],
                    },
                    { n: 'requestedValue', l: 'New value', req: true },
                    { n: 'reason', l: 'Reason for change', t: 'textarea', req: true },
                  ]}
                  onSubmit={(v) => act(() => post(`/employees/${id}/change-requests`, v), 'Change request submitted to HR')}
                />
              )}

              {editKind === 'deactivate' && (
                <FormModal
                  title={`Deactivate ${e.name}`}
                  onClose={() => setEditKind('none')}
                  ok="Deactivate employee"
                  intro={<p className="sm muted">Marks the employee as Inactive and disables login access while preserving all attendance, leave, and payroll history.</p>}
                  fields={[{ n: 'reason', l: 'Reason for deactivation', t: 'textarea' }]}
                  onSubmit={(v) => act(() => post(`/employees/${id}/deactivate`, v), 'Employee deactivated')}
                />
              )}

              {confirmDelete && (
                <Confirm
                  title={`Delete ${e.name}`}
                  message={`Permanently delete ${e.name} (${e.code}), their login account, and associated records? This cannot be undone.`}
                  ok="Delete employee"
                  danger
                  onClose={() => setConfirmDelete(false)}
                  onConfirm={async () => {
                    await act(() => del(`/employees/${id}`), 'Employee deleted');
                    nav('/employees');
                  }}
                />
              )}
            </div>
          );
        }}
      </Async>
    </>
  );
}

export function EmployeeProfiles() {
  const { id } = useParams<{ id?: string }>();
  if (id) return <IndividualProfile id={id} />;
  return <ProfileDirectory />;
}
