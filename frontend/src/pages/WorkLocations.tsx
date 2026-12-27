import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Async, Card, Kpi, PageHead, Pill, Table, useToast } from '../components/ui';
import { FieldOfficerLocationModal, MapBranchDistrictModal } from '../features/employees/FieldForceModals';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type { CrmsFieldOfficerOut } from '../services/api/employees';
import type { CrmsDistrictOfficeOut, FranchiseDetailOut } from '../services/api/governance';
import type { BranchOut } from '../services/api/org';

type LocationModalState =
  | { readonly kind: 'map-district' }
  | { readonly kind: 'officer-location'; readonly officer: CrmsFieldOfficerOut }
  | null;

export function WorkLocations() {
  const { t } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();

  const [modal, setModal] = useState<LocationModalState>(null);
  const [selectedFranchiseId, setSelectedFranchiseId] = useState('');

  const officesQ = useGet<CrmsDistrictOfficeOut[]>('/districts/offices');
  const branchesQ = useGet<BranchOut[]>('/org/branches');
  const officersQ = useGet<CrmsFieldOfficerOut[]>('/districts/field-officers');
  const franchisesQ = useGet<FranchiseDetailOut[]>('/franchises');
  const franchiseStaffQ = useGet<CrmsFieldOfficerOut[]>(
    selectedFranchiseId ? `/franchises/${selectedFranchiseId}/staff` : null,
  );

  const branches = branchesQ.data ?? [];
  const officers = officersQ.data ?? [];
  const franchises = franchisesQ.data ?? [];

  const branchCodeOf = (branchId: string) =>
    branches.find((b) => b.branch_id === branchId)?.branch_code ?? branchId;

  const activeBranches = branches.filter((b) => b.branch_status === 'ACTIVE').length;
  const availableOfficers = officers.filter((o) => o.available_today).length;

  const refreshDistricts = async (message: string) => {
    await queryClient.invalidateQueries({ queryKey: ['api'] });
    toast(message);
  };

  return (
    <>
      <PageHead
        title={t('loc.title', 'Work locations & field force')}
        desc={t(
          'loc.desc',
          'HR-SCR-03 / H12 · District office mappings, field officer availability, base coordinates, and franchise staff.',
        )}
        actions={
          <>
            <Link className="btn" to="/attendance">
              GPS Attendance
            </Link>
            <Link className="btn" to="/org-chart">
              Org Chart
            </Link>
            <button type="button" className="btn primary" onClick={() => setModal({ kind: 'map-district' })}>
              Map branch district
            </button>
          </>
        }
      />

      <Async q={officesQ}>
        {(offices) => (
          <>
            <div className="kpis">
              <Kpi label="District offices" value={offices.length} />
              <Kpi label="Active branches" value={activeBranches} />
              <Kpi label="Available field officers" value={availableOfficers} />
              <Kpi label="Active franchises" value={franchises.filter((f) => f.status === 'ACTIVE').length} />
            </div>

            <Card title="District office mappings">
              <Table<CrmsDistrictOfficeOut>
                rows={[...offices]}
                keyOf={(o) => `${o.district_code}-${o.branch_id}`}
                empty="No branch-to-district mappings configured yet."
                cols={[
                  { h: 'District', f: (o) => <span className="mono">{o.district_code}</span> },
                  {
                    h: 'Branch',
                    f: (o) => (
                      <>
                        <b>{o.branch_name}</b>
                        <div className="sm muted mono">{o.branch_code}</div>
                      </>
                    ),
                  },
                  { h: 'Office ID', f: (o) => <span className="mono sm">{o.office_id}</span> },
                  { h: 'Status', f: () => <Pill kind="good">Active</Pill> },
                ]}
              />
            </Card>
          </>
        )}
      </Async>

      <Card title="Field officers & base coordinates">
        <Async q={officersQ}>
          {(rows) => (
            <Table<CrmsFieldOfficerOut>
              rows={[...rows]}
              keyOf={(o) => o.employee_id}
              empty="No field officers available."
              cols={[
                { h: 'Emp No.', f: (o) => <span className="mono">{o.employee_number}</span> },
                { h: 'Officer', f: (o) => <b>{o.display_name}</b> },
                { h: 'Branch code', f: (o) => <span className="mono sm">{branchCodeOf(o.branch_id)}</span> },
                { h: 'Employment', f: (o) => o.employment_type },
                {
                  h: 'Available today',
                  f: (o) => <Pill kind={o.available_today ? 'good' : 'warn'}>{o.available_today ? 'Available' : 'On leave'}</Pill>,
                },
                {
                  h: 'Actions',
                  f: (o) => (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => setModal({ kind: 'officer-location', officer: o })}
                    >
                      Set base location
                    </button>
                  ),
                },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card
        title="Franchise territory staff"
        actions={
          <div className="inline">
            <label htmlFor="wl-franchise-select" className="sm muted">
              Inspect franchise staff
            </label>
            <select
              id="wl-franchise-select"
              value={selectedFranchiseId}
              onChange={(e) => setSelectedFranchiseId(e.target.value)}
            >
              <option value="">Select franchise…</option>
              {franchises.map((f) => (
                <option key={f.franchise_id} value={f.franchise_id}>
                  {f.franchise_name}
                </option>
              ))}
            </select>
          </div>
        }
      >
        {!selectedFranchiseId ? (
          <p className="sm muted">Select a franchise partner to inspect active franchise field staff.</p>
        ) : (
          <Async q={franchiseStaffQ}>
            {(staff) => (
              <Table<CrmsFieldOfficerOut>
                rows={[...staff]}
                keyOf={(s) => s.employee_id}
                empty="No staff mapped to this franchise."
                cols={[
                  { h: 'Emp No.', f: (s) => <span className="mono">{s.employee_number}</span> },
                  { h: 'Name', f: (s) => <b>{s.display_name}</b> },
                  { h: 'Employment', f: (s) => s.employment_type },
                  {
                    h: 'Status',
                    f: (s) => <Pill kind={s.available_today ? 'good' : 'warn'}>{s.available_today ? 'Available' : 'Unavailable'}</Pill>,
                  },
                ]}
              />
            )}
          </Async>
        )}
      </Card>

      {modal?.kind === 'map-district' && (
        <MapBranchDistrictModal
          branches={branches}
          onClose={() => setModal(null)}
          onSaved={() => refreshDistricts('Branch district mapped')}
        />
      )}
      {modal?.kind === 'officer-location' && (
        <FieldOfficerLocationModal
          officer={modal.officer}
          onClose={() => setModal(null)}
          onSaved={() => refreshDistricts('Field officer base location updated')}
        />
      )}
    </>
  );
}
