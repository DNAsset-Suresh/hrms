export const GPS_STATUSES = ['Verified', 'Outside Radius', 'Flagged', 'Unavailable', 'Not Required'] as const;
export type GpsVerificationStatus = (typeof GPS_STATUSES)[number];

export type GpsCoordinatesInput = {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
};

export type AssignedWorkLocation = {
  _id?: unknown;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  active?: boolean;
};

export type GeofenceEvaluation = {
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  distanceMeters: number | null;
  verificationStatus: GpsVerificationStatus;
  exceptionReason: string;
  needsReview: boolean;
};

const EARTH_RADIUS_METERS = 6371000;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/** Validates finite geographic coordinates and non-negative accuracy. */
export function isValidCoordinate(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

/**
 * Computes great-circle distance in metres between two WGS-84 coordinates using
 * the Haversine formula.
 */
export function haversineDistanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  if (!isValidCoordinate(lat1, lon1) || !isValidCoordinate(lat2, lon2)) {
    throw new Error('Invalid coordinates for distance calculation.');
  }
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_METERS * c);
}

/**
 * Evaluates a single punch's GPS coordinates against the employee's work mode
 * and assigned WorkLocation without ever discarding captured coordinates.
 */
export function evaluateGeofence(params: {
  mode: 'Office' | 'WFH' | 'Client site';
  location?: GpsCoordinatesInput | null;
  workLocation?: AssignedWorkLocation | null;
  maxAccuracyMeters?: number;
}): GeofenceEvaluation {
  const { mode, location, workLocation, maxAccuracyMeters = 150 } = params;

  if (!location) {
    if (mode !== 'Office') {
      return {
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        distanceMeters: null,
        verificationStatus: 'Not Required',
        exceptionReason: '',
        needsReview: false,
      };
    }
    if (workLocation && workLocation.active !== false) {
      return {
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        distanceMeters: null,
        verificationStatus: 'Unavailable',
        exceptionReason: 'GPS location was not captured during check-in/out.',
        needsReview: true,
      };
    }
    return {
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      distanceMeters: null,
      verificationStatus: 'Unavailable',
      exceptionReason: 'No GPS coordinates captured and no active work location assigned.',
      needsReview: false,
    };
  }

  const { latitude, longitude, accuracyMeters } = location;

  if (mode !== 'Office') {
    const dist =
      workLocation && workLocation.active !== false
        ? haversineDistanceMeters(latitude, longitude, workLocation.latitude, workLocation.longitude)
        : null;
    if (accuracyMeters > maxAccuracyMeters) {
      return {
        latitude,
        longitude,
        accuracyMeters,
        distanceMeters: dist,
        verificationStatus: 'Flagged',
        exceptionReason: `Poor GPS accuracy (±${Math.round(accuracyMeters)}m exceeds ${maxAccuracyMeters}m limit).`,
        needsReview: true,
      };
    }
    return {
      latitude,
      longitude,
      accuracyMeters,
      distanceMeters: dist,
      verificationStatus: 'Not Required',
      exceptionReason: '',
      needsReview: false,
    };
  }

  if (!workLocation || workLocation.active === false) {
    return {
      latitude,
      longitude,
      accuracyMeters,
      distanceMeters: null,
      verificationStatus: 'Flagged',
      exceptionReason: workLocation
        ? `Assigned work location "${workLocation.name}" is inactive.`
        : 'No work location assigned to employee for office geofencing.',
      needsReview: true,
    };
  }

  const distanceMeters = haversineDistanceMeters(latitude, longitude, workLocation.latitude, workLocation.longitude);

  if (accuracyMeters > maxAccuracyMeters) {
    return {
      latitude,
      longitude,
      accuracyMeters,
      distanceMeters,
      verificationStatus: 'Flagged',
      exceptionReason: `Poor GPS accuracy (±${Math.round(accuracyMeters)}m exceeds ${maxAccuracyMeters}m limit; ${distanceMeters}m from ${workLocation.name}).`,
      needsReview: true,
    };
  }

  if (distanceMeters > workLocation.radiusMeters) {
    return {
      latitude,
      longitude,
      accuracyMeters,
      distanceMeters,
      verificationStatus: 'Outside Radius',
      exceptionReason: `Outside assigned work location "${workLocation.name}" (${distanceMeters}m away; allowed radius ${workLocation.radiusMeters}m).`,
      needsReview: true,
    };
  }

  return {
    latitude,
    longitude,
    accuracyMeters,
    distanceMeters,
    verificationStatus: 'Verified',
    exceptionReason: '',
    needsReview: false,
  };
}

/** Combines punch-in and punch-out GPS statuses into a single day-level summary. */
export function summarizeAttendanceGps(
  inEval?: { verificationStatus?: string; distanceMeters?: number | null; accuracyMeters?: number | null; exceptionReason?: string } | null,
  outEval?: { verificationStatus?: string; distanceMeters?: number | null; accuracyMeters?: number | null; exceptionReason?: string } | null,
): {
  gpsStatus: GpsVerificationStatus;
  distanceMeters: number | null;
  gpsAccuracyMeters: number | null;
  exceptionReason: string;
  needsReview: boolean;
} {
  const pts = [inEval, outEval].filter(Boolean) as NonNullable<typeof inEval>[];
  if (!pts.length) {
    return { gpsStatus: 'Unavailable', distanceMeters: null, gpsAccuracyMeters: null, exceptionReason: '', needsReview: false };
  }

  const statuses = pts.map((p) => p.verificationStatus as GpsVerificationStatus);
  let gpsStatus: GpsVerificationStatus = 'Not Required';
  if (statuses.includes('Outside Radius')) gpsStatus = 'Outside Radius';
  else if (statuses.includes('Flagged')) gpsStatus = 'Flagged';
  else if (statuses.includes('Unavailable')) gpsStatus = 'Unavailable';
  else if (statuses.includes('Verified')) gpsStatus = 'Verified';

  const distances = pts.map((p) => p.distanceMeters).filter((v): v is number => typeof v === 'number');
  const accuracies = pts.map((p) => p.accuracyMeters).filter((v): v is number => typeof v === 'number');
  const reasons = [
    inEval?.exceptionReason ? `Check-in: ${inEval.exceptionReason}` : '',
    outEval?.exceptionReason ? `Check-out: ${outEval.exceptionReason}` : '',
  ].filter(Boolean);

  return {
    gpsStatus,
    distanceMeters: distances.length ? Math.max(...distances) : null,
    gpsAccuracyMeters: accuracies.length ? Math.max(...accuracies) : null,
    exceptionReason: reasons.join(' | '),
    needsReview: gpsStatus === 'Outside Radius' || gpsStatus === 'Flagged' || (gpsStatus === 'Unavailable' && reasons.length > 0),
  };
}
