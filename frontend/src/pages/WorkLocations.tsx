import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Async, Card, Kpi, Modal, PageHead, Pill, Table } from '../components/ui';
import { LocationMap } from '../components/LocationMap';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useEmployeeOptions } from '../hooks/options';
import { post, put } from '../services/api';
import { externalMapUrl, formatCoords } from '../services/gps';

type WorkLocationItem = {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  active: boolean;
  assignedCount: number;
  assignedEmployees: { id: string; code: string; name: string; dept: string }[];
};

function LocationFormModal({
  initial,
  onClose,
  onSave,
}: {
  initial?: WorkLocationItem;
  onClose: () => void;
  onSave: (payload: any) => Promise<unknown>;
}) {
  const [name, setName] = useState(initial?.name || '');
  const [address, setAddress] = useState(initial?.address || '');
  const [latitude, setLatitude] = useState(String(initial?.latitude ?? 12.971599));
  const [longitude, setLongitude] = useState(String(initial?.longitude ?? 77.594563));
  const [radiusMeters, setRadiusMeters] = useState(String(initial?.radiusMeters ?? 150));
  const [active, setActive] = useState(initial ? initial.active : true);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const numLat = Number(latitude);
  const numLng = Number(longitude);
  const numRad = Number(radiusMeters);

  return (
    <Modal title={initial ? `Edit ${initial.name}` : 'Add work location'} onClose={onClose} wide>
      <form
        className="grid-form"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) { setErr('Location name is required.'); return; }
          if (!address.trim()) { setErr('Address is required.'); return; }
          if (!Number.isFinite(numLat) || numLat < -90 || numLat > 90) { setErr('Latitude must be between -90 and 90.'); return; }
          if (!Number.isFinite(numLng) || numLng < -180 || numLng > 180) { setErr('Longitude must be between -180 and 180.'); return; }
          if (!Number.isFinite(numRad) || numRad < 10 || numRad > 50000) { setErr('Geofence radius must be between 10 and 50,000 metres.'); return; }
          setBusy(true);
          setErr('');
          try {
            await onSave({
              name: name.trim(),
              address: address.trim(),
              latitude: numLat,
              longitude: numLng,
              radiusMeters: Math.round(numRad),
              active,
            });
            onClose();
          } catch (ex: any) {
            setErr(ex?.message || 'Could not save work location.');
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="fld">
          <label htmlFor="wl-name">Location name <span className="req">*</span></label>
          <input id="wl-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Bengaluru HQ" required />
        </div>
        <div className="fld">
          <label htmlFor="wl-radius">Geofence radius (metres) <span className="req">*</span></label>
          <input id="wl-radius" type="number" min={10} max={50000} step={10} value={radiusMeters} onChange={(e) => setRadiusMeters(e.target.value)} required />
        </div>
        <div className="fld full">
          <label htmlFor="wl-addr">Address <span className="req">*</span></label>
          <input id="wl-addr" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Full office street address" required />
        </div>
        <div className="fld">
          <label htmlFor="wl-lat">Latitude <span className="req">*</span></label>
          <input id="wl-lat" type="number" step="0.000001" min={-90} max={90} value={latitude} onChange={(e) => setLatitude(e.target.value)} required />
        </div>
        <div className="fld">
          <label htmlFor="wl-lng">Longitude <span className="req">*</span></label>
          <input id="wl-lng" type="number" step="0.000001" min={-180} max={180} value={longitude} onChange={(e) => setLongitude(e.target.value)} required />
        </div>
        <div className="fld full">
          <label className="chk">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Active work location (used for employee GPS geofence verification)
          </label>
        </div>

        <div className="full">
          <LocationMap
            latitude={Number.isFinite(numLat) ? numLat : 12.971599}
            longitude={Number.isFinite(numLng) ? numLng : 77.594563}
            radiusMeters={Number.isFinite(numRad) && numRad >= 10 ? numRad : 150}
            label={name.trim() || 'Selected coordinates'}
            onChange={(lat, lng) => {
              setLatitude(String(lat));
              setLongitude(String(lng));
            }}
          />
        </div>

        {err && <div className="form-err full" role="alert">{err}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : initial ? 'Save changes' : 'Create location'}</button>
        </div>
      </form>
    </Modal>
  );
}

