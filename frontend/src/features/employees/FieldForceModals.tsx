import { useState, type FormEvent } from 'react';
import { LocationMap } from '../../components/LocationMap';
import { Modal } from '../../components/ui';
import { ApiError } from '../../services/api';
import { upsertFieldOfficerLocation, type CrmsFieldOfficerOut } from '../../services/api/employees';
import { mapBranchDistrict } from '../../services/api/governance';
import type { BranchOut } from '../../services/api/org';

function formatSubmitError(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

export function MapBranchDistrictModal({
  branches,
  onClose,
  onSaved,
}: {
  readonly branches: readonly BranchOut[];
  readonly onClose: () => void;
  readonly onSaved: () => Promise<void> | void;
}) {
  const activeBranches = branches.filter((branch) => branch.branch_status === 'ACTIVE');
  const [branchId, setBranchId] = useState(activeBranches[0]?.branch_id ?? '');
  const [districtCode, setDistrictCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const normalizedCode = districtCode.trim().toUpperCase();
    if (!branchId) {
      setError('Select an active branch to map.');
      return;
    }
    if (normalizedCode.length < 2 || normalizedCode.length > 10) {
      setError('District code must be between 2 and 10 characters.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await mapBranchDistrict({ branch_id: branchId, district_code: normalizedCode, is_active: true });
      await onSaved();
      onClose();
    } catch (ex: unknown) {
      setError(formatSubmitError(ex, 'Could not map branch to district.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Map branch district" onClose={onClose}>
      <form className="grid-form" noValidate onSubmit={(e) => void handleSubmit(e)}>
        <div className="fld full">
          <label htmlFor="map-branch">Branch <span className="req">*</span></label>
          <select id="map-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)} required>
            <option value="">Select branch…</option>
            {activeBranches.map((branch) => (
              <option key={branch.branch_id} value={branch.branch_id}>
                {branch.branch_name} ({branch.branch_code})
              </option>
            ))}
          </select>
        </div>
        <div className="fld full">
          <label htmlFor="map-district">District code <span className="req">*</span></label>
          <input
            id="map-district"
            value={districtCode}
            onChange={(e) => setDistrictCode(e.target.value)}
            placeholder="e.g. CHN or MDU"
            maxLength={10}
            required
          />
        </div>
        {error && <div className="form-err full" role="alert">{error}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save mapping'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function FieldOfficerLocationModal({
  officer,
  onClose,
  onSaved,
}: {
  readonly officer: CrmsFieldOfficerOut;
  readonly onClose: () => void;
  readonly onSaved: () => Promise<void> | void;
}) {
  const [latitude, setLatitude] = useState('13.0827');
  const [longitude, setLongitude] = useState('80.2707');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const parsedLat = Number(latitude);
  const parsedLng = Number(longitude);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!Number.isFinite(parsedLat) || parsedLat < -90 || parsedLat > 90) {
      setError('Latitude must be between -90 and 90.');
      return;
    }
    if (!Number.isFinite(parsedLng) || parsedLng < -180 || parsedLng > 180) {
      setError('Longitude must be between -180 and 180.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await upsertFieldOfficerLocation(officer.employee_id, {
        latitude: parsedLat,
        longitude: parsedLng,
      });
      await onSaved();
      onClose();
    } catch (ex: unknown) {
      setError(formatSubmitError(ex, 'Could not save field officer base location.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Base location · ${officer.display_name}`} onClose={onClose} wide>
      <form className="grid-form" noValidate onSubmit={(e) => void handleSubmit(e)}>
        <div className="fld">
          <label htmlFor="fo-lat">Latitude <span className="req">*</span></label>
          <input
            id="fo-lat"
            type="number"
            step="0.000001"
            min={-90}
            max={90}
            value={latitude}
            onChange={(e) => setLatitude(e.target.value)}
            required
          />
        </div>
        <div className="fld">
          <label htmlFor="fo-lng">Longitude <span className="req">*</span></label>
          <input
            id="fo-lng"
            type="number"
            step="0.000001"
            min={-180}
            max={180}
            value={longitude}
            onChange={(e) => setLongitude(e.target.value)}
            required
          />
        </div>
        <div className="full">
          <LocationMap
            latitude={Number.isFinite(parsedLat) ? parsedLat : 13.0827}
            longitude={Number.isFinite(parsedLng) ? parsedLng : 80.2707}
            radiusMeters={200}
            label={officer.display_name}
            onChange={(lat, lng) => {
              setLatitude(String(lat));
              setLongitude(String(lng));
            }}
          />
        </div>
        {error && <div className="form-err full" role="alert">{error}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save base location'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
