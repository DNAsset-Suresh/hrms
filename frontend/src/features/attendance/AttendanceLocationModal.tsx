import { useState } from 'react';
import { KV, Modal, Pill } from '../../components/ui';
import { LocationMap, type MapMarker } from '../../components/LocationMap';
import { fdate, fdt } from '../../services/format';
import { externalMapUrl, formatCoords } from '../../services/gps';

export type GpsAttendanceDetail = {
  id?: string;
  _id?: string;
  date: string;
  employee?: { id?: string; code?: string; name?: string; dept?: string } | null;
  mode?: string;
  status?: string;
  inTime?: string;
  outTime?: string;
  inAt?: string | null;
  outAt?: string | null;
  minutes?: number;
  workLocationSnapshot?: {
    name?: string;
    address?: string;
    latitude?: number;
    longitude?: number;
    radiusMeters?: number;
  } | null;
  inLocation?: {
    latitude?: number | null;
    longitude?: number | null;
    accuracyMeters?: number | null;
    capturedAt?: string | null;
    distanceMeters?: number | null;
    verificationStatus?: string;
    exceptionReason?: string;
  } | null;
  outLocation?: {
    latitude?: number | null;
    longitude?: number | null;
    accuracyMeters?: number | null;
    capturedAt?: string | null;
    distanceMeters?: number | null;
    verificationStatus?: string;
    exceptionReason?: string;
  } | null;
  gpsStatus?: string;
  distanceMeters?: number | null;
  gpsAccuracyMeters?: number | null;
  exceptionReason?: string;
  gpsReview?: {
    status?: string;
    reviewedAt?: string | null;
    note?: string;
  } | null;
};

function fmtPoint(pt?: GpsAttendanceDetail['inLocation']) {
  if (!pt || typeof pt.latitude !== 'number' || typeof pt.longitude !== 'number') {
    return pt?.verificationStatus ? `${pt.verificationStatus}` : 'Not captured';
  }
  const dist = typeof pt.distanceMeters === 'number' ? ` · ${pt.distanceMeters}m from office` : '';
  const acc = typeof pt.accuracyMeters === 'number' ? ` · ±${Math.round(pt.accuracyMeters)}m` : '';
  return (
    <span>
      <a className="mono" href={externalMapUrl(pt.latitude, pt.longitude)} target="_blank" rel="noopener noreferrer">
        {formatCoords(pt.latitude, pt.longitude)} ↗
      </a>
      {acc}
      {dist}{' '}
      {pt.verificationStatus && <Pill>{pt.verificationStatus}</Pill>}
    </span>
  );
}

