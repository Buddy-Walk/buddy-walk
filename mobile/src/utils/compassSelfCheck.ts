/**
 * Compass self-check for the Last Meters photo. Log-only.
 *
 * At capture the app checks its compass against sensor physics and sends the
 * result in the request's `sensors`, so each Trial records whether the compass
 * looked trustworthy when the photo was taken. Nothing the user hears or sees
 * depends on it: no gate, threshold or guidance reads it.
 *
 * Device frame on iOS and Android: x right, y towards the top of the screen,
 * z out of the screen. The back camera looks along -z. Gravity vectors here
 * point down, as expo-sensors' DeviceMotion reports them on both platforms.
 */

export type Vec3 = { x: number; y: number; z: number };
export type CompassSelfCheckPlatform = "ios" | "android";
export type CompassSelfCheckVerdict = "ok" | "suspect" | "disturbed" | "unavailable";
type CheckStatus = "ok" | "suspect" | "disturbed";

/** Bump when a field's meaning changes, so older Trials stay readable. */
export const COMPASS_SELF_CHECK_VERSION = 1;

/**
 * Initial limits, set before any Trial carried a self-check. They only label
 * the log; change them once Trials show where compass faults sit. Each record
 * carries the limits it was judged by.
 */
export const COMPASS_SELF_CHECK_LIMITS = {
  /** Field strength this far from a reference, as a fraction, is suspect... */
  fieldStrengthSuspect: 0.08,
  /** ...and this far is disturbed. */
  fieldStrengthDisturbed: 0.15,
  /** Dip this many degrees from a reference is disturbed. */
  dipDegrees: 5,
  /** The gyro is judged only when it turned at least this many degrees... */
  gyroMinTurnDegrees: 10,
  /** ...and then a compass turn this far from the gyro's is disturbed. */
  gyroMismatchDegrees: 15,
  /** The camera's heading this far from the heading the app sends is suspect. */
  cameraAxisDegrees: 20,
} as const;

/** Windows, in milliseconds before capture. */
export const COMPASS_SELF_CHECK_WINDOWS = {
  /** Field strength, dip and camera axis: the samples of the last second. */
  fieldMs: 1_000,
  /** Gyro against compass: the last 3 seconds. */
  gyroMs: 3_000,
  /** The baseline needs this much history before the last second. */
  baselineMinSpanMs: 3_000,
} as const;

/** One baseline sample per 250 ms, for the last 10 minutes at most. */
const BASELINE_EVERY_MS = 250;
const BASELINE_MAX_SAMPLES = 2_400;
/** Gravity older than this is not paired with a magnetometer sample. */
const GRAVITY_MAX_AGE_MS = 250;
/** A longer gap between gyro samples leaves the gyro check unavailable. */
const GYRO_MAX_GAP_MS = 500;
/** The compass must cover at least this much of the gyro window. */
const COMPASS_MIN_SPAN_MS = 1_000;
/** An axis this close to vertical has no meaningful heading. */
const VERTICAL_AXIS_COS = Math.cos((15 * Math.PI) / 180);
/** Weaker samples are not a real field: an uncalibrated magnetometer can report zeros. */
const MIN_FIELD_MICROTESLA = 1;
/** Samples older than these are dropped as new ones arrive. */
const FIELD_KEEP_MS = COMPASS_SELF_CHECK_WINDOWS.fieldMs + 1_000;
const MOTION_KEEP_MS = COMPASS_SELF_CHECK_WINDOWS.gyroMs + 1_000;

export const CAMERA_AXIS: Vec3 = { x: 0, y: 0, z: -1 };
export const TOP_EDGE_AXIS: Vec3 = { x: 0, y: 1, z: 0 };

const RAD = Math.PI / 180;

const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const length = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
const scale = (a: Vec3, k: number): Vec3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const isNumber = (value: number | null): value is number => value !== null && Number.isFinite(value);

function unit(a: Vec3): Vec3 | null {
  const size = length(a);
  return Number.isFinite(size) && size > 1e-9 ? scale(a, 1 / size) : null;
}

function finiteVector(value: unknown): Vec3 | null {
  const v = value as Partial<Vec3> | null | undefined;
  return v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)
    ? { x: v.x!, y: v.y!, z: v.z! }
    : null;
}

export function wrap360(degrees: number): number {
  return ((degrees % 360) + 360) % 360;
}

