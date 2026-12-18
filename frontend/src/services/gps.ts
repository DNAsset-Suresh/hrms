export type GpsCoords = {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
};

export type GpsCaptureResult =
  | { status: 'ok'; location: GpsCoords }
  | { status: 'poor_accuracy'; location: GpsCoords; message: string }
  | { status: 'denied' | 'unavailable' | 'unsupported'; message: string };

const EARTH_RADIUS_METERS = 6371000;

function toRad(deg: number) {
  return (deg * Math.PI) / 180;
}

/** Great-circle Haversine distance in metres for UI preview and map rendering. */
export function clientHaversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return Math.round(EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export function formatCoords(lat?: number | null, lng?: number | null) {
  if (typeof lat !== 'number' || typeof lng !== 'number') return '—';
  return `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
}

export function externalMapUrl(lat: number, lng: number) {
  return `https://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lng.toFixed(6)}#map=17/${lat.toFixed(6)}/${lng.toFixed(6)}`;
}

/**
 * One-shot browser GPS request used strictly when the user punches in/out or picks
 * an office coordinate. Never runs background/continuous tracking.
 */
export function captureGpsPosition(maxAccuracyMeters = 150): Promise<GpsCaptureResult> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return Promise.resolve({
      status: 'unsupported',
      message: 'Geolocation is not supported in this browser or requires a secure HTTPS context.',
    });
  }

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const latitude = Number(pos.coords.latitude.toFixed(6));
        const longitude = Number(pos.coords.longitude.toFixed(6));
        const accuracyMeters = Math.round(pos.coords.accuracy || 0);
        const location: GpsCoords = { latitude, longitude, accuracyMeters: Math.max(1, accuracyMeters) };

        if (accuracyMeters > maxAccuracyMeters) {
          resolve({
            status: 'poor_accuracy',
            location,
            message: `Poor GPS accuracy (±${accuracyMeters}m exceeds the ${maxAccuracyMeters}m threshold). Move near a window or outdoors and retry GPS.`,
          });
          return;
        }
        resolve({ status: 'ok', location });
      },
      (err) => {
        if (err.code === 1) {
          resolve({
            status: 'denied',
            message: 'Location permission denied. Allow location access in your browser site settings and click Retry GPS.',
          });
        } else {
          resolve({
            status: 'unavailable',
            message:
              err.code === 3
                ? 'GPS request timed out. Ensure device location services are enabled and click Retry GPS.'
                : 'GPS location is currently unavailable on this device. Enable location services and retry.',
          });
        }
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  });
}
