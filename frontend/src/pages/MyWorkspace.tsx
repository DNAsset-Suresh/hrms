import { Link } from 'react-router-dom';
import { Async, Card, KV, PageHead, Pill } from '../components/ui';
import {
  AddContactModal,
  RequestChangeModal,
  type ChangeRequestCreatePayload,
  type SelfContactCreatePayload,
} from '../features/me/WorkspaceModals';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import { post } from '../services/api';
import { fdate, ROLE_LABEL } from '../services/format';

interface EmployeeProfileOut {
  readonly employee_id: string;
  readonly employee_number: string;
  readonly first_name: string;
  readonly last_name: string | null;
  readonly preferred_name: string | null;
  readonly work_email: string | null;
  readonly employment_type: string;
  readonly joining_date: string;
  readonly probation_end_date: string | null;
  readonly confirmation_date: string | null;
  readonly employee_status: string;
}

interface SelfContactItem {
  readonly employee_contact_id: string;
  readonly contact_type: string;
  readonly name: string | null;
  readonly relationship: string | null;
  readonly masked_value: string;
}

interface ChangeRequestItem {
  readonly change_request_id: string;
  readonly change_type: string;
  readonly request_status: string;
  readonly decision_reason: string | null;
  readonly created_at: string;
}

interface LeaveBalanceSummaryItem {
  readonly leave_type_id: string;
  readonly leave_code: string;
  readonly leave_name: string;
  readonly balance_days: string;
}

type WorkspaceDialog = 'contact' | 'change';

export function MyWorkspace() {
  const me = useMe();
  const { t } = useI18n();
  const runAction = useAction();
  const [activeDialog, openDialog, closeDialog] = useDialog<WorkspaceDialog>();

  const enabled = Boolean(me.employee);
  const profileQuery = useGet<EmployeeProfileOut>(enabled ? '/me' : null);
  const contactsQuery = useGet<SelfContactItem[]>(enabled ? '/me/contacts' : null);
  const changesQuery = useGet<ChangeRequestItem[]>(enabled ? '/me/change-requests' : null);
  const balancesQuery = useGet<LeaveBalanceSummaryItem[]>(enabled ? '/leave/balances' : null);

  return (
    <>
      <PageHead title={t('me.title', 'My workspace')} />

      {!me.employee ? (
        <div className="alert info">
          <b>{t('me.noEmployeeTitle', 'No employee profile is linked to this account.')}</b>
          <span>{t('me.noEmployeeDesc', 'Self-service records apply to employee-linked accounts.')}</span>
        </div>
      ) : (
        <div className="grid">
          <Card title={t('me.profile', 'My profile')}>
            <Async q={profileQuery}>
              {(emp) => (
                <KV
                  rows={[
                    ['Employee ID', <span className="mono" key="empno">{emp.employee_number}</span>],
                    ['Full name', `${emp.first_name} ${emp.last_name ?? ''}`.trim()],
                    ['Designation', me.employee?.designation ?? '—'],
                    ['Department', me.employee?.dept ?? '—'],
                    ['Role tier', ROLE_LABEL[me.user.role]],
                    ['Work email', emp.work_email ?? '—'],
                    ['Employment type', emp.employment_type],
                    ['Joining date', fdate(emp.joining_date)],
                    ['Probation end', emp.probation_end_date ? fdate(emp.probation_end_date) : '—'],
                    ['Status', <Pill key="status">{emp.employee_status}</Pill>],
                  ]}
                />
              )}
            </Async>
          </Card>

          <Card
            title={t('me.contacts', 'Personal & emergency contacts')}
            actions={
              <button type="button" className="btn sm" onClick={() => openDialog('contact')}>
                {t('me.addContact', 'Add contact')}
              </button>
            }
          >
            <Async q={contactsQuery}>
              {(contacts) =>
                contacts.length === 0 ? (
                  <p className="sm muted">No personal or emergency contacts recorded.</p>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Type</th>
                          <th>Name</th>
                          <th>Relationship</th>
                          <th>Masked value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {contacts.map((contact) => (
                          <tr key={contact.employee_contact_id}>
                            <td>{contact.contact_type}</td>
                            <td>{contact.name ?? '—'}</td>
                            <td>{contact.relationship ?? '—'}</td>
                            <td className="mono">{contact.masked_value}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              }
            </Async>
          </Card>

          <Card
            title={t('me.changeRequests', 'Profile change requests')}
            actions={
              <button type="button" className="btn sm" onClick={() => openDialog('change')}>
                {t('me.requestChange', 'Request change')}
              </button>
            }
          >
            <Async q={changesQuery}>
              {(requests) =>
                requests.length === 0 ? (
                  <p className="sm muted">No profile change requests submitted.</p>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Type</th>
                          <th>Status</th>
                          <th>Submitted</th>
                          <th>Reason</th>
                        </tr>
                      </thead>
                      <tbody>
                        {requests.map((req) => (
                          <tr key={req.change_request_id}>
                            <td>{req.change_type}</td>
                            <td><Pill>{req.request_status}</Pill></td>
                            <td>{fdate(req.created_at)}</td>
                            <td>{req.decision_reason ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              }
            </Async>
          </Card>

          <Card title={t('me.leaveBalances', 'Leave balances')}>
            <Async q={balancesQuery}>
              {(balances) =>
                balances.length === 0 ? (
                  <p className="sm muted">No leave balances available.</p>
                ) : (
                  <div className="bal">
                    {balances.map((item) => (
                      <div key={item.leave_type_id}>
                        <span>{item.leave_name}</span>
                        <b>{item.balance_days}</b>
                        <span className="muted">{item.leave_code}</span>
                      </div>
                    ))}
                  </div>
                )
              }
            </Async>
            <div className="row" style={{ marginTop: 12 }}>
              <Link className="btn sm" to="/leave">
                Apply or view leave
              </Link>
              <Link className="btn sm" to="/attendance">
                Attendance
              </Link>
              <Link className="btn sm" to="/notifications">
                Action inbox
              </Link>
            </div>
          </Card>
        </div>
      )}

      {activeDialog === 'contact' && (
        <AddContactModal
          onClose={closeDialog}
          onSubmit={async (payload: SelfContactCreatePayload) => {
            await runAction(() => post('/me/contacts', payload), 'Contact added');
          }}
        />
      )}

      {activeDialog === 'change' && (
        <RequestChangeModal
          onClose={closeDialog}
          onSubmit={async (payload: ChangeRequestCreatePayload) => {
            await runAction(() => post('/me/change-requests', payload), 'Change request submitted');
          }}
        />
      )}
    </>
  );
}