/** Wraps to (-180, 180]. */
export function wrap180(degrees: number): number {
  const wrapped = wrap360(degrees);
  return wrapped > 180 ? wrapped - 360 : wrapped;
}

/** Shortest arc between two headings, 0–180. */
export function angularDifference(a: number, b: number): number {
  return Math.abs(wrap180(a - b));
}

export function median(values: readonly number[]): number | null {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function medianVector(vectors: readonly Vec3[]): Vec3 | null {
  if (!vectors.length) return null;
  return {
    x: median(vectors.map(v => v.x))!,
    y: median(vectors.map(v => v.y))!,
    z: median(vectors.map(v => v.z))!,
  };
}

export function circularMeanDegrees(values: readonly number[]): number | null {
  let sin = 0;
  let cos = 0;
  for (const value of values) {
    sin += Math.sin(value * RAD);
    cos += Math.cos(value * RAD);
  }
  // Headings spread evenly around the circle have no mean.
  if (!values.length || Math.hypot(sin, cos) < 1e-6 * values.length) return null;
  return wrap360(Math.atan2(sin, cos) / RAD);
}

/** Field strength |m|, in the magnetometer's µT. */
export function fieldStrength(field: Vec3): number {
  return length(field);
}

/** Dip (inclination): the field's angle below the horizontal, asin((m·D)/|m|). Positive downward. */
export function dipDegrees(field: Vec3, gravity: Vec3): number | null {
  const down = unit(gravity);
  const strength = length(field);
  if (!down || !(strength > 0)) return null;
  return Math.asin(clamp(dot(field, down) / strength, -1, 1)) / RAD;
}

/**
 * Magnetic heading of a device axis: clockwise from magnetic north to the
 * axis's horizontal direction. E = normalize(D × m), N = E × D,
 * heading = atan2(axis·E, axis·N). Null when the axis is within 15° of
 * vertical, or the field has almost no horizontal part.
 */
export function axisHeadingDegrees(axis: Vec3, field: Vec3, gravity: Vec3): number | null {
  const down = unit(gravity);
  const direction = unit(axis);
  if (!down || !direction || Math.abs(dot(direction, down)) > VERTICAL_AXIS_COS) return null;
  const horizontal = cross(down, field);
  const east = unit(horizontal);
  if (!east || length(horizontal) < 0.05 * length(field)) return null;
  const north = cross(east, down);
  return wrap360(Math.atan2(dot(direction, east), dot(direction, north)) / RAD);
}

/** The back camera's elevation: 0 held upright, -90 looking straight down. */
export function cameraPitchDegrees(gravity: Vec3): number | null {
  const down = unit(gravity);
  return down ? Math.asin(clamp(-dot(CAMERA_AXIS, down), -1, 1)) / RAD : null;
}

/**
 * Rotation about the camera axis: 0 in portrait, 90 when the phone is turned
 * clockwise as the user sees the screen. Null when the camera points almost
 * straight up or down.
 */
export function cameraRollDegrees(gravity: Vec3): number | null {
  const down = unit(gravity);
  if (!down || Math.hypot(down.x, down.y) < 0.1) return null;
  return Math.atan2(down.x, -down.y) / RAD;
}

/**
 * DeviceMotion's rotationRate as deg/s about the device x, y and z axes.
 * expo-sensors names the axes differently per platform: on iOS alpha is z,
 * beta y and gamma x; on Android alpha is x, beta y and gamma z.
 */
export function deviceRotationRate(
  platform: CompassSelfCheckPlatform,
  rate: { alpha: number; beta: number; gamma: number },
): Vec3 {
  return platform === "ios"
    ? { x: rate.gamma, y: rate.beta, z: rate.alpha }
    : { x: rate.alpha, y: rate.beta, z: rate.gamma };
}

/** What the self-check reads from an expo-sensors DeviceMotion event. */
export interface DeviceMotionSample {
  acceleration?: Vec3 | null;
  accelerationIncludingGravity?: Vec3 | null;
  rotationRate?: { alpha: number; beta: number; gamma: number; timestamp?: number } | null;
}

/**
 * Gravity alone, pointing down, in m/s²: accelerationIncludingGravity minus
 * acceleration. Uses accelerationIncludingGravity when acceleration is missing.
 */
export function gravityFromDeviceMotion(motion: DeviceMotionSample): Vec3 | null {
  const withGravity = finiteVector(motion.accelerationIncludingGravity);
  if (!withGravity) return null;
  const userAcceleration = finiteVector(motion.acceleration);
  const gravity = userAcceleration
    ? { x: withGravity.x - userAcceleration.x, y: withGravity.y - userAcceleration.y, z: withGravity.z - userAcceleration.z }
    : withGravity;
  return length(gravity) > 1 ? gravity : null;
}

/** Turn rate about the vertical, ω·D, in deg/s: positive turning right (heading increasing). */
export function yawRateDegreesPerSecond(rotationRate: Vec3, gravity: Vec3): number | null {
  const down = unit(gravity);
  return down ? dot(rotationRate, down) : null;
}

export interface YawRateSample {
  /** Milliseconds. */
  t: number;
  /** deg/s. */
  yawRate: number;
}

/**
 * Degrees turned between `from` and `to` (ms): the yaw rate is taken as
 * linear between samples, and held before the first and after the last.
 * Samples must be in time order.
 */
export function integrateYawDegrees(samples: readonly YawRateSample[], from: number, to: number): number {
  if (!samples.length || to <= from) return 0;
  let total = 0;
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (first.t > from) total += (first.yawRate * (Math.min(first.t, to) - from)) / 1000;
  for (let i = 0; i + 1 < samples.length; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const start = Math.max(a.t, from);
    const end = Math.min(b.t, to);
    if (end <= start) continue;
    const rateAt = (t: number) => a.yawRate + ((b.yawRate - a.yawRate) * (t - a.t)) / (b.t - a.t);
    total += ((rateAt(start) + rateAt(end)) / 2) * ((end - start) / 1000);
  }
  if (last.t < to) total += (last.yawRate * (to - Math.max(last.t, from))) / 1000;
  return total;
}

export interface CompassSample {
  /** Milliseconds. */
  t: number;
  magHeading: number;
  trueHeading: number;
}

/**
 * The compass's turn over [from, to]. Each sample holds until the next, as
 * the platforms only report a heading after it changes, so the turn runs from
 * the sample in force at `from` (or the first after it) to the one in force at
 * `to`. Also returns the range the held heading swept: its jitter when the
 * phone is still. Uses magnetic headings, which every sample has. Samples must
 * be in time order.
 */
export function compassTurn(
  samples: readonly CompassSample[],
  from: number,
  to: number,
): { turnDegrees: number; jitterDegrees: number; startedAt: number; samples: number } | null {
  const known = samples.filter(s => s.t <= to && Number.isFinite(s.magHeading));
  let startIndex = -1;
  for (let i = 0; i < known.length; i++) if (known[i].t <= from) startIndex = i;
  if (startIndex < 0 && known.length) startIndex = 0;
  if (startIndex < 0) return null;
  const startedAt = Math.max(from, known[startIndex].t);
  let turn = 0;
  let low = 0;
  let high = 0;
  for (let i = startIndex + 1; i < known.length; i++) {
    turn += wrap180(known[i].magHeading - known[i - 1].magHeading);
    low = Math.min(low, turn);
    high = Math.max(high, turn);
  }
  return { turnDegrees: turn, jitterDegrees: high - low, startedAt, samples: known.length - startIndex };
}

/**
 * IGRF-14 degree-1 (dipole) Gauss coefficients for 2025.0, in nT. A tilted
 * dipole is only an approximate field: it leaves out the rest of the Earth's
 * field, so its estimate is a few percent and degrees off in many places and
 * far more in some (20% or more over the South Atlantic). WMM would be closer
 * but needs its coefficient file; a dipole is enough to flag large anomalies.
 */
const DIPOLE_G10 = -29350.0;
const DIPOLE_G11 = -1410.3;
const DIPOLE_H11 = 4545.5;

/** Approximate field strength (µT) and dip (degrees) expected at a position, from a tilted dipole. */
export function dipoleFieldEstimate(position: { lat: number; lng: number }): {
  fieldStrengthMicroTesla: number;
  dipDegrees: number;
} | null {
  const { lat, lng } = position;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const b0 = Math.hypot(DIPOLE_G10, DIPOLE_G11, DIPOLE_H11);
  // Where the dipole axis meets the northern hemisphere.
  const poleColatitude = Math.acos(-DIPOLE_G10 / b0);
  const poleLongitude = Math.atan2(-DIPOLE_H11, -DIPOLE_G11);
  const sinMagneticLatitude =
    Math.sin(lat * RAD) * Math.cos(poleColatitude) +
    Math.cos(lat * RAD) * Math.sin(poleColatitude) * Math.cos(lng * RAD - poleLongitude);
  const magneticLatitude = Math.asin(clamp(sinMagneticLatitude, -1, 1));
  return {
    fieldStrengthMicroTesla: (b0 * Math.sqrt(1 + 3 * Math.sin(magneticLatitude) ** 2)) / 1000,
    dipDegrees: Math.atan2(2 * Math.sin(magneticLatitude), Math.cos(magneticLatitude)) / RAD,
  };
}

/** The self-check one Last Meters photo carries in its sensors. */
export interface CompassSelfCheck {
  version: typeof COMPASS_SELF_CHECK_VERSION;
  platform: CompassSelfCheckPlatform;
  /** The worst check that ran; `unavailable` when none could run. */
  verdict: CompassSelfCheckVerdict;
  /** Checks past a limit, as `<check>_suspect` or `<check>_disturbed`. */
  reasons: string[];
  /** Why checks could not run, or were not judged. */
  skipped: string[];
  limits: Record<keyof typeof COMPASS_SELF_CHECK_LIMITS, number>;
  /** expo-location's compass accuracy level at capture, as the app sends it. */
  headingAccuracyLevel: number | null;
  samples: {
    magnetometer: number;
    magnetometerWithGravity: number;
    gyro: number;
    compass: number;
    baseline: number;
    baselineSpanMs: number | null;
  };
  /** Median calibrated field over the last second, device frame, µT. */
  magneticFieldMicroTesla: Vec3 | null;
  /** Median gravity over the last second, device frame, m/s², pointing down. */
  gravityMetersPerSecondSquared: Vec3 | null;
  fieldStrength: {
    microTesla: number | null;
    baselineMicroTesla: number | null;
    /** microTesla / baselineMicroTesla - 1. */
    baselineDeviation: number | null;
    /** Dipole estimate at the photo's position. */
    modelMicroTesla: number | null;
    modelDeviation: number | null;
  };
  dip: {
    degrees: number | null;
    baselineDegrees: number | null;
    baselineDifference: number | null;
    modelDegrees: number | null;
    modelDifference: number | null;
  };
  gyro: {
    /** Span compared, ending at capture. */
    windowMs: number | null;
    /** Integrated ω·D: positive turning right. */
    yawDegrees: number | null;
    /** The compass's heading change over the same span. */
    compassTurnDegrees: number | null;
    /** Shortest arc between the two; set only when the gyro turned enough to judge. */
    mismatchDegrees: number | null;
    /** Range the compass heading swept in the span: its jitter when the phone was still. */
    compassJitterDegrees: number | null;
  };
  cameraAxis: {
    /** North reference of the headings below: the app heading's own. */
    reference: "true" | "magnetic";
    /** trueHeading - magHeading from expo-location. */
    declinationDegrees: number | null;
    /** Back camera (device -z) heading from the magnetometer and gravity. */
    cameraHeadingDegrees: number | null;
    /** Top edge (device +y) heading: what a flat phone's compass measures. */
    topEdgeHeadingDegrees: number | null;
    /** The heading the app sends with the photo. */
    appHeadingDegrees: number | null;
    /** Shortest arc from cameraHeadingDegrees to appHeadingDegrees. */
    differenceDegrees: number | null;
    pitchDegrees: number | null;
    rollDegrees: number | null;
  };
}

export interface CompassSelfCheckCapture {
  capturedAt: number;
  /** The heading the app sends with the photo, or null when it sends none. */
  appHeading: number | null;
  appHeadingReference: "true" | "magnetic" | "unknown";
  appHeadingAccuracyLevel: number | null;
  /** The photo's position, used only for the dipole estimate; the record never holds it. */
  position: { lat: number; lng: number } | null;
}

export interface CompassSelfCheckRecorder {
  /** A calibrated Magnetometer event, µT. */
  addMagneticField(field: Vec3, receivedAt: number): void;
  addDeviceMotion(motion: DeviceMotionSample, receivedAt: number): void;
  /** An expo-location heading event. */
  addHeading(heading: { magHeading: number; trueHeading: number }, receivedAt: number): void;
  /** Clears the magnetometer, gyro and baseline samples. Compass samples stay: the compass watch runs all the time. */
  resetSensors(): void;
  check(capture: CompassSelfCheckCapture): CompassSelfCheck;
}

/** Runs the self-check at capture. If it fails, the photo goes without one. */
export function checkCompassAtCapture(
  recorder: Pick<CompassSelfCheckRecorder, "check"> | null,
  capture: CompassSelfCheckCapture,
): CompassSelfCheck | null {
  if (!recorder) return null;
  try {
    return recorder.check(capture);
  } catch (e) {
    console.warn("Compass self-check failed:", e);
    return null;
  }
}

interface FieldSample {
  t: number;
  field: Vec3;
  gravity: Vec3 | null;
}

interface BaselineSample {
  t: number;
  strength: number;
  dip: number | null;
}

const round = (value: number | null, digits = 2) =>
  value === null || !Number.isFinite(value) ? null : Math.round(value * 10 ** digits) / 10 ** digits;
const roundVector = (v: Vec3 | null, digits: number): Vec3 | null =>
  v ? { x: round(v.x, digits)!, y: round(v.y, digits)!, z: round(v.z, digits)! } : null;

function fieldStrengthStatus(deviation: number): CheckStatus {
  const off = Math.abs(deviation);
  if (off > COMPASS_SELF_CHECK_LIMITS.fieldStrengthDisturbed) return "disturbed";
  return off > COMPASS_SELF_CHECK_LIMITS.fieldStrengthSuspect ? "suspect" : "ok";
}

/** A heading from more than half the samples, or null when the axis was near vertical. */
function meanAxisHeading(samples: readonly (FieldSample & { gravity: Vec3 })[], axis: Vec3): number | null {
  const headings = samples.map(s => axisHeadingDegrees(axis, s.field, s.gravity)).filter(isNumber);
  return headings.length * 2 > samples.length ? circularMeanDegrees(headings) : null;
}

/** True when gyro samples cover [from, to] with no gap longer than GYRO_MAX_GAP_MS. */
function gyroCovers(samples: readonly YawRateSample[], from: number, to: number): boolean {
  const times = samples.filter(s => s.t >= from && s.t <= to).map(s => s.t);
  if (times.length < 3) return false;
  const edges = [from, ...times, to];
  return edges.every((t, i) => i === 0 || t - edges[i - 1] <= GYRO_MAX_GAP_MS);
}

/**
 * Collects magnetometer, device-motion and compass samples while the Last
 * Meters camera is open, and runs the self-check at capture.
 */
export function createCompassSelfCheckRecorder(platform: CompassSelfCheckPlatform): CompassSelfCheckRecorder {
  let fields: FieldSample[] = [];
  let baseline: BaselineSample[] = [];
  let yawRates: YawRateSample[] = [];
  let compass: CompassSample[] = [];
  let gravity: { t: number; value: Vec3 } | null = null;
  let lastRateTimestamp: number | undefined;

  const recentGravity = (t: number) =>
    gravity && Math.abs(t - gravity.t) <= GRAVITY_MAX_AGE_MS ? gravity.value : null;

  return {
    addMagneticField(field, receivedAt) {
      const value = finiteVector(field);
      if (!value || !Number.isFinite(receivedAt) || length(value) < MIN_FIELD_MICROTESLA) return;
      const paired = recentGravity(receivedAt);
      fields.push({ t: receivedAt, field: value, gravity: paired });
      fields = fields.filter(s => s.t > receivedAt - FIELD_KEEP_MS);
      const previous = baseline[baseline.length - 1];
      if (!previous || receivedAt - previous.t >= BASELINE_EVERY_MS) {
        baseline.push({ t: receivedAt, strength: length(value), dip: paired ? dipDegrees(value, paired) : null });
        if (baseline.length > BASELINE_MAX_SAMPLES) baseline.shift();
      }
    },

    addDeviceMotion(motion, receivedAt) {
      if (!Number.isFinite(receivedAt)) return;
      const down = gravityFromDeviceMotion(motion);
      if (down) gravity = { t: receivedAt, value: down };
      const rate = motion.rotationRate;
      if (!rate || ![rate.alpha, rate.beta, rate.gamma].every(Number.isFinite)) return;
      // Android repeats the last gyro event until a new one arrives.
      if (rate.timestamp !== undefined && rate.timestamp === lastRateTimestamp) return;
      lastRateTimestamp = rate.timestamp;
      const reference = down ?? recentGravity(receivedAt);
      const yawRate = reference ? yawRateDegreesPerSecond(deviceRotationRate(platform, rate), reference) : null;
      if (yawRate === null) return;
      yawRates.push({ t: receivedAt, yawRate });
      yawRates = yawRates.filter(s => s.t > receivedAt - MOTION_KEEP_MS);
    },

    addHeading(heading, receivedAt) {
      if (!Number.isFinite(heading.magHeading) || !Number.isFinite(receivedAt)) return;
      compass.push({ t: receivedAt, magHeading: heading.magHeading, trueHeading: heading.trueHeading });
      // Keep the newest sample before the window too: it holds the heading at the window's start.
      while (compass.length > 1 && compass[1].t <= receivedAt - MOTION_KEEP_MS) compass.shift();
    },

    resetSensors() {
      fields = [];
      baseline = [];
      yawRates = [];
      gravity = null;
      lastRateTimestamp = undefined;
    },

    check(capture) {
      const now = capture.capturedAt;
      const limits = COMPASS_SELF_CHECK_LIMITS;
      const windows = COMPASS_SELF_CHECK_WINDOWS;
      const judged: Array<[string, CheckStatus]> = [];
      const skipped = new Set<string>();

      // Field strength, dip and camera axis: the last second.
      const window = fields.filter(s => s.t > now - windows.fieldMs && s.t <= now);
      const paired = window.filter((s): s is FieldSample & { gravity: Vec3 } => s.gravity !== null);
      if (!window.length) skipped.add("no_magnetometer");
      else if (!paired.length) skipped.add("no_gravity");
      const strength = median(window.map(s => length(s.field)));
      const dip = median(paired.map(s => dipDegrees(s.field, s.gravity)).filter(isNumber));
      const gravityMedian = medianVector(paired.map(s => s.gravity));

      // Baseline: the session's samples before the last second.
      const before = baseline.filter(s => s.t <= now - windows.fieldMs);
      const baselineSpanMs = before.length ? before[before.length - 1].t - before[0].t : null;
      const baselineReady = baselineSpanMs !== null && baselineSpanMs >= windows.baselineMinSpanMs;
      if (!baselineReady) skipped.add("baseline_too_short");
      const baselineStrength = baselineReady ? median(before.map(s => s.strength)) : null;
      const baselineDip = baselineReady ? median(before.map(s => s.dip).filter(isNumber)) : null;

      const model = capture.position ? dipoleFieldEstimate(capture.position) : null;
      if (!model) skipped.add("no_position");

      const ratio = (value: number | null, reference: number | null) =>
        value !== null && reference ? value / reference - 1 : null;
      const difference = (value: number | null, reference: number | null) =>
        value !== null && reference !== null ? value - reference : null;
      const baselineDeviation = ratio(strength, baselineStrength);
      const modelDeviation = ratio(strength, model?.fieldStrengthMicroTesla ?? null);
      const baselineDipDifference = difference(dip, baselineDip);
      const modelDipDifference = difference(dip, model?.dipDegrees ?? null);
      if (baselineDeviation !== null) judged.push(["field_strength_vs_baseline", fieldStrengthStatus(baselineDeviation)]);
      if (modelDeviation !== null) judged.push(["field_strength_vs_model", fieldStrengthStatus(modelDeviation)]);
      for (const [name, value] of [["dip_vs_baseline", baselineDipDifference], ["dip_vs_model", modelDipDifference]] as const) {
        if (value !== null) judged.push([name, Math.abs(value) > limits.dipDegrees ? "disturbed" : "ok"]);
      }

      // Gyro against compass: the last 3 seconds.
      const turn = compassTurn(compass, now - windows.gyroMs, now);
      const usableTurn = turn && now - turn.startedAt >= COMPASS_MIN_SPAN_MS ? turn : null;
      let yaw: number | null = null;
      let mismatch: number | null = null;
      let gyroSamples = 0;
      if (!turn) {
        skipped.add("no_compass_samples");
      } else if (!usableTurn) {
        skipped.add("compass_samples_too_short");
      } else if (!gyroCovers(yawRates, usableTurn.startedAt, now)) {
        skipped.add("gyro_samples_sparse");
      } else {
        const span = yawRates.filter(s => s.t >= usableTurn.startedAt - GYRO_MAX_GAP_MS && s.t <= now);
        gyroSamples = span.length;
        yaw = integrateYawDegrees(span, usableTurn.startedAt, now);
        if (Math.abs(yaw) >= limits.gyroMinTurnDegrees) {
          mismatch = angularDifference(usableTurn.turnDegrees, yaw);
          judged.push(["gyro_vs_compass", mismatch > limits.gyroMismatchDegrees ? "disturbed" : "ok"]);
        } else {
          skipped.add("gyro_phone_still");
        }
      }

      // Camera axis against the heading the app sends.
      const reference = capture.appHeadingReference === "true" ? "true" : "magnetic";
      const lastTrue = compass.filter(s => s.t <= now && Number.isFinite(s.trueHeading) && s.trueHeading >= 0).pop();
      const declination = lastTrue ? wrap180(lastTrue.trueHeading - lastTrue.magHeading) : null;
      const inReference = (magnetic: number | null) => {
        if (magnetic === null) return null;
        if (reference === "magnetic") return magnetic;
        return declination === null ? null : wrap360(magnetic + declination);
      };
      const cameraMagnetic = meanAxisHeading(paired, CAMERA_AXIS);
      const cameraHeading = inReference(cameraMagnetic);
      const topEdgeHeading = inReference(meanAxisHeading(paired, TOP_EDGE_AXIS));
      const appHeading =
        capture.appHeading !== null && Number.isFinite(capture.appHeading) && capture.appHeading >= 0 && capture.appHeading < 360
          ? capture.appHeading
          : null;
      if (paired.length && cameraMagnetic === null) skipped.add("camera_axis_vertical");
      else if (cameraMagnetic !== null && cameraHeading === null) skipped.add("no_declination");
      if (appHeading === null) skipped.add("no_app_heading");
      const axisDifference = cameraHeading !== null && appHeading !== null ? angularDifference(cameraHeading, appHeading) : null;
      if (axisDifference !== null) {
        judged.push(["camera_axis_vs_app_heading", axisDifference > limits.cameraAxisDegrees ? "suspect" : "ok"]);
      }

      const rank: Record<CheckStatus, number> = { ok: 0, suspect: 1, disturbed: 2 };
      const verdict: CompassSelfCheckVerdict = judged.length
        ? judged.reduce<CheckStatus>((worst, [, status]) => (rank[status] > rank[worst] ? status : worst), "ok")
        : "unavailable";

      return {
        version: COMPASS_SELF_CHECK_VERSION,
        platform,
        verdict,
        reasons: judged.filter(([, status]) => status !== "ok").map(([name, status]) => `${name}_${status}`),
        skipped: [...skipped],
        limits: { ...limits },
        headingAccuracyLevel:
          capture.appHeadingAccuracyLevel !== null && Number.isFinite(capture.appHeadingAccuracyLevel)
            ? capture.appHeadingAccuracyLevel
            : null,
        samples: {
          magnetometer: window.length,
          magnetometerWithGravity: paired.length,
          gyro: gyroSamples,
          compass: turn?.samples ?? 0,
          baseline: before.length,
          baselineSpanMs,
        },
        magneticFieldMicroTesla: roundVector(medianVector(window.map(s => s.field)), 2),
        gravityMetersPerSecondSquared: roundVector(gravityMedian, 3),
        fieldStrength: {
          microTesla: round(strength),
          baselineMicroTesla: round(baselineStrength),
          baselineDeviation: round(baselineDeviation, 4),
          modelMicroTesla: round(model?.fieldStrengthMicroTesla ?? null),
          modelDeviation: round(modelDeviation, 4),
        },
        dip: {
          degrees: round(dip),
          baselineDegrees: round(baselineDip),
          baselineDifference: round(baselineDipDifference),
          modelDegrees: round(model?.dipDegrees ?? null),
          modelDifference: round(modelDipDifference),
        },
        gyro: {
          windowMs: usableTurn ? now - usableTurn.startedAt : null,
          yawDegrees: round(yaw),
          compassTurnDegrees: round(usableTurn?.turnDegrees ?? null),
          mismatchDegrees: round(mismatch),
          compassJitterDegrees: round(usableTurn?.jitterDegrees ?? null),
        },
        cameraAxis: {
          reference,
          declinationDegrees: round(declination),
          cameraHeadingDegrees: round(cameraHeading),
          topEdgeHeadingDegrees: round(topEdgeHeading),
          appHeadingDegrees: round(appHeading),
          differenceDegrees: round(axisDifference),
          pitchDegrees: round(gravityMedian ? cameraPitchDegrees(gravityMedian) : null),
          rollDegrees: round(gravityMedian ? cameraRollDegrees(gravityMedian) : null),
        },
      };
    },
  };
}