function AssignEmployeesModal({
  loc,
  onClose,
  onSave,
}: {
  loc: WorkLocationItem;
  onClose: () => void;
  onSave: (employeeIds: string[]) => Promise<unknown>;
}) {
  const { items: allEmployees } = useEmployeeOptions(true);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(loc.assignedEmployees.map((e) => e.id)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return allEmployees;
    return allEmployees.filter(
      (e) => e.name.toLowerCase().includes(q) || e.code.toLowerCase().includes(q) || e.dept.toLowerCase().includes(q),
    );
  }, [allEmployees, search]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <Modal title={`Assign employees · ${loc.name}`} onClose={onClose}>
      <p className="sm muted">
        Selected employees will verify Office check-ins/check-outs against <b>{loc.name}</b> ({loc.radiusMeters}m radius).
      </p>
      <div className="filters">
        <input
          type="search"
          placeholder="Filter by name, ID, or department"
          aria-label="Filter employees"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <div className="wl-emp-list" role="group" aria-label="Employees">
        {filtered.map((e) => (
          <label key={e.id} className="wl-emp-row">
            <input type="checkbox" checked={selected.has(e.id)} onChange={() => toggle(e.id)} />
            <span>
              <b>{e.name}</b> <span className="mono muted sm">{e.code}</span>
              <span className="muted sm"> · {e.dept}</span>
            </span>
          </label>
        ))}
        {!filtered.length && <p className="muted sm">No employees match your filter.</p>}
      </div>
      {err && <div className="form-err" role="alert">{err}</div>}
      <div className="dlg-actions">
        <span className="sm muted" style={{ marginRight: 'auto' }}>{selected.size} selected</span>
        <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>Cancel</button>
        <button
          type="button"
          className="btn primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setErr('');
            try {
              await onSave(Array.from(selected));
              onClose();
            } catch (ex: any) {
              setErr(ex?.message || 'Could not update assignments.');
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Saving…' : 'Save assignments'}
        </button>
      </div>
    </Modal>
  );
}

export function WorkLocations() {
  const q = useGet<{ items: WorkLocationItem[] }>('/work-locations');
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();

  return (
    <>
      <PageHead
        title="Work locations"

        actions={
          <>
            <Link className="btn" to="/attendance">GPS Attendance</Link>
            <button type="button" className="btn primary" onClick={() => open({ kind: 'add' })}>Add location</button>
          </>
        }
      />

      <Async q={q}>
        {(d) => {
          const items = d.items || [];
          const activeCount = items.filter((w) => w.active).length;
          const totalAssigned = items.reduce((sum, w) => sum + (w.assignedCount || 0), 0);

          return (
            <>
              <div className="kpis">
                <Kpi label="Total locations" value={items.length} />
                <Kpi label="Active geofences" value={activeCount} />
                <Kpi label="Assigned employees" value={totalAssigned} />
              </div>

              <Card title="Office locations">
                <Table
                  rows={items}
                  keyOf={(w) => w.id}
                  empty="No work locations configured yet. Click Add location to set up an office geofence."
                  cols={[
                    {
                      h: 'Location',
                      f: (w) => (
                        <>
                          <b>{w.name}</b>
                          <div className="sm muted">{w.address}</div>
                        </>
                      ),
                    },
                    {
                      h: 'Coordinates',
                      f: (w) => (
                        <a className="mono sm" href={externalMapUrl(w.latitude, w.longitude)} target="_blank" rel="noopener noreferrer">
                          {formatCoords(w.latitude, w.longitude)} ↗
                        </a>
                      ),
                    },
                    { h: 'Radius', f: (w) => `${w.radiusMeters} m`, num: true },
                    { h: 'Assigned', f: (w) => `${w.assignedCount} emp`, num: true },
                    { h: 'Status', f: (w) => <Pill kind={w.active ? 'good' : 'bad'}>{w.active ? 'Active' : 'Inactive'}</Pill> },
                    {
                      h: '',
                      f: (w) => (
                        <>
                          <button type="button" className="btn sm" onClick={() => open({ kind: 'edit', item: w })}>Edit</button>
                          <button type="button" className="btn sm" onClick={() => open({ kind: 'assign', item: w })}>Assign</button>
                          <button
                            type="button"
                            className="btn sm ghost"
                            onClick={() =>
                              act(
                                () =>
                                  put(`/work-locations/${w.id}`, {
                                    name: w.name,
                                    address: w.address,
                                    latitude: w.latitude,
                                    longitude: w.longitude,
                                    radiusMeters: w.radiusMeters,
                                    active: !w.active,
                                  }),
                                w.active ? 'Work location deactivated' : 'Work location activated',
                              )
                            }
                          >
                            {w.active ? 'Deactivate' : 'Activate'}
                          </button>
                        </>
                      ),
                    },
                  ]}
                />
              </Card>
            </>
          );
        }}
      </Async>

      {dlg?.kind === 'add' && (
        <LocationFormModal
          onClose={close}
          onSave={(payload) => act(() => post('/work-locations', payload), 'Work location created')}
        />
      )}
      {dlg?.kind === 'edit' && (
        <LocationFormModal
          initial={dlg.item}
          onClose={close}
          onSave={(payload) => act(() => put(`/work-locations/${dlg.item.id}`, payload), 'Work location updated')}
        />
      )}
      {dlg?.kind === 'assign' && (
        <AssignEmployeesModal
          loc={dlg.item}
          onClose={close}
          onSave={(employeeIds) => act(() => post(`/work-locations/${dlg.item.id}/assign`, { employeeIds }), 'Employees assigned')}
        />
      )}
    </>
  );
}
