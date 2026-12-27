import { Link } from 'react-router-dom';
import { Async, Card, Kpi, PageHead, Pill, Table } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { useI18n } from '../../hooks/i18n';
import type { AccessGrantOut, PersonaCatalogueOut } from '../../services/api/governance';
import { fdate } from '../../services/format';

/**
 * Read-only Shared Core provisioning boundary & CRMS persona summary.
 * Identity, passwords, and global RBAC accounts live in BTP Shared Core.
 */
export function AccountManagement() {
  const { t } = useI18n();
  const personasQ = useGet<PersonaCatalogueOut[]>('/crms-access/personas');
  const grantsQ = useGet<AccessGrantOut[]>('/crms-access/grants');

  const personas = personasQ.data ?? [];
  const grants = grantsQ.data ?? [];

  const personaCodeOf = (personaId: string) =>
    personas.find((p) => p.persona_id === personaId)?.persona_code ?? personaId;

  const activeGrants = grants.filter((g) => !g.revoked_at).length;

  return (
    <>
      <PageHead
        title={t('acct.title', 'Shared Core Access & CRMS Boundary')}
        desc={t(
          'acct.desc',
          'User credentials and global roles are managed by BTP Shared Core; HRMS manages CRMS persona grants and quarterly recertifications.',
        )}
        actions={
          <>
            <Link className="btn primary" to="/crms-access">
              Manage CRMS Personas
            </Link>
            <Link className="btn" to="/employees">
              Employee Directory
            </Link>
            <Link className="btn" to="/governance">
              Policy Governance
            </Link>
          </>
        }
      />

      <div className="alert info">
        <b>Owned by BTP Shared Core</b>
        <span>
          Login creation, password resets, and platform SSO roles are provisioned in BTP Shared Core via
          outbox access-provisioning requests rather than local HRMS user forms.
        </span>
      </div>

      <div className="kpis">
        <Kpi label="Catalogued personas" value={personas.length} />
        <Kpi label="Active CRMS grants" value={activeGrants} />
        <Kpi label="Total recorded grants" value={grants.length} />
      </div>

      <Card title="Recent CRMS persona grants (read-only summary)">
        <Async q={grantsQ}>
          {(rows) => (
            <Table<AccessGrantOut>
              rows={[...rows]}
              keyOf={(g) => g.grant_id}
              empty="No CRMS access grants recorded."
              cols={[
                { h: 'Persona', f: (g) => <span className="mono">{personaCodeOf(g.persona_id)}</span> },
                { h: 'Subject ID', f: (g) => <span className="mono sm">{g.employee_id ?? g.board_member_id ?? '—'}</span> },
                { h: 'Reason', f: (g) => g.reason },
                { h: 'Valid from', f: (g) => fdate(g.valid_from) },
                {
                  h: 'Status',
                  f: (g) => <Pill kind={g.revoked_at ? 'bad' : 'good'}>{g.revoked_at ? 'Revoked' : 'Active'}</Pill>,
                },
              ]}
            />
          )}
        </Async>
      </Card>
    </>
  );
}