export function AttendanceLocationModal({
  record,
  onClose,
  onReview,
}: {
  record: GpsAttendanceDetail;
  onClose: () => void;
  onReview?: (decision: 'Approved' | 'Rejected', note: string) => Promise<unknown>;
}) {
  const [note, setNote] = useState(record.gpsReview?.note || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const wl = record.workLocationSnapshot;
  const inPt = record.inLocation;
  const outPt = record.outLocation;

  const markers: MapMarker[] = [];
  if (typeof inPt?.latitude === 'number' && typeof inPt?.longitude === 'number') {
    markers.push({
      label: `In${typeof inPt.distanceMeters === 'number' ? ` (${inPt.distanceMeters}m)` : ''}`,
      latitude: inPt.latitude,
      longitude: inPt.longitude,
      tone: inPt.verificationStatus === 'Verified' ? 'good' : inPt.verificationStatus === 'Outside Radius' ? 'bad' : 'warn',
    });
  }
  if (typeof outPt?.latitude === 'number' && typeof outPt?.longitude === 'number') {
    markers.push({
      label: `Out${typeof outPt.distanceMeters === 'number' ? ` (${outPt.distanceMeters}m)` : ''}`,
      latitude: outPt.latitude,
      longitude: outPt.longitude,
      tone: outPt.verificationStatus === 'Verified' ? 'good' : outPt.verificationStatus === 'Outside Radius' ? 'bad' : 'warn',
    });
  }

  const mapLat =
    typeof wl?.latitude === 'number'
      ? wl.latitude
      : typeof inPt?.latitude === 'number'
        ? inPt.latitude
        : typeof outPt?.latitude === 'number'
          ? outPt.latitude
          : null;
  const mapLng =
    typeof wl?.longitude === 'number'
      ? wl.longitude
      : typeof inPt?.longitude === 'number'
        ? inPt.longitude
        : typeof outPt?.longitude === 'number'
          ? outPt.longitude
          : null;

  const handleReview = async (decision: 'Approved' | 'Rejected') => {
    if (!onReview || busy) return;
    setBusy(true);
    setErr('');
    try {
      await onReview(decision, note.trim());
      onClose();
    } catch (ex: any) {
      setErr(ex?.message || 'Could not submit GPS review.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Attendance location details · ${fdate(record.date)}`} onClose={onClose} wide>
      <div className="row">
        {record.employee?.name && (
          <>
            <b>{record.employee.name}</b>
            {record.employee.code && <span className="mono muted">{record.employee.code}</span>}
          </>
        )}
        {record.status && <Pill>{record.status}</Pill>}
        {record.gpsStatus && <Pill>{record.gpsStatus}</Pill>}
        {record.gpsReview?.status && record.gpsReview.status !== 'None' && (
          <Pill kind={record.gpsReview.status === 'Approved' ? 'good' : record.gpsReview.status === 'Rejected' ? 'bad' : 'warn'}>
            Review: {record.gpsReview.status}
          </Pill>
        )}
      </div>

      <KV
        rows={[
          ['Work mode', record.mode || '—'],
          ['Times', `${record.inTime || '—'} – ${record.outTime || '—'}${record.minutes ? ` (${(record.minutes / 60).toFixed(1)}h)` : ''}`],
          [
            'Assigned work location',
            wl?.name ? `${wl.name} (${wl.radiusMeters ?? 150}m radius)${wl.address ? ` · ${wl.address}` : ''}` : 'Not assigned',
          ],
          ['Check-in GPS', fmtPoint(inPt)],
          ['Check-out GPS', fmtPoint(outPt)],
          ['Check-in timestamp', inPt?.capturedAt ? fdt(inPt.capturedAt) : record.inAt ? fdt(record.inAt) : '—'],
          ['Check-out timestamp', outPt?.capturedAt ? fdt(outPt.capturedAt) : record.outAt ? fdt(record.outAt) : '—'],
          ['Exception reason', record.exceptionReason || 'None'],
          ...(record.gpsReview?.status && record.gpsReview.status !== 'None'
            ? [
                [
                  'HR review',
                  `${record.gpsReview.status}${record.gpsReview.reviewedAt ? ` on ${fdt(record.gpsReview.reviewedAt)}` : ''}${record.gpsReview.note ? ` · "${record.gpsReview.note}"` : ''}`,
                ] as [string, any],
              ]
            : []),
        ]}
      />

      {mapLat !== null && mapLng !== null && (
        <LocationMap
          latitude={mapLat}
          longitude={mapLng}
          radiusMeters={wl?.radiusMeters || 150}
          label={wl?.name || 'Captured location'}
          markers={markers}
          height={230}
        />
      )}

      {onReview && (
        <div className="gps-review-box">
          <div className="fld">
            <label htmlFor="gps-review-note">HR review note (optional, audited)</label>
            <input
              id="gps-review-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Approved client visit or field duty"
              disabled={busy}
            />
          </div>
          {err && <div className="form-err" role="alert">{err}</div>}
          <div className="row">
            <button type="button" className="btn sm primary" disabled={busy} onClick={() => handleReview('Approved')}>
              Approve exception
            </button>
            <button type="button" className="btn sm danger" disabled={busy} onClick={() => handleReview('Rejected')}>
              Reject exception
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
