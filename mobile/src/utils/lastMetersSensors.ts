/** Where the phone was and which way it pointed, for the photo and now. */
export interface LastMetersSensors {
  photoCapturedAt: number;
  positionTimestamp: number;
  headingTimestamp: number;
  headingReference: "true" | "magnetic" | "unknown";
  latestPosition: { lat: number; lng: number; accuracy: number; timestamp: number };
  latestHeading: number;
  latestHeadingTimestamp: number;
  latestHeadingReference: "true" | "magnetic" | "unknown";
  /** Expo's compass accuracy, 0 to 3. Only saved with the Trial. */
  latestHeadingAccuracyLevel?: number | null;
}

const PHOTO_MAX_AGE_MS = 60_000;
const HEADING_MAX_AGE_MS = 15_000;
/** The compass reading belongs to the photo when it was taken this close to it. */
const HEADING_TO_PHOTO_MS = 5_000;
const CLOCK_SKEW_MS = 2_000;
const STANDING_STILL_METERS = 5;

export function validPoint(point: { lat: number; lng: number }): boolean {
  return Number.isFinite(point?.lat) && Math.abs(point.lat) <= 90 &&
    Number.isFinite(point?.lng) && Math.abs(point.lng) <= 180;
}

function distanceBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const isHeading = (degrees: number | undefined): degrees is number => degrees !== undefined && degrees >= 0 && degrees < 360;
const isFresh = (time: number, maxAge: number, at: number) => time <= at + CLOCK_SKEW_MS && at - time <= maxAge;

/**
 * How far right the phone has turned since the photo, or undefined when that
 * cannot be told: a reading is missing or old, or the user has walked on. Both
 * readings come from one compass, so an error they share cancels out.
 */
export function turnedSincePhoto(
  sensors: LastMetersSensors | undefined,
  position: { lat: number; lng: number },
  heading: number | undefined,
  accuracy: number | undefined,
  requestedAt: number,
  now = Date.now(),
): number | undefined {
  if (!sensors || !isHeading(heading) || !isHeading(sensors.latestHeading) || sensors.headingReference !== sensors.latestHeadingReference ||
      !isFresh(sensors.photoCapturedAt, PHOTO_MAX_AGE_MS, requestedAt) ||
      !(Math.abs(sensors.photoCapturedAt - sensors.headingTimestamp) <= HEADING_TO_PHOTO_MS) ||
      !isFresh(sensors.latestHeadingTimestamp, HEADING_MAX_AGE_MS, now)) return undefined;
  const { latestPosition } = sensors;
  const known = (meters: number | undefined) => (meters !== undefined && meters >= 0 ? meters : undefined);
  const before = known(accuracy) ?? 0;
  // GPS jumps about by as much as it says it may be off.
  const jitter = Math.hypot(before, known(latestPosition.accuracy) ?? before);
  if (validPoint(latestPosition) && distanceBetween(position, latestPosition) > Math.max(STANDING_STILL_METERS, jitter)) return undefined;
  return ((sensors.latestHeading - heading + 540) % 360) - 180;
}
