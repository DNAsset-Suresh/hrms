import { useEffect, useState } from 'react';
import { Async, Card, Modal, Pill, useToast } from '../../components/ui';
import { ClockIcon, CrosshairIcon, MapPinIcon } from '../../components/Icons';
import { useAction, useGet } from '../../hooks/data';
import { post } from '../../services/api';
import { fdate } from '../../services/format';
import { captureGpsPosition, clientHaversineMeters, formatCoords, type GpsCaptureResult } from '../../services/gps';
import { AttendanceLocationModal, type GpsAttendanceDetail } from './AttendanceLocationModal';

type WorkStatus = 'Not Checked In' | 'Working' | 'Checked Out';

type WorkLocationSummary = {
  id?: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  active?: boolean;
};

type TodayRecord = GpsAttendanceDetail & {
  inAt?: string | null;
  outAt?: string | null;
  inTime?: string;
  outTime?: string;
  mode?: string;
  status?: string;
  minutes?: number;
};

type TodayResponse = {
  date: string;
  record: TodayRecord | null;
  serverTime: string;
  serverNow?: string;
  workStatus?: WorkStatus;
  durationSeconds?: number;
  assignedWorkLocation?: WorkLocationSummary | null;
  gpsConfig?: {
    maxAccuracyMeters: number;
    hardMaxAccuracyMeters: number;
  };
};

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

