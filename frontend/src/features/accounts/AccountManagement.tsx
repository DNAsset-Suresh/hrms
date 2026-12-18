import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Async, Card, Confirm, KV, Modal, Pill, Table, Tabs, useToast } from '../../components/ui';
import { useMe } from '../../hooks/auth';
import { useAction, useGet } from '../../hooks/data';
import { useEmployeeOptions, useSettings, useWorkLocationOptions } from '../../hooks/options';
import { AddEmployeeModal } from '../../pages/Employees';
import { patch, post } from '../../services/api';
import { fdate, fdt, ROLE_LABEL } from '../../services/format';
import type { ModulePermissions, PermissionAction, PermissionModule } from '../../types';
import { SetupLinkNotice } from './SetupLinkNotice';

type SectionTab = 'employees' | 'managers' | 'hr_admins';

const PERM_CATEGORIES: { key: PermissionModule; label: string; actions: PermissionAction[] }[] = [
  { key: 'employees', label: 'Employee Management', actions: ['view', 'create', 'edit', 'delete', 'approve'] },
  { key: 'recruitment', label: 'Recruitment Management', actions: ['view', 'create', 'edit', 'delete', 'approve'] },
  { key: 'onboarding_offboarding', label: 'Onboarding & Offboarding', actions: ['view', 'create', 'edit', 'delete', 'approve'] },
  { key: 'attendance', label: 'Attendance Management', actions: ['view', 'create', 'edit', 'delete', 'approve'] },
  { key: 'leave', label: 'Leave Management', actions: ['view', 'create', 'edit', 'delete', 'approve'] },
  { key: 'payroll', label: 'Payroll Management', actions: ['view', 'create', 'edit', 'delete', 'approve'] },
  { key: 'tasks', label: 'Task Management', actions: ['view', 'create', 'edit', 'delete', 'approve'] },
  { key: 'reports_analytics', label: 'Reports & Analytics', actions: ['view', 'create', 'edit', 'delete', 'approve'] },
  { key: 'documents', label: 'Document Management', actions: ['view', 'create', 'edit', 'delete', 'approve'] },
  { key: 'helpdesk', label: 'Helpdesk Management', actions: ['view', 'create', 'edit', 'delete', 'approve'] },
  { key: 'hr_settings', label: 'HR Settings', actions: ['view', 'create', 'edit', 'delete', 'approve'] },
];

const ALL_ACTIONS: PermissionAction[] = ['view', 'create', 'edit', 'delete', 'approve'];

function buildAllPerms(value: boolean): ModulePermissions {
  const out: ModulePermissions = {};
  for (const c of PERM_CATEGORIES) {
    out[c.key] = Object.fromEntries(ALL_ACTIONS.map((a) => [a, value]));
  }
  return out;
}

function buildViewOnlyPerms(): ModulePermissions {
  const out: ModulePermissions = {};
  for (const c of PERM_CATEGORIES) {
    out[c.key] = { view: true, create: false, edit: false, delete: false, approve: false };
  }
  return out;
}

