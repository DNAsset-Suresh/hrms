import { useRef, useState, type MouseEvent } from 'react';
import { CrosshairIcon, MapPinIcon } from './Icons';
import { captureGpsPosition, externalMapUrl, formatCoords } from '../services/gps';

export type MapMarker = {
  label: string;
  latitude: number;
  longitude: number;
  tone?: 'good' | 'warn' | 'bad' | 'info';
};

const TILE_SIZE = 256;
const MAP_TILES_ENABLED = import.meta.env.VITE_ENABLE_MAP_TILES !== 'false';

function clampLat(lat: number) {
  return Math.max(-85.05, Math.min(85.05, lat));
}

function latLngToWorld(lat: number, lng: number, zoom: number) {
  const n = Math.pow(2, zoom);
  const x = ((lng + 180) / 360) * n * TILE_SIZE;
  const rad = (clampLat(lat) * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n * TILE_SIZE;
  return { x, y };
}

function worldToLatLng(x: number, y: number, zoom: number) {
  const n = Math.pow(2, zoom);
  const lng = (x / (n * TILE_SIZE)) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / (n * TILE_SIZE))));
  const lat = (latRad * 180) / Math.PI;
  return {
    latitude: Number(Math.max(-90, Math.min(90, lat)).toFixed(6)),
    longitude: Number((((lng + 540) % 360) - 180).toFixed(6)),
  };
}

export function LocationMap({
  latitude,
  longitude,
  radiusMeters = 150,
  onChange,
  markers = [],
  height = 250,
  label = 'Office geofence',
}: {
  latitude: number;
  longitude: number;
  radiusMeters?: number;
  onChange?: (lat: number, lng: number) => void;
  markers?: MapMarker[];
  height?: number;
  label?: string;
}) {
  const [zoom, setZoom] = useState(16);
  const [tilesFailed, setTilesFailed] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [gpsMsg, setGpsMsg] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);

  const safeLat = Number.isFinite(latitude) ? latitude : 12.971599;
  const safeLng = Number.isFinite(longitude) ? longitude : 77.594563;
  const centerWorld = latLngToWorld(safeLat, safeLng, zoom);
  const centerTileX = Math.floor(centerWorld.x / TILE_SIZE);
  const centerTileY = Math.floor(centerWorld.y / TILE_SIZE);
  const offsetX = centerWorld.x - centerTileX * TILE_SIZE;
  const offsetY = centerWorld.y - centerTileY * TILE_SIZE;

  const metersPerPixel = (156543.03392 * Math.cos((clampLat(safeLat) * Math.PI) / 180)) / Math.pow(2, zoom);
  const radiusPx = Math.max(12, Math.min(height * 0.9, radiusMeters / Math.max(0.05, metersPerPixel)));

  const maxTileIdx = Math.pow(2, zoom);
  const tileOffsets = [-1, 0, 1];

  const handleMapClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!onChange || !boxRef.current) return;
    const rect = boxRef.current.getBoundingClientRect();
    const dx = e.clientX - rect.left - rect.width / 2;
    const dy = e.clientY - rect.top - rect.height / 2;
    const picked = worldToLatLng(centerWorld.x + dx, centerWorld.y + dy, zoom);
    setGpsMsg('');
    onChange(picked.latitude, picked.longitude);
  };

  const handleLocate = async () => {
    if (!onChange || gpsBusy) return;
    setGpsBusy(true);
    setGpsMsg('');
    const res = await captureGpsPosition(2000);
    setGpsBusy(false);
    if (res.status === 'ok' || res.status === 'poor_accuracy') {
      onChange(res.location.latitude, res.location.longitude);
      setGpsMsg(`Centered using device GPS (±${res.location.accuracyMeters}m).`);
    } else {
      setGpsMsg(res.message);
    }
  };

  return (
    <div className="loc-map-wrap">
      <div className="loc-map-bar">
        <span className="sm muted mono">
          {label}: {formatCoords(safeLat, safeLng)} · {radiusMeters}m radius
        </span>
        <div className="row">
          {onChange && (
            <button type="button" className="btn sm" onClick={handleLocate} disabled={gpsBusy}>
              <CrosshairIcon size={14} />
              <span>{gpsBusy ? 'Locating…' : 'Use my GPS'}</span>
            </button>
          )}
          <button type="button" className="btn sm" onClick={() => setZoom((z) => Math.min(18, z + 1))} aria-label="Zoom in">+</button>
          <button type="button" className="btn sm" onClick={() => setZoom((z) => Math.max(11, z - 1))} aria-label="Zoom out">−</button>
          <a className="btn sm ghost" href={externalMapUrl(safeLat, safeLng)} target="_blank" rel="noopener noreferrer">
            Open map ↗
          </a>
        </div>
      </div>

      <div
        ref={boxRef}
        className={`loc-map-canvas ${onChange ? 'is-editable' : ''} ${tilesFailed || !MAP_TILES_ENABLED ? 'is-grid' : ''}`}
        style={{ height }}
        onClick={handleMapClick}
        role={onChange ? 'button' : 'img'}
        tabIndex={onChange ? 0 : undefined}
        aria-label={onChange ? 'Interactive coordinate picker map. Click to set office coordinates.' : `Map showing ${label}`}
      >
        {MAP_TILES_ENABLED && !tilesFailed && (
          <div className="loc-map-tiles" aria-hidden="true">
            {tileOffsets.map((dy) =>
              tileOffsets.map((dx) => {
                const tx = (((centerTileX + dx) % maxTileIdx) + maxTileIdx) % maxTileIdx;
                const ty = centerTileY + dy;
                if (ty < 0 || ty >= maxTileIdx) return null;
                return (
                  <img
                    key={`${zoom}-${tx}-${ty}`}
                    src={`https://tile.openstreetmap.org/${zoom}/${tx}/${ty}.png`}
                    alt=""
                    draggable={false}
                    onError={() => setTilesFailed(true)}
                    style={{
                      left: `calc(50% + ${dx * TILE_SIZE - offsetX}px)`,
                      top: `calc(50% + ${dy * TILE_SIZE - offsetY}px)`,
                      width: TILE_SIZE,
                      height: TILE_SIZE,
                    }}
                  />
                );
              }),
            )}
          </div>
        )}

        <div
          className="loc-map-radius"
          style={{ width: radiusPx * 2, height: radiusPx * 2 }}
          aria-hidden="true"
        />

        <div className="loc-map-center" title={`${label} (${formatCoords(safeLat, safeLng)})`}>
          <MapPinIcon size={20} />
        </div>

        {markers.map((m, idx) => {
          const mw = latLngToWorld(m.latitude, m.longitude, zoom);
          const dx = mw.x - centerWorld.x;
          const dy = mw.y - centerWorld.y;
          return (
            <div
              key={`${m.label}-${idx}`}
              className={`loc-map-marker ${m.tone || 'info'}`}
              style={{ left: `calc(50% + ${dx}px)`, top: `calc(50% + ${dy}px)` }}
              title={`${m.label}: ${formatCoords(m.latitude, m.longitude)}`}
            >
              <span className="loc-map-dot" />
              <span className="loc-map-tag">{m.label}</span>
            </div>
          );
        })}

        {onChange && <span className="loc-map-hint">Click map to move pin</span>}
      </div>

      {gpsMsg && <div className="sm muted">{gpsMsg}</div>}
    </div>
  );
}