function formatDurationHuman(totalSeconds: number) {
  const mins = Math.floor(Math.max(0, totalSeconds) / 60);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}h ${pad2(m)}m`;
}

function formatLocalTime(iso?: string | null, fallback?: string) {
  if (iso) {
    const dt = new Date(iso);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      });
    }
  }
  return fallback || '—';
}

function getServerSyncedDate(d: TodayResponse | undefined, dataUpdatedAt: number, nowMs: number): Date {
  if (d?.serverNow && dataUpdatedAt) {
    const base = new Date(d.serverNow).getTime();
    if (!Number.isNaN(base)) {
      return new Date(base + Math.max(0, nowMs - dataUpdatedAt));
    }
  }
  return new Date(nowMs);
}

function formatLocalDateTime(dt: Date) {
  return {
    dateText: dt.toLocaleDateString(undefined, {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }),
    timeText: dt.toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
      timeZoneName: 'short',
    }),
  };
}

function deriveWorkStatus(d: TodayResponse): WorkStatus {
  if (d.workStatus) return d.workStatus;
  const r = d.record;
  if (!r) return 'Not Checked In';
  if (r.inAt && !r.outAt) return 'Working';
  if (r.outAt || r.outTime || r.status !== 'Absent') return 'Checked Out';
  return 'Not Checked In';
}

export function PunchCard() {
  const q = useGet<TodayResponse>('/attendance/today');
  const act = useAction();
  const toast = useToast();
  const [mode, setMode] = useState('Office');
  const [err, setErr] = useState('');
  const [confirmKind, setConfirmKind] = useState<'in' | 'out' | null>(null);
  const [modalErr, setModalErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [gpsResult, setGpsResult] = useState<GpsCaptureResult | null>(null);
  const [showLocDetail, setShowLocDetail] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const data = q.data;
  const workStatus: WorkStatus = data ? deriveWorkStatus(data) : 'Not Checked In';
  const isWorking = workStatus === 'Working' && !!data?.record?.inAt;
  const shouldTick = isWorking || confirmKind !== null;
  const maxAccuracyMeters = data?.gpsConfig?.maxAccuracyMeters ?? 150;

  useEffect(() => {
    setNowMs(Date.now());
  }, [q.dataUpdatedAt, workStatus, confirmKind]);

  useEffect(() => {
    if (!shouldTick) return;
    const tick = () => setNowMs(Date.now());
    const id = window.setInterval(tick, 500);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [shouldTick]);

  const acquireGps = async () => {
    setGpsBusy(true);
    setModalErr('');
    const res = await captureGpsPosition(maxAccuracyMeters);
    setGpsResult(res);
    setGpsBusy(false);
    return res;
  };

  const openConfirm = (kind: 'in' | 'out') => {
    if (busy) return;
    setErr('');
    setModalErr('');
    setGpsResult(null);
    setNowMs(Date.now());
    setConfirmKind(kind);
    void acquireGps();
  };

  const closeConfirm = () => {
    if (busy) return;
    setConfirmKind(null);
    setModalErr('');
    setGpsResult(null);
  };

  const handleConfirm = async () => {
    if (!confirmKind || busy || gpsBusy) return;
    const effectiveMode = confirmKind === 'in' ? mode : (data?.record?.mode || 'Office');
    const assigned = data?.assignedWorkLocation;
    const geofenceRequired = effectiveMode === 'Office' && !!assigned && assigned.active !== false;

    if (geofenceRequired && (!gpsResult || gpsResult.status !== 'ok')) {
      setModalErr(
        gpsResult
          ? gpsResult.message
          : 'Waiting for a valid GPS location fix before submitting.',
      );
      return;
    }

    const locationPayload =
      gpsResult && (gpsResult.status === 'ok' || gpsResult.status === 'poor_accuracy') ? gpsResult.location : undefined;

    setBusy(true);
    setErr('');
    setModalErr('');
    try {
      if (confirmKind === 'in') {
        const res = await act(() => post<TodayRecord>('/attendance/punch-in', { mode, location: locationPayload }));
        const gpsNote = res?.gpsStatus && res.gpsStatus !== 'Not Required' ? ` · GPS: ${res.gpsStatus}` : '';
        toast(`Checked in at ${formatLocalTime(res?.inAt, res?.inTime)}${gpsNote}`);
      } else {
        const res = await act(() =>
          post<TodayRecord & { durationSeconds?: number }>('/attendance/punch-out', { location: locationPayload }),
        );
        const totalTxt = typeof res?.durationSeconds === 'number' ? ` · ${formatHMS(res.durationSeconds)}` : '';
        const gpsNote = res?.gpsStatus && res.gpsStatus !== 'Not Required' ? ` · GPS: ${res.gpsStatus}` : '';
        toast(`Checked out at ${formatLocalTime(res?.outAt, res?.outTime)}${totalTxt}${gpsNote}`);
      }
      setConfirmKind(null);
      setGpsResult(null);
    } catch (e: any) {
      const msg = e?.message || 'Could not update attendance.';
      setModalErr(msg);
      setErr(msg);
      toast(msg);
    } finally {
      setBusy(false);
    }
  };

  const computeElapsedSeconds = (d: TodayResponse): number => {
    const r = d.record;
    if (!r) return 0;
    if (workStatus === 'Working' && r.inAt) {
      const serverBase =
        typeof d.durationSeconds === 'number'
          ? d.durationSeconds
          : Math.max(
            0,
            Math.floor(
              ((d.serverNow ? new Date(d.serverNow).getTime() : q.dataUpdatedAt) - new Date(r.inAt).getTime()) / 1000,
            ),
          );
      const clientDelta = Math.max(0, Math.floor((nowMs - q.dataUpdatedAt) / 1000));
      return serverBase + clientDelta;
    }
    if (typeof d.durationSeconds === 'number') return Math.max(0, d.durationSeconds);
    if (r.inAt && r.outAt) {
      return Math.max(0, Math.floor((new Date(r.outAt).getTime() - new Date(r.inAt).getTime()) / 1000));
    }
    return Math.max(0, (r.minutes || 0) * 60);
  };

  const statusPill =
    workStatus === 'Working' ? (
      <span className="punch-status working">
        <span className="punch-dot" aria-hidden="true" />
        Working
      </span>
    ) : workStatus === 'Checked Out' ? (
      <span className="punch-status done">Checked Out</span>
    ) : (
      <span className="punch-status idle">Not Checked In</span>
    );

  return (
    <Card title="Today" actions={q.data ? statusPill : undefined}>
      <Async q={q}>
        {(d) => {
          const r = d.record;
          const elapsedSeconds = computeElapsedSeconds(d);
          const showTimer = workStatus === 'Working' || workStatus === 'Checked Out';
          const liveServerDate = getServerSyncedDate(d, q.dataUpdatedAt, nowMs);
          const { dateText: localDateText, timeText: localTimeText } = formatLocalDateTime(liveServerDate);
          const assigned = d.assignedWorkLocation;
          const effectiveConfirmMode = confirmKind === 'in' ? mode : (r?.mode || 'Office');
          const requiresGeofence = effectiveConfirmMode === 'Office' && !!assigned && assigned.active !== false;
          const previewLocation =
            gpsResult && (gpsResult.status === 'ok' || gpsResult.status === 'poor_accuracy') ? gpsResult.location : null;
          const previewDistance =
            previewLocation && assigned && assigned.active !== false
              ? clientHaversineMeters(previewLocation.latitude, previewLocation.longitude, assigned.latitude, assigned.longitude)
              : null;
          const withinRadius = previewDistance !== null && assigned ? previewDistance <= assigned.radiusMeters : null;
          const confirmBlockedByGps =
            gpsBusy || (requiresGeofence && (!gpsResult || gpsResult.status !== 'ok'));

          return (
            <>
              <p className="muted sm">
                {fdate(d.date)} · current time {localTimeText}
              </p>

              {assigned && (
                <div className="punch-loc-bar sm">
                  <MapPinIcon size={14} />
                  <span>
                    Assigned office: <b>{assigned.name}</b> ({assigned.radiusMeters}m radius)
                    {assigned.active === false ? ' · Inactive' : ''}
                  </span>
                </div>
              )}

              {showTimer && (
                <div className={`punch-timer ${workStatus === 'Working' ? 'is-live' : ''}`}>
                  <div className="punch-timer-head">
                    <span className="punch-timer-label">
                      <ClockIcon size={14} />
                      <span>{workStatus === 'Working' ? 'Working hours (live)' : 'Total working hours'}</span>
                    </span>
                    {workStatus === 'Checked Out' && r?.status && <Pill>{r.status}</Pill>}
                  </div>
                  <div className="punch-timer-val mono" aria-live={workStatus === 'Working' ? 'off' : 'polite'}>
                    {formatHMS(elapsedSeconds)}
                  </div>
                  <div className="punch-timer-sub sm muted">
                    {formatDurationHuman(elapsedSeconds)} total
                    {r?.mode ? ` · ${r.mode}` : ''}
                  </div>
                </div>
              )}

              {r && (r.inAt || r.inTime || r.outAt || r.outTime) ? (
                <div className="punch-recorded">
                  <p className="sm">
                    Check in <b>{formatLocalTime(r.inAt, r.inTime)}</b>
                    {' · '}
                    Check out <b>{formatLocalTime(r.outAt, r.outTime)}</b>
                    {r.mode ? ` · ${r.mode}` : ''}
                  </p>
                  {r.gpsStatus && (
                    <div className="row sm">
                      <Pill>{r.gpsStatus}</Pill>
                      {typeof r.distanceMeters === 'number' && (
                        <span className="muted">{r.distanceMeters}m from office</span>
                      )}
                      {typeof r.gpsAccuracyMeters === 'number' && (
                        <span className="muted">±{Math.round(r.gpsAccuracyMeters)}m accuracy</span>
                      )}
                      {(r.inLocation?.latitude != null || r.outLocation?.latitude != null) && (
                        <button type="button" className="link sm" onClick={() => setShowLocDetail(true)}>
                          Location details
                        </button>
                      )}
                    </div>
                  )}
                  {r.exceptionReason && <p className="sm warn-text">{r.exceptionReason}</p>}
                </div>
              ) : (
                <div className="inline">
                  <label htmlFor="mode">Work mode</label>
                  <select id="mode" value={mode} onChange={(e) => setMode(e.target.value)} disabled={busy}>
                    <option>Office</option>
                    <option>WFH</option>
                    <option>Client site</option>
                  </select>
                </div>
              )}

              <div className="row">
                {workStatus === 'Not Checked In' && !r && (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy}
                    onClick={() => openConfirm('in')}
                  >
                    Check in
                  </button>
                )}
                {workStatus === 'Working' && (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy}
                    onClick={() => openConfirm('out')}
                  >
                    Check out
                  </button>
                )}
                {workStatus === 'Checked Out' && (
                  <span className="muted sm">Done for today.</span>
                )}
              </div>

              {err && !confirmKind && (
                <div className="form-err" role="alert">
                  {err}
                </div>
              )}

              {confirmKind && (
                <Modal
                  title={confirmKind === 'in' ? 'Confirm Check In' : 'Confirm Check Out'}
                  onClose={closeConfirm}
                >
                  <p className="punch-confirm-msg">
                    {confirmKind === 'in'
                      ? 'Are you sure you want to check in now? Your working-hours timer will start immediately after confirmation.'
                      : 'Are you sure you want to check out now? Your working-hours timer will stop, and your total working hours will be calculated.'}
                  </p>

                  <div className="punch-confirm-meta">
                    <div className="punch-confirm-row">
                      <span>Date &amp; time</span>
                      <b className="mono">{localDateText} · {localTimeText}</b>
                    </div>
                    {confirmKind === 'in' ? (
                      <div className="punch-confirm-row">
                        <span>Work mode</span>
                        <b>{mode}</b>
                      </div>
                    ) : (
                      <>
                        <div className="punch-confirm-row">
                          <span>Checked in at</span>
                          <b className="mono">{formatLocalTime(r?.inAt, r?.inTime)}</b>
                        </div>
                        <div className="punch-confirm-row">
                          <span>Elapsed working hours</span>
                          <b className="mono">{formatHMS(elapsedSeconds)} ({formatDurationHuman(elapsedSeconds)})</b>
                        </div>
                      </>
                    )}
                    {assigned && (
                      <div className="punch-confirm-row">
                        <span>Assigned office</span>
                        <b>{assigned.name} ({assigned.radiusMeters}m radius)</b>
                      </div>
                    )}
                  </div>

                  <div className="punch-gps-box">
                    <div className="punch-gps-head">
                      <span className="row sm">
                        <CrosshairIcon size={14} />
                        <b>GPS verification</b>
                      </span>
                      <button type="button" className="btn sm" onClick={() => void acquireGps()} disabled={gpsBusy || busy}>
                        {gpsBusy ? 'Locating…' : 'Retry GPS'}
                      </button>
                    </div>

                    {gpsBusy && (
                      <div className="loading" style={{ padding: '4px 0' }} role="status">
                        <span className="spin" aria-hidden /> Acquiring device GPS coordinates…
                      </div>
                    )}

                    {!gpsBusy && gpsResult && gpsResult.status === 'ok' && (
                      <div className="punch-gps-ok sm">
                        <div className="punch-confirm-row">
                          <span>Coordinates</span>
                          <b className="mono">{formatCoords(gpsResult.location.latitude, gpsResult.location.longitude)}</b>
                        </div>
                        <div className="punch-confirm-row">
                          <span>GPS accuracy</span>
                          <b>±{gpsResult.location.accuracyMeters}m</b>
                        </div>
                        {previewDistance !== null && assigned && (
                          <div className="punch-confirm-row">
                            <span>Distance from {assigned.name}</span>
                            <b>
                              {previewDistance}m{' '}
                              <Pill kind={withinRadius ? 'good' : 'warn'}>
                                {withinRadius ? 'Within geofence' : 'Outside radius (HR review)'}
                              </Pill>
                            </b>
                          </div>
                        )}
                        {withinRadius === false && effectiveConfirmMode === 'Office' && (
                          <p className="warn-text sm">
                            You are outside the {assigned?.radiusMeters}m office geofence. Your attendance will still be recorded and flagged for HR review.
                          </p>
                        )}
                      </div>
                    )}

                    {!gpsBusy && gpsResult && gpsResult.status !== 'ok' && (
                      <div className="alert bad" role="alert">
                        <b>
                          {gpsResult.status === 'denied'
                            ? 'Location permission denied'
                            : gpsResult.status === 'poor_accuracy'
                              ? 'Poor GPS accuracy'
                              : 'GPS location unavailable'}
                        </b>
                        <span className="sm">{gpsResult.message}</span>
                        {!requiresGeofence && (
                          <span className="sm muted">
                            Note: Your {effectiveConfirmMode} check-{confirmKind} can proceed without geofence verification.
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {modalErr && (
                    <div className="form-err" role="alert">
                      {modalErr}
                    </div>
                  )}

                  <div className="dlg-actions">
                    <button type="button" className="btn" onClick={closeConfirm} disabled={busy}>
                      No, Cancel
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={handleConfirm}
                      disabled={busy || confirmBlockedByGps}
                    >
                      {busy
                        ? (confirmKind === 'in' ? 'Checking in…' : 'Checking out…')
                        : (confirmKind === 'in' ? 'Yes, Check In' : 'Yes, Check Out')}
                    </button>
                  </div>
                </Modal>
              )}

              {showLocDetail && r && (
                <AttendanceLocationModal
                  record={{ ...r, date: d.date }}
                  onClose={() => setShowLocDetail(false)}
                />
              )}
            </>
          );
        }}
      </Async>
    </Card>
  );
}
