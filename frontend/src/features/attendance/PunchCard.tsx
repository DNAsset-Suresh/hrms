import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Pill, useToast } from '../../components/ui';
import { ClockIcon, MapPinIcon } from '../../components/Icons';
import { useMe } from '../../hooks/auth';
import { useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import { toQueryString } from '../../services/api/queryString';
import { recordPunch, type AttendanceRecordOut } from '../../services/api/time';
import { fdate, fdt, todayIST } from '../../services/format';
import { captureGpsPosition, formatCoords } from '../../services/gps';
import { AttendanceLocationModal } from './AttendanceLocationModal';

function pad2(n: number) {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

export function formatHMS(totalSeconds: number) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(sec)}`;
}

export function PunchCard() {
  const me = useMe();
  const toast = useToast();
  const queryClient = useQueryClient();
  const today = todayIST();

  const recordsQ = useGet<AttendanceRecordOut[]>(
    me.employee?.id
      ? `/attendance/records${toQueryString({ employee_id: me.employee.id, from_date: today, to_date: today, limit: 1 })}`
      : null,
  );

  const [geoConsent, setGeoConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [detailRecord, setDetailRecord] = useState<AttendanceRecordOut | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const todayRecord = recordsQ.data?.[0] ?? null;
  const checkedIn = Boolean(todayRecord?.check_in_at);
  const checkedOut = Boolean(todayRecord?.check_out_at);

  useEffect(() => {
    if (!checkedIn || checkedOut) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [checkedIn, checkedOut]);

  const elapsedSeconds = (() => {
    if (!todayRecord?.check_in_at) return 0;
    const startMs = new Date(todayRecord.check_in_at).getTime();
    const endMs = todayRecord.check_out_at ? new Date(todayRecord.check_out_at).getTime() : nowMs;
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) return 0;
    return Math.max(0, Math.floor((endMs - startMs) / 1000));
  })();

  const handlePunch = async (kind: 'IN' | 'OUT') => {
    setBusy(true);
    setError('');
    try {
      let latitude: number | null = null;
      let longitude: number | null = null;
      if (geoConsent) {
        const gps = await captureGpsPosition();
        if (gps.status === 'ok' || gps.status === 'poor_accuracy') {
          latitude = gps.location.latitude;
          longitude = gps.location.longitude;
        }
      }
      await recordPunch({
        work_date: today,
        punch_kind: kind,
        source: 'WEB',
        latitude,
        longitude,
        geo_consent_enabled: geoConsent,
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast(kind === 'IN' ? 'Checked in successfully' : 'Checked out successfully');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not record attendance punch.');
    } finally {
      setBusy(false);
    }
  };

  if (!me.employee) {
    return null;
  }

  return (
    <Card
      title="Today"
      actions={<span className="sm muted mono">{fdate(today)}</span>}
    >
      <Async q={recordsQ}>
        {() => (
          <div className="stack">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="inline">
                <ClockIcon size={16} />
                <span className="mono">{formatHMS(elapsedSeconds)}</span>
              </div>
              <Pill kind={checkedOut ? 'good' : checkedIn ? 'info' : 'warn'}>
                {checkedOut ? 'Checked Out' : checkedIn ? 'Working' : 'Not Checked In'}
              </Pill>
            </div>

            {todayRecord && (
              <div className="sm muted">
                In: {todayRecord.check_in_at ? fdt(todayRecord.check_in_at) : '—'}
                {todayRecord.check_out_at ? ` · Out: ${fdt(todayRecord.check_out_at)}` : ''}
                {todayRecord.check_in_lat !== null && todayRecord.check_in_lng !== null && (
                  <> · GPS: <span className="mono">{formatCoords(Number(todayRecord.check_in_lat), Number(todayRecord.check_in_lng))}</span></>
                )}
              </div>
            )}

            <label className="chk sm">
              <input
                type="checkbox"
                checked={geoConsent}
                onChange={(e) => setGeoConsent(e.target.checked)}
              />
              <MapPinIcon size={14} />
              <span>Share browser GPS coordinates with this punch (optional consent)</span>
            </label>

            {error && <div className="form-err" role="alert">{error}</div>}

            <div className="row" style={{ gap: 8 }}>
              {!checkedIn && (
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => void handlePunch('IN')}
                >
                  {busy ? 'Recording…' : 'Check In'}
                </button>
              )}
              {checkedIn && !checkedOut && (
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => void handlePunch('OUT')}
                >
                  {busy ? 'Recording…' : 'Check Out'}
                </button>
              )}
              {todayRecord && (
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => setDetailRecord(todayRecord)}
                >
                  View punch details
                </button>
              )}
            </div>
          </div>
        )}
      </Async>

      {detailRecord && (
        <AttendanceLocationModal record={detailRecord} onClose={() => setDetailRecord(null)} />
      )}
    </Card>
  );
}