function PermissionMatrix({
  value,
  onChange,
  disabled,
}: {
  value: ModulePermissions;
  onChange: (next: ModulePermissions) => void;
  disabled?: boolean;
}) {
  const toggle = (mod: PermissionModule, act: PermissionAction, checked: boolean) => {
    onChange({
      ...value,
      [mod]: { ...(value[mod] || {}), [act]: checked },
    });
  };

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <strong className="sm">HR Admin Permission Matrix</strong>
        {!disabled && (
          <div className="inline" style={{ gap: 6 }}>
            <button type="button" className="btn sm ghost" onClick={() => onChange(buildAllPerms(true))}>
              Grant All
            </button>
            <button type="button" className="btn sm ghost" onClick={() => onChange(buildViewOnlyPerms())}>
              View Only
            </button>
            <button type="button" className="btn sm ghost" onClick={() => onChange(buildAllPerms(false))}>
              Clear All
            </button>
          </div>
        )}
      </div>
      <div className="tbl-wrap">
        <table>
          <thead>
            <tr>
              <th>Permission Category</th>
              <th>View</th>
              <th>Create</th>
              <th>Edit</th>
              <th>Delete</th>
              <th>Approve</th>
            </tr>
          </thead>
          <tbody>
            {PERM_CATEGORIES.map((c) => (
              <tr key={c.key}>
                <td><b>{c.label}</b></td>
                {ALL_ACTIONS.map((act) => (
                  <td key={act}>
                    <input
                      type="checkbox"
                      aria-label={`${c.label} ${act}`}
                      disabled={disabled}
                      checked={Boolean(value?.[c.key]?.[act])}
                      onChange={(e) => toggle(c.key, act, e.target.checked)}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function AccountManagement() {
  const me = useMe();
  const toast = useToast();
  const act = useAction();
  const settings = useSettings();
  const emps = useEmployeeOptions();
  const { opts: workLocOpts } = useWorkLocationOptions();

  const usersQ = useGet<{ items: any[] }>('/users');
  const empsQ = useGet<{ items: any[] }>('/employees?limit=500&status=All');

  const [subTab, setSubTab] = useState<SectionTab>('employees');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [link, setLink] = useState<{ setupUrl: string; delivery?: string } | null>(null);

  const [addFormRole, setAddFormRole] = useState<'employee' | 'manager' | 'hr' | null>(null);
  const [linkRole, setLinkRole] = useState<'manager' | 'hr' | null>(null);
  const [existingEmpId, setExistingEmpId] = useState('');
  const [permState, setPermState] = useState<ModulePermissions>(() => buildAllPerms(true));
  const [grantSuperAdmin, setGrantSuperAdmin] = useState(false);

  const [viewItem, setViewItem] = useState<any>(null);
  const [editItem, setEditItem] = useState<any>(null);
  const [editForm, setEditForm] = useState<any>(null);
  const [editPerms, setEditPerms] = useState<ModulePermissions>({});
  const [editCases, setEditCases] = useState(false);
  const [editSuperAdmin, setEditSuperAdmin] = useState(false);
  const [deactivateTarget, setDeactivateTarget] = useState<any>(null);

  const isSuperAdmin = Boolean(me.user.isSuperAdmin || me.user.permissions?.includes('super_admin'));
  const depts = settings.data?.departments || ['Engineering', 'Sales', 'Human Resources', 'Finance', 'Administration'];

  const openLinkModal = (role: 'manager' | 'hr') => {
    setLinkRole(role);
    setExistingEmpId('');
    setPermState(buildAllPerms(true));
    setGrantSuperAdmin(false);
  };

  const allUsers = usersQ.data?.items || [];
  const allEmployees = empsQ.data?.items || [];
  const usersByEmpId = useMemo(() => {
    const m = new Map<string, any>();
    for (const u of allUsers) {
      if (u.employeeId) m.set(String(u.employeeId), u);
    }
    return m;
  }, [allUsers]);

  // Unified employee-role list includes employees without login yet
  const employeeRows = useMemo(() => {
    const rows: any[] = [];
    const seenUsers = new Set<string>();

    for (const e of allEmployees) {
      const u = usersByEmpId.get(String(e.id));
      if (u && u.role !== 'employee') continue; // shown in Managers / HR Admins tab
      if (u) seenUsers.add(u.id);
      rows.push({
        key: u?.id || e.id,
        userId: u?.id || null,
        employeeId: e.id,
        code: e.code,
        name: e.name,
        email: e.email,
        phone: e.phone || '',
        dept: e.dept,
        designation: e.designation,
        doj: e.doj,
        employmentType: e.employmentType || 'Full-Time',
        role: 'employee',
        accountStatus: u ? u.status : 'no_login',
        empStatus: e.status,
        lastLoginAt: u?.lastLoginAt || null,
        rawUser: u || null,
      });
    }

    for (const u of allUsers) {
      if (u.role === 'employee' && !seenUsers.has(u.id)) {
        rows.push({
          key: u.id,
          userId: u.id,
          employeeId: u.employeeId,
          code: u.employee?.code || '—',
          name: u.displayName,
          email: u.email,
          phone: u.employee?.phone || '',
          dept: u.employee?.dept || '—',
          designation: u.employee?.designation || '—',
          doj: u.employee?.doj || '',
          employmentType: u.employee?.employmentType || 'Full-Time',
          role: 'employee',
          accountStatus: u.status,
          empStatus: u.employee?.status || 'Active',
          lastLoginAt: u.lastLoginAt,
          rawUser: u,
        });
      }
    }
    return rows;
  }, [allEmployees, allUsers, usersByEmpId]);

  const managerRows = useMemo(
    () =>
      allUsers
        .filter((u) => u.role === 'manager')
        .map((u) => ({
          key: u.id,
          userId: u.id,
          employeeId: u.employeeId,
          code: u.employee?.code || '—',
          name: u.displayName,
          email: u.email,
          phone: u.employee?.phone || '',
          dept: u.employee?.dept || '—',
          designation: u.employee?.designation || 'Manager',
          doj: u.employee?.doj || '',
          role: 'manager',
          accountStatus: u.status,
          empStatus: u.employee?.status || 'Active',
          lastLoginAt: u.lastLoginAt,
          rawUser: u,
        })),
    [allUsers],
  );

  const hrRows = useMemo(
    () =>
      allUsers
        .filter((u) => u.role === 'hr')
        .map((u) => ({
          key: u.id,
          userId: u.id,
          employeeId: u.employeeId,
          code: u.employee?.code || '—',
          name: u.displayName,
          email: u.email,
          phone: u.employee?.phone || '',
          dept: u.employee?.dept || 'Human Resources',
          designation: u.employee?.designation || 'HR Administrator',
          doj: u.employee?.doj || '',
          role: 'hr',
          accountStatus: u.status,
          empStatus: u.employee?.status || 'Active',
          permissions: u.permissions || [],
          modulePermissions: u.modulePermissions,
          isSuperAdmin: Boolean(u.isSuperAdmin),
          lastLoginAt: u.lastLoginAt,
          rawUser: u,
        })),
    [allUsers],
  );

  const filterRows = (rows: any[]) => {
    let list = rows;
    if (statusFilter) list = list.filter((r) => r.accountStatus === statusFilter);
    if (search.trim()) {
      const s = search.toLowerCase();
      list = list.filter(
        (r) =>
          r.name?.toLowerCase().includes(s) ||
          r.email?.toLowerCase().includes(s) ||
          r.code?.toLowerCase().includes(s) ||
          r.dept?.toLowerCase().includes(s) ||
          r.designation?.toLowerCase().includes(s),
      );
    }
    return list;
  };

  const activeRows = filterRows(
    subTab === 'employees' ? employeeRows : subTab === 'managers' ? managerRows : hrRows,
  );

  const linkableEmployees = useMemo(() => {
    if (!linkRole) return [];
    return allEmployees.filter((e: any) => {
      if (e.status === 'Exited' || e.status === 'Inactive') return false;
      const u = usersByEmpId.get(String(e.id));
      if (linkRole === 'manager') return !u || u.role !== 'manager';
      if (linkRole === 'hr') return !u || u.role !== 'hr';
      return false;
    });
  }, [allEmployees, usersByEmpId, linkRole]);

  const submitLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkRole || !existingEmpId) {
      toast('Please select an existing employee to link.');
      return;
    }

    const payload: any = {
      role: linkRole,
      existingEmployeeId: existingEmpId,
      ...(linkRole === 'hr'
        ? {
          modulePermissions: permState,
          isSuperAdmin: grantSuperAdmin,
        }
        : {}),
    };

    const res: any = await act(
      () => post('/users/provision', payload),
      `Employee linked as ${ROLE_LABEL[linkRole]}`,
    );
    if (res?.setupUrl) {
      setLink({ setupUrl: res.setupUrl, delivery: res.delivery });
    }
    setLinkRole(null);
    await Promise.all([usersQ.refetch(), empsQ.refetch()]);
  };

  const openEdit = (r: any) => {
    setEditItem(r);
    setEditForm({
      displayName: r.name,
      dept: r.dept === '—' ? depts[0] || '' : r.dept,
      designation: r.designation === '—' ? '' : r.designation,
      phone: r.phone || '',
      managerId: r.rawUser?.employee?.managerId || '',
      role: r.role,
    });
    setEditPerms(r.modulePermissions || buildAllPerms(true));
    setEditCases((r.permissions || []).includes('cases'));
    setEditSuperAdmin(Boolean(r.isSuperAdmin));
  };

  const handleActivateLogin = async (r: any) => {
    if (r.userId) {
      const res: any = await act(() => post(`/users/${r.userId}/invite`, {}), 'Setup link issued');
      if (res?.setupUrl) setLink({ setupUrl: res.setupUrl, delivery: res.delivery });
      await usersQ.refetch();
    } else if (r.employeeId) {
      const res: any = await act(() => post(`/employees/${r.employeeId}/activate-account`, {}), 'Login account created');
      if (res?.setupUrl) setLink({ setupUrl: res.setupUrl, delivery: res.delivery });
      await Promise.all([usersQ.refetch(), empsQ.refetch()]);
    }
  };

  const sectionInfo =
    subTab === 'employees'
      ? {
        title: 'Employees · Create New Employee',
        desc: 'Register new employees with auto-generated EMP IDs, onboarding tasks, and optional login activation.',
        btn: '+ Create New Employee',
        role: 'employee' as const,
      }
      : subTab === 'managers'
        ? {
          title: 'Managers · Create New Manager',
          desc: 'Register new managers or promote existing employees without creating duplicate employee records.',
          btn: '+ Create New Manager',
          role: 'manager' as const,
        }
        : {
          title: 'HR Admins · Create New HR Admin',
          desc: 'Register HR Administrators and configure granular module permissions (Super Admin controlled).',
          btn: '+ Create New HR Admin',
          role: 'hr' as const,
        };

  return (
    <div className="stack">
      <Tabs
        tabs={[
          ['employees', `Employees (${employeeRows.length})`],
          ['managers', `Managers (${managerRows.length})`],
          ['hr_admins', `HR Admins (${hrRows.length})`],
        ]}
        value={subTab}
        onChange={(t) => {
          setSubTab(t);
          setSearch('');
          setStatusFilter('');
        }}
      />

      {link && <SetupLinkNotice url={link.setupUrl} note={link.delivery} />}

      <Card
        title={sectionInfo.title}
        actions={
          (subTab !== 'hr_admins' || isSuperAdmin) && (
            <div className="inline" style={{ gap: 8 }}>
              {subTab !== 'employees' && (
                <button type="button" className="btn sm" onClick={() => openLinkModal(sectionInfo.role as 'manager' | 'hr')}>
                  Link existing employee
                </button>
              )}
              <button type="button" className="btn sm primary" onClick={() => setAddFormRole(sectionInfo.role)}>
                {sectionInfo.btn}
              </button>
            </div>
          )
        }
      >
        <p className="sm muted">{sectionInfo.desc}</p>

        {subTab === 'hr_admins' && !isSuperAdmin && (
          <div className="alert info">
            <span>Only a Super Admin can create HR Admin accounts or change HR Admin permissions.</span>
          </div>
        )}

        <div className="filters">
          <input
            type="search"
            placeholder="Search name, email, EMP ID, department…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search accounts"
          />
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
            <option value="">All account statuses</option>
            <option value="active">Active</option>
            <option value="invited">Invited / Pending setup</option>
            <option value="disabled">Disabled</option>
            {subTab === 'employees' && <option value="no_login">No login yet</option>}
          </select>
          {(search || statusFilter) && (
            <button type="button" className="btn sm ghost" onClick={() => { setSearch(''); setStatusFilter(''); }}>
              Clear
            </button>
          )}
        </div>

        <Async q={usersQ}>
          {() => (
            <Table
              rows={activeRows}
              keyOf={(r) => r.key}
              empty="No records found in this section."
              cols={[
                {
                  h: 'Name & EMP ID',
                  f: (r: any) => (
                    <div>
                      <b>{r.name}</b> <span className="mono sm muted">{r.code}</span>
                      <div className="sm muted">{r.email}</div>
                    </div>
                  ),
                },
                {
                  h: 'Dept & Role',
                  f: (r: any) => (
                    <div>
                      <div>{r.designation || '—'}</div>
                      <div className="sm muted">{r.dept || '—'}</div>
                    </div>
                  ),
                },
                {
                  h: 'Account Status',
                  f: (r: any) => (
                    <div className="inline" style={{ gap: 6 }}>
                      <Pill
                        kind={
                          r.accountStatus === 'active'
                            ? 'good'
                            : r.accountStatus === 'invited'
                              ? 'info'
                              : r.accountStatus === 'disabled'
                                ? 'bad'
                                : 'warn'
                        }
                      >
                        {r.accountStatus === 'no_login' ? 'No login' : r.accountStatus}
                      </Pill>
                      {r.isSuperAdmin && <Pill kind="info">Super Admin</Pill>}
                    </div>
                  ),
                },
                {
                  h: 'Last Sign-in',
                  f: (r: any) => (r.lastLoginAt ? fdt(r.lastLoginAt) : '—'),
                },
                {
                  h: 'Actions',
                  f: (r: any) => {
                    const isSelf = r.userId && r.userId === me.user.id;
                    const canManageTarget = subTab !== 'hr_admins' || isSuperAdmin;
                    return (
                      <div className="inline" style={{ gap: 6 }}>
                        <button type="button" className="btn sm" onClick={() => setViewItem(r)}>
                          View
                        </button>
                        {r.employeeId && (
                          <Link className="btn sm ghost" to={`/employees/profiles/${r.employeeId}`}>
                            Profile
                          </Link>
                        )}
                        {!isSelf && canManageTarget && r.userId && (
                          <button type="button" className="btn sm" onClick={() => openEdit(r)}>
                            Edit
                          </button>
                        )}
                        {!isSelf && r.accountStatus !== 'disabled' && (
                          <button type="button" className="btn sm" onClick={() => void handleActivateLogin(r)}>
                            {r.accountStatus === 'active'
                              ? 'Password Recovery Link'
                              : r.accountStatus === 'no_login'
                                ? 'Password Recovery Link'
                                : 'Password Recovery Link'}
                          </button>
                        )}
                        {!isSelf && canManageTarget && r.userId && (
                          r.accountStatus === 'disabled' ? (
                            <button
                              type="button"
                              className="btn sm ghost"
                              onClick={async () => {
                                await act(() => patch(`/users/${r.userId}`, { status: 'active' }), 'Account reactivated');
                                await usersQ.refetch();
                              }}
                            >
                              Enable
                            </button>
                          ) : (
                            <button type="button" className="btn sm ghost" onClick={() => setDeactivateTarget(r)}>
                              Deactivate
                            </button>
                          )
                        )}
                      </div>
                    );
                  },
                },
              ]}
            />
          )}
        </Async>
      </Card>

      {/* Full Add Employee / Manager / HR Admin Form Modal (reuses AddEmployeeModal format) */}
      {addFormRole && (
        <AddEmployeeModal
          onClose={() => setAddFormRole(null)}
          defaultRole={addFormRole}
          title={
            addFormRole === 'employee'
              ? 'Add employee'
              : addFormRole === 'manager'
                ? 'Add manager'
                : 'Add HR admin'
          }
          settings={settings.data}
          mgrOpts={emps.opts('No manager')}
          workLocOpts={workLocOpts('None')}
          onCreated={async (setupUrl) => {
            if (setupUrl) setLink({ setupUrl, delivery: 'Setup link generated. Share with user.' });
            await Promise.all([usersQ.refetch(), empsQ.refetch()]);
          }}
        />
      )}

      {/* Link Existing Employee as Manager / HR Admin Modal */}
      {linkRole && (
        <Modal
          title={linkRole === 'manager' ? 'Link Existing Employee as Manager' : 'Link Existing Employee as HR Admin'}
          wide
          onClose={() => setLinkRole(null)}
        >
          <form className="stack" onSubmit={submitLink}>
            <div className="fld">
              <label>Select Existing Employee <span className="req">*</span></label>
              <select required value={existingEmpId} onChange={(e) => setExistingEmpId(e.target.value)}>
                <option value="">Choose employee…</option>
                {linkableEmployees.map((emp: any) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name} ({emp.code}) · {emp.dept} · {emp.email}
                  </option>
                ))}
              </select>
              <small>Links this employee's existing EMP ID and profile to the {ROLE_LABEL[linkRole]} role without duplicating records.</small>
            </div>

            {linkRole === 'hr' && (
              <div className="stack" style={{ gap: 10 }}>
                {isSuperAdmin && (
                  <label className="chk">
                    <input type="checkbox" checked={grantSuperAdmin} onChange={(e) => setGrantSuperAdmin(e.target.checked)} />
                    Grant Super Admin capability (can manage other HR Admin permissions)
                  </label>
                )}
                <PermissionMatrix value={permState} onChange={setPermState} disabled={!isSuperAdmin || grantSuperAdmin} />
              </div>
            )}

            <div className="dlg-actions">
              <button type="button" className="btn ghost" onClick={() => setLinkRole(null)}>Cancel</button>
              <button type="submit" className="btn primary">Link &amp; Assign Role</button>
            </div>
          </form>
        </Modal>
      )}

      {/* View Modal */}
      {viewItem && (
        <Modal title={`${ROLE_LABEL[viewItem.role] || 'User'} · ${viewItem.name}`} onClose={() => setViewItem(null)} wide>
          <div className="stack">
            <KV
              rows={[
                ['Name', viewItem.name],
                ['Employee ID', viewItem.code],
                ['Email', viewItem.email],
                ['Mobile', viewItem.phone || '—'],
                ['Department', viewItem.dept || '—'],
                ['Designation', viewItem.designation || '—'],
                ['Joining Date', viewItem.doj ? fdate(viewItem.doj) : '—'],
                ['Role', ROLE_LABEL[viewItem.role] || viewItem.role],
                ['Account Status', viewItem.accountStatus === 'no_login' ? 'No login created yet' : viewItem.accountStatus],
                ['Last Sign-in', viewItem.lastLoginAt ? fdt(viewItem.lastLoginAt) : '—'],
              ]}
            />
            {viewItem.role === 'hr' && viewItem.modulePermissions && (
              <PermissionMatrix value={viewItem.modulePermissions} onChange={() => undefined} disabled />
            )}
            <div className="dlg-actions">
              <button type="button" className="btn ghost" onClick={() => setViewItem(null)}>Close</button>
            </div>
          </div>
        </Modal>
      )}

      {/* Edit Modal */}
      {editItem && editForm && (
        <Modal title={`Edit ${ROLE_LABEL[editItem.role]} · ${editItem.name}`} onClose={() => { setEditItem(null); setEditForm(null); }} wide>
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              const extraPerms: ('cases' | 'super_admin')[] = [];
              if (editItem.role === 'hr') {
                if (editCases) extraPerms.push('cases');
                if (editSuperAdmin) extraPerms.push('super_admin');
              }
              await act(
                () =>
                  patch(`/users/${editItem.userId}`, {
                    displayName: editForm.displayName,
                    role: editForm.role,
                    dept: editForm.dept,
                    designation: editForm.designation,
                    phone: editForm.phone,
                    ...(editForm.role === 'hr' && isSuperAdmin
                      ? {
                        permissions: extraPerms,
                        modulePermissions: editSuperAdmin ? null : editPerms,
                      }
                      : {}),
                  }),
                'Account updated',
              );
              setEditItem(null);
              setEditForm(null);
              await Promise.all([usersQ.refetch(), empsQ.refetch()]);
            }}
          >
            <div className="grid-form">
              <div className="fld">
                <label>Full Name <span className="req">*</span></label>
                <input required value={editForm.displayName} onChange={(e) => setEditForm({ ...editForm, displayName: e.target.value })} />
              </div>
              <div className="fld">
                <label>Application Role</label>
                <select
                  value={editForm.role}
                  disabled={!isSuperAdmin && editForm.role === 'hr'}
                  onChange={(e) => setEditForm({ ...editForm, role: e.target.value })}
                >
                  <option value="employee">Employee</option>
                  <option value="manager">Manager</option>
                  {isSuperAdmin && <option value="hr">HR Administrator</option>}
                </select>
              </div>
              <div className="fld">
                <label>Department</label>
                <select value={editForm.dept} onChange={(e) => setEditForm({ ...editForm, dept: e.target.value })}>
                  {depts.map((d: string) => <option key={d} value={d}>{d}</option>)}
                </select>
              </div>
              <div className="fld">
                <label>Designation</label>
                <input value={editForm.designation} onChange={(e) => setEditForm({ ...editForm, designation: e.target.value })} />
              </div>
              <div className="fld">
                <label>Mobile</label>
                <input value={editForm.phone} onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })} />
              </div>
            </div>

            {editForm.role === 'hr' && isSuperAdmin && (
              <div className="stack" style={{ gap: 10 }}>
                <label className="chk">
                  <input type="checkbox" checked={editCases} onChange={(e) => setEditCases(e.target.checked)} />
                  Confidential Helpdesk / POSH case access
                </label>
                <label className="chk">
                  <input type="checkbox" checked={editSuperAdmin} onChange={(e) => setEditSuperAdmin(e.target.checked)} />
                  Super Admin (full unrestricted access &amp; can manage HR Admin permissions)
                </label>
                {!editSuperAdmin && <PermissionMatrix value={editPerms} onChange={setEditPerms} />}
              </div>
            )}

            <div className="dlg-actions">
              <button type="button" className="btn ghost" onClick={() => { setEditItem(null); setEditForm(null); }}>Cancel</button>
              <button type="submit" className="btn primary">Save Changes</button>
            </div>
          </form>
        </Modal>
      )}

      {/* Deactivate Confirmation */}
      {deactivateTarget && (
        <Confirm
          title="Deactivate account?"
          message={`Disable login access for ${deactivateTarget.name} (${deactivateTarget.email})? Active sessions will end immediately and employee history is preserved.`}
          ok="Deactivate account"
          danger
          onClose={() => setDeactivateTarget(null)}
          onConfirm={async () => {
            await act(() => patch(`/users/${deactivateTarget.userId}`, { status: 'disabled' }), 'Account deactivated');
            setDeactivateTarget(null);
            await usersQ.refetch();
          }}
        />
      )}
    </div>
  );
}
