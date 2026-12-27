import { KV, Modal, Pill } from '../../components/ui';
import { LocationMap, type MapMarker } from '../../components/LocationMap';
import type { AttendanceRecordOut } from '../../services/api/time';
import { fdate, fdt } from '../../services/format';
import { externalMapUrl, formatCoords } from '../../services/gps';

export type GpsAttendanceDetail = AttendanceRecordOut;

export function AttendanceLocationModal({
  record,
  onClose,
}: {
  readonly record: AttendanceRecordOut;
  readonly onClose: () => void;
}) {
  const lat = record.check_in_lat !== null ? Number(record.check_in_lat) : null;
  const lng = record.check_in_lng !== null ? Number(record.check_in_lng) : null;
  const hasCoords = lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng);

  const markers: MapMarker[] = hasCoords
    ? [{ label: 'Check-In', latitude: lat, longitude: lng, tone: 'good' }]
    : [];

  return (
    <Modal title={`Attendance Record · ${fdate(record.work_date)}`} onClose={onClose} wide>
      <div className="stack">
        <KV
          rows={[
            ['Work Date', fdate(record.work_date)],
            ['Source', <Pill key="src">{record.source}</Pill>],
            ['Day Status', <Pill key="st">{record.day_status}</Pill>],
            ['Check-In Time', record.check_in_at ? fdt(record.check_in_at) : '—'],
            ['Check-Out Time', record.check_out_at ? fdt(record.check_out_at) : '—'],
            [
              'Coordinates',
              hasCoords ? (
                <a className="mono" href={externalMapUrl(lat, lng)} target="_blank" rel="noopener noreferrer">
                  {formatCoords(lat, lng)} ↗
                </a>
              ) : (
                'Not captured'
              ),
            ],
          ]}
        />

        {hasCoords && (
          <LocationMap
            latitude={lat}
            longitude={lng}
            radiusMeters={150}
            markers={markers}
            height={220}
            label="Captured punch coordinates"
          />
        )}
      </div>

      <div className="dlg-actions">
        <button type="button" className="btn primary" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
