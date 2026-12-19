import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';

import {
  CAMERA_AXIS,
  COMPASS_SELF_CHECK_LIMITS,
  TOP_EDGE_AXIS,
  angularDifference,
  axisHeadingDegrees,
  cameraPitchDegrees,
  cameraRollDegrees,
  checkCompassAtCapture,
  compassTurn,
  createCompassSelfCheckRecorder,
  deviceRotationRate,
  dipDegrees,
  dipoleFieldEstimate,
  fieldStrength,
  gravityFromDeviceMotion,
  integrateYawDegrees,
  wrap360,
  yawRateDegreesPerSecond,
  type CompassSelfCheck,
  type CompassSelfCheckPlatform,
  type DeviceMotionSample,
  type Vec3,
} from './compassSelfCheck.ts';
import { sensorSafetyReasons, type LastMetersSensors } from './lastMetersSafety.ts';

const RAD = Math.PI / 180;
const G = 9.80665;
const PLATFORMS: CompassSelfCheckPlatform[] = ['ios', 'android'];
/** A made-up position, used only for the dipole estimate. */
const POSITION = { lat: 45, lng: 0 };

const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale = (a: Vec3, k: number): Vec3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});

function near(actual: number | null, expected: number, tolerance: number, label = '') {
  assert.ok(actual !== null && Math.abs(actual - expected) <= tolerance, `${label} expected ${expected} ± ${tolerance}, got ${actual}`);
}

function nearHeading(actual: number | null, expected: number, tolerance: number, label = '') {
  assert.ok(actual !== null && angularDifference(actual, expected) <= tolerance, `${label} expected ${expected} ± ${tolerance}, got ${actual}`);
}

/** Camera heading (clockwise from magnetic north), camera pitch (up positive) and roll (clockwise as the user sees the screen). */
interface Pose {
  heading: number;
  pitch: number;
  roll: number;
}

/** The phone's x, y and z axes in world north-east-down coordinates. */
function deviceAxes({ heading, pitch, roll }: Pose) {
  const [h, p, r] = [heading * RAD, pitch * RAD, roll * RAD];
  const camera = { x: Math.cos(p) * Math.cos(h), y: Math.cos(p) * Math.sin(h), z: -Math.sin(p) };
  const up = { x: -Math.sin(p) * Math.cos(h), y: -Math.sin(p) * Math.sin(h), z: -Math.cos(p) };
  const right = cross(camera, up);
  return {
    x: add(scale(right, Math.cos(r)), scale(up, -Math.sin(r))),
    y: add(scale(up, Math.cos(r)), scale(right, Math.sin(r))),
    z: scale(camera, -1),
  };
}

function toDevice(world: Vec3, pose: Pose): Vec3 {
  const axes = deviceAxes(pose);
  return { x: dot(world, axes.x), y: dot(world, axes.y), z: dot(world, axes.z) };
}

/** Heading of a world direction, north-east-down. */
function worldHeading(v: Vec3): number {
  return wrap360(Math.atan2(v.y, v.x) / RAD);
}

/** A calibrated Magnetometer event: the Earth's field (north and dipping down) seen by the phone. */
function magnetometerEvent(pose: Pose, strength: number, dip: number): Vec3 {
  return toDevice({ x: strength * Math.cos(dip * RAD), y: 0, z: strength * Math.sin(dip * RAD) }, pose);
}

/**
 * A DeviceMotion event as expo-sensors sends it: gravity points down, and the
 * rotation rate uses each platform's axis names (iOS alpha = z, gamma = x;
 * Android alpha = x, gamma = z).
 */
function motionEvent(
  platform: CompassSelfCheckPlatform,
  pose: Pose,
  options: { yawRate?: number; userAcceleration?: Vec3; timestamp?: number } = {},
): DeviceMotionSample {
  const gravity = toDevice({ x: 0, y: 0, z: G }, pose);
  const omega = toDevice({ x: 0, y: 0, z: options.yawRate ?? 0 }, pose);
  const user = options.userAcceleration ? toDevice(options.userAcceleration, pose) : { x: 0, y: 0, z: 0 };
  const rate = platform === 'ios'
    ? { alpha: omega.z, beta: omega.y, gamma: omega.x }
    : { alpha: omega.x, beta: omega.y, gamma: omega.z };
  return {
    acceleration: user,
    accelerationIncludingGravity: add(gravity, user),
    rotationRate: { ...rate, timestamp: options.timestamp ?? 0 },
  };
}

const FLAT: Pose = { heading: 30, pitch: -90, roll: 0 };
const UPRIGHT: Pose = { heading: 250, pitch: 0, roll: 0 };
const TILTED: Pose = { heading: 355, pitch: -35, roll: 25 };
const SIDEWAYS_UP: Pose = { heading: 120, pitch: 20, roll: 90 };

describe('field strength and dip', () => {
  it('measures |m| and the dip below the horizontal in any pose', () => {
    near(fieldStrength({ x: 3, y: 4, z: 12 }), 13, 1e-9);
    for (const pose of [FLAT, UPRIGHT, TILTED, SIDEWAYS_UP]) {
      const gravity = toDevice({ x: 0, y: 0, z: G }, pose);
      near(fieldStrength(magnetometerEvent(pose, 48, 62)), 48, 1e-9);
      near(dipDegrees(magnetometerEvent(pose, 48, 62), gravity), 62, 1e-9, `northern dip ${JSON.stringify(pose)}`);
      near(dipDegrees(magnetometerEvent(pose, 30, -35), gravity), -35, 1e-9, `southern dip ${JSON.stringify(pose)}`);
    }
    assert.equal(dipDegrees({ x: 20, y: 0, z: 40 }, { x: 0, y: 0, z: 0 }), null);
  });
});

describe('camera-axis heading', () => {
  it('finds the back camera heading, pitch and roll held upright, tilted and sideways', () => {
    for (const pose of [UPRIGHT, TILTED, SIDEWAYS_UP]) {
      const field = magnetometerEvent(pose, 50, 65);
      const gravity = toDevice({ x: 0, y: 0, z: G }, pose);
      nearHeading(axisHeadingDegrees(CAMERA_AXIS, field, gravity), pose.heading, 1e-6, `camera ${JSON.stringify(pose)}`);
      near(cameraPitchDegrees(gravity), pose.pitch, 1e-6, 'pitch');
      near(cameraRollDegrees(gravity), pose.roll, 1e-6, 'roll');
    }
  });

  it('gives a flat phone no camera heading, but a top-edge heading', () => {
    const field = magnetometerEvent(FLAT, 50, 65);
    const gravity = toDevice({ x: 0, y: 0, z: G }, FLAT);
    assert.equal(axisHeadingDegrees(CAMERA_AXIS, field, gravity), null);
    nearHeading(axisHeadingDegrees(TOP_EDGE_AXIS, field, gravity), FLAT.heading, 1e-6, 'top edge');
    near(cameraPitchDegrees(gravity), -90, 1e-6, 'pitch');
    assert.equal(cameraRollDegrees(gravity), null);
  });

  it('gives an upright phone no top-edge heading, and a tilted one the top edge\'s own', () => {
    const upright = toDevice({ x: 0, y: 0, z: G }, UPRIGHT);
    assert.equal(axisHeadingDegrees(TOP_EDGE_AXIS, magnetometerEvent(UPRIGHT, 50, 65), upright), null);
    const tilted = toDevice({ x: 0, y: 0, z: G }, TILTED);
    const expected = worldHeading(deviceAxes(TILTED).y);
    assert.ok(angularDifference(expected, TILTED.heading) > 30, 'roll turns the top edge away from the camera');
    nearHeading(axisHeadingDegrees(TOP_EDGE_AXIS, magnetometerEvent(TILTED, 50, 65), tilted), expected, 1e-6);
  });

  it('has no heading when the field is vertical', () => {
    const gravity = toDevice({ x: 0, y: 0, z: G }, UPRIGHT);
    assert.equal(axisHeadingDegrees(CAMERA_AXIS, magnetometerEvent(UPRIGHT, 60, 90), gravity), null);
  });
});

describe('platform axis mapping', () => {
  it('maps DeviceMotion rotationRate to device axes per platform', () => {
    assert.deepEqual(deviceRotationRate('ios', { alpha: 1, beta: 2, gamma: 3 }), { x: 3, y: 2, z: 1 });
    assert.deepEqual(deviceRotationRate('android', { alpha: 1, beta: 2, gamma: 3 }), { x: 1, y: 2, z: 3 });
  });

  it('reads a turn to the right as positive yaw on both platforms, flat, upright and tilted', () => {
    for (const platform of PLATFORMS) {
      for (const pose of [FLAT, UPRIGHT, TILTED]) {
        const event = motionEvent(platform, pose, { yawRate: 30 });
        const gravity = gravityFromDeviceMotion(event)!;
        const yaw = yawRateDegreesPerSecond(deviceRotationRate(platform, event.rotationRate!), gravity);
        near(yaw, 30, 1e-9, `${platform} ${JSON.stringify(pose)}`);
      }
      // The other platform's axis names would misread a flat or tilted phone.
      const other = platform === 'ios' ? 'android' : 'ios';
      for (const pose of [FLAT, TILTED]) {
        const event = motionEvent(platform, pose, { yawRate: 30 });
        const wrong = yawRateDegreesPerSecond(deviceRotationRate(other, event.rotationRate!), gravityFromDeviceMotion(event)!);
        assert.ok(Math.abs(wrong! - 30) > 5, `${platform} read as ${other}: ${wrong}`);
      }
    }
  });

  it('takes gravity alone, without the walking acceleration', () => {
    const walking = motionEvent('android', TILTED, { userAcceleration: { x: 1.5, y: 0.3, z: -0.8 } });
    const gravity = gravityFromDeviceMotion(walking)!;
    const expected = toDevice({ x: 0, y: 0, z: G }, TILTED);
    near(gravity.x, expected.x, 1e-9);
    near(gravity.y, expected.y, 1e-9);
    near(gravity.z, expected.z, 1e-9);
    const noUserAcceleration = gravityFromDeviceMotion({ ...walking, acceleration: null })!;
    near(noUserAcceleration.x, walking.accelerationIncludingGravity!.x, 1e-9);
    assert.equal(gravityFromDeviceMotion({ acceleration: null }), null);
  });
});

describe('gyro integration', () => {
  it('integrates the yaw rate between samples and holds it at the ends', () => {
    const steady = [0, 500, 1000, 1500, 2000].map(t => ({ t, yawRate: 30 }));
    near(integrateYawDegrees(steady, 0, 2000), 60, 1e-9, 'steady');
    near(integrateYawDegrees(steady, 500, 1500), 30, 1e-9, 'clipped');
    const ramp = [0, 1000, 2000].map(t => ({ t, yawRate: (t / 2000) * 60 }));
    near(integrateYawDegrees(ramp, 0, 2000), 60, 1e-9, 'ramp');
    near(integrateYawDegrees([{ t: 1000, yawRate: -20 }], 0, 3000), -60, 1e-9, 'one sample holds');
    assert.equal(integrateYawDegrees([], 0, 1000), 0);
  });

  it('follows the compass across north, holding each heading until the next', () => {
    const samples = [
      { t: 0, magHeading: 350, trueHeading: -1 },
      { t: 1500, magHeading: 355, trueHeading: -1 },
      { t: 2000, magHeading: 2, trueHeading: -1 },
      { t: 2500, magHeading: 10, trueHeading: -1 },
      { t: 2800, magHeading: 4, trueHeading: -1 },
    ];
    const turn = compassTurn(samples, 1000, 3000)!;
    near(turn.turnDegrees, 14, 1e-9, 'turn');
    near(turn.jitterDegrees, 20, 1e-9, 'jitter');
    assert.equal(turn.startedAt, 1000, 'the sample before the window holds at its start');
    assert.equal(turn.samples, 5);
    assert.equal(compassTurn(samples.slice(2), 1000, 3000)!.startedAt, 2000, 'no sample before the window');
    assert.equal(compassTurn([], 0, 1000), null);
  });
});

describe('dipole estimate', () => {
  it('is vertical and twice as strong at the geomagnetic pole as on its equator', () => {
    const pole = dipoleFieldEstimate({ lat: 80.79, lng: -72.76 })!;
    const equator = dipoleFieldEstimate({ lat: 80.79 - 90, lng: -72.76 })!;
    near(pole.dipDegrees, 90, 0.05, 'pole dip');
    near(equator.dipDegrees, 0, 0.05, 'equator dip');
    near(pole.fieldStrengthMicroTesla, 59.47, 0.05, 'pole strength');
    near(pole.fieldStrengthMicroTesla / equator.fieldStrengthMicroTesla, 2, 0.001, 'ratio');
  });

  it('mirrors at the antipode and refuses impossible positions', () => {
    const here = dipoleFieldEstimate({ lat: 25, lng: 100 })!;
    const antipode = dipoleFieldEstimate({ lat: -25, lng: -80 })!;
    near(antipode.fieldStrengthMicroTesla, here.fieldStrengthMicroTesla, 1e-9);
    near(antipode.dipDegrees, -here.dipDegrees, 1e-9);
    assert.equal(dipoleFieldEstimate({ lat: 91, lng: 0 }), null);
    assert.equal(dipoleFieldEstimate({ lat: Number.NaN, lng: 0 }), null);
  });
});

const CAPTURE_AT = 1_800_000_000_000;
const MODEL = dipoleFieldEstimate(POSITION)!;

interface Scenario {
  platform?: CompassSelfCheckPlatform;
  startAt?: number;
  pose?: (t: number) => Pose;
  /** deg/s, matching how the pose's heading changes. */
  yawRate?: (t: number) => number;
  field?: (t: number) => { strength: number; dip: number };
  /** What the platform compass reports, magnetic. */
  compass?: (t: number, pose: Pose) => number;
  declination?: number;
  /** Milliseconds between gyro events (Android repeats the last one in between). */
  gyroEvery?: number;
  position?: { lat: number; lng: number } | null;
  appHeading?: (compassHeading: number) => number | null;
}

/** Feeds 20 Hz sensors and 10 Hz compass headings, then checks at capture. */
function record(scenario: Scenario = {}): CompassSelfCheck {
  const platform = scenario.platform ?? 'ios';
  const pose = scenario.pose ?? (() => UPRIGHT);
  const field = scenario.field ?? (() => ({ strength: MODEL.fieldStrengthMicroTesla, dip: MODEL.dipDegrees }));
  const compass = scenario.compass ?? ((_t: number, p: Pose) => p.heading);
  const declination = scenario.declination;
  const gyroEvery = scenario.gyroEvery ?? 50;
  const recorder = createCompassSelfCheckRecorder(platform);
  let lastCompass = Number.NaN;
  for (let t = scenario.startAt ?? CAPTURE_AT - 6_000; t <= CAPTURE_AT; t += 50) {
    const p = pose(t);
    const gyroTime = Math.floor(t / gyroEvery) * gyroEvery;
    recorder.addDeviceMotion(motionEvent(platform, pose(gyroTime), {
      yawRate: scenario.yawRate?.(gyroTime) ?? 0, timestamp: gyroTime / 1000,
    }), t);
    const { strength, dip } = field(t);
    recorder.addMagneticField(magnetometerEvent(p, strength, dip), t);
    if (t % 100 === 0) {
      lastCompass = wrap360(compass(t, p));
      recorder.addHeading({
        magHeading: lastCompass,
        trueHeading: declination === undefined ? -1 : wrap360(lastCompass + declination),
      }, t);
    }
  }
  const sent = declination === undefined ? lastCompass : wrap360(lastCompass + declination);
  return recorder.check({
    capturedAt: CAPTURE_AT,
    appHeading: scenario.appHeading ? scenario.appHeading(sent) : sent,
    appHeadingReference: declination === undefined ? 'magnetic' : 'true',
    appHeadingAccuracyLevel: 3,
    position: scenario.position === undefined ? POSITION : scenario.position,
  });
}

/** A turn to the right at `rate` deg/s between two times before capture. */
function turning(start: Pose, rate: number, from: number, to: number) {
  const turned = (t: number) => (rate * (Math.min(Math.max(t, from), to) - from)) / 1000;
  return {
    pose: (t: number) => ({ ...start, heading: wrap360(start.heading + turned(t)) }),
    yawRate: (t: number) => (t >= from && t < to ? rate : 0),
  };
}

describe('compass self-check verdicts', () => {
  it('is ok for a steady phone in a clean field, on both platforms', () => {
    for (const platform of PLATFORMS) {
      const result = record({ platform, pose: () => TILTED });
      assert.equal(result.verdict, 'ok', platform);
      assert.deepEqual(result.reasons, []);
      assert.deepEqual(result.skipped, ['gyro_phone_still']);
      assert.equal(result.platform, platform);
      near(result.fieldStrength.baselineDeviation, 0, 1e-4, 'baseline');
      near(result.fieldStrength.modelDeviation, 0, 1e-4, 'model');
      near(result.dip.modelDifference, 0, 0.01, 'dip');
      nearHeading(result.cameraAxis.cameraHeadingDegrees, TILTED.heading, 0.01, 'camera');
      near(result.cameraAxis.differenceDegrees, 0, 0.01, 'difference');
      near(result.cameraAxis.pitchDegrees, TILTED.pitch, 0.01, 'pitch');
      near(result.cameraAxis.rollDegrees, TILTED.roll, 0.01, 'roll');
      near(result.gyro.yawDegrees, 0, 1e-9, 'yaw');
      near(result.gyro.compassJitterDegrees, 0, 1e-9, 'jitter');
      assert.equal(result.gyro.mismatchDegrees, null);
      assert.equal(result.samples.magnetometer, 20);
      assert.equal(result.samples.magnetometerWithGravity, 20);
      assert.equal(result.headingAccuracyLevel, 3);
      assert.deepEqual(result.limits, { ...COMPASS_SELF_CHECK_LIMITS });
    }
  });

  it('is suspect when the field is 10% stronger than the dipole estimate', () => {
    const result = record({ field: () => ({ strength: MODEL.fieldStrengthMicroTesla * 1.1, dip: MODEL.dipDegrees }) });
    assert.equal(result.verdict, 'suspect');
    assert.deepEqual(result.reasons, ['field_strength_vs_model_suspect']);
    near(result.fieldStrength.modelDeviation, 0.1, 1e-4);
  });

  it('is disturbed when the field jumps 20% just before capture, as beside a car', () => {
    const result = record({
      field: t => ({ strength: MODEL.fieldStrengthMicroTesla * (t > CAPTURE_AT - 1_500 ? 1.2 : 1), dip: MODEL.dipDegrees }),
    });
    assert.equal(result.verdict, 'disturbed');
    assert.deepEqual(result.reasons, ['field_strength_vs_baseline_disturbed', 'field_strength_vs_model_disturbed']);
    near(result.fieldStrength.baselineDeviation, 0.2, 1e-4);
  });

  it('is disturbed when the dip changes 8 degrees', () => {
    const result = record({
      field: t => ({ strength: MODEL.fieldStrengthMicroTesla, dip: MODEL.dipDegrees + (t > CAPTURE_AT - 1_500 ? 8 : 0) }),
    });
    assert.equal(result.verdict, 'disturbed');
    assert.deepEqual(result.reasons, ['dip_vs_baseline_disturbed', 'dip_vs_model_disturbed']);
    near(result.dip.baselineDifference, 8, 0.01);
  });

  it('judges the gyro after a turn: ok when the compass follows it, disturbed when the compass turns half as far', () => {
    for (const platform of PLATFORMS) {
      const turn = turning(TILTED, 40, CAPTURE_AT - 2_500, CAPTURE_AT - 1_000);
      const followed = record({ platform, ...turn });
      assert.equal(followed.verdict, 'ok', `${platform} ${JSON.stringify(followed.reasons)}`);
      near(followed.gyro.yawDegrees, 60, 2.5, `${platform} yaw`);
      near(followed.gyro.compassTurnDegrees, 60, 0.01, 'compass turn');
      assert.ok(followed.gyro.mismatchDegrees! <= 2.5);

      const half = record({ platform, ...turn, compass: (t, p) => TILTED.heading + (p.heading - TILTED.heading + 360) % 360 / 2 });
      assert.ok(half.reasons.includes('gyro_vs_compass_disturbed'), `${platform} ${JSON.stringify(half.reasons)}`);
      near(half.gyro.mismatchDegrees, 30, 2.5);
      assert.equal(half.verdict, 'disturbed');
    }
  });

  it('counts Android\'s repeated gyro events once', () => {
    const turn = turning(UPRIGHT, 40, CAPTURE_AT - 2_500, CAPTURE_AT - 1_000);
    const every50 = record({ platform: 'android', ...turn });
    const every200 = record({ platform: 'android', ...turn, gyroEvery: 200 });
    // Both get a DeviceMotion event every 50 ms; the second has a new gyro reading every 200 ms.
    assert.ok(every50.samples.gyro > 3.5 * every200.samples.gyro, `${every200.samples.gyro} vs ${every50.samples.gyro}`);
    near(every200.gyro.yawDegrees, 60, 5, 'yaw at 5 Hz');
  });

  it('is suspect when the app heading is 90 degrees from the camera\'s', () => {
    const result = record({ appHeading: heading => wrap360(heading + 90) });
    assert.equal(result.verdict, 'suspect');
    assert.deepEqual(result.reasons, ['camera_axis_vs_app_heading_suspect']);
    near(result.cameraAxis.differenceDegrees, 90, 0.01);
  });

  it('compares a true-north app heading after adding the declination', () => {
    const result = record({ declination: -13 });
    assert.equal(result.cameraAxis.reference, 'true');
    near(result.cameraAxis.declinationDegrees, -13, 1e-9);
    nearHeading(result.cameraAxis.cameraHeadingDegrees, UPRIGHT.heading - 13, 0.01);
    near(result.cameraAxis.differenceDegrees, 0, 0.01);
    assert.equal(result.verdict, 'ok');
  });

  it('records a flat phone\'s top edge but makes no camera comparison', () => {
    const result = record({ pose: () => FLAT });
    assert.ok(result.skipped.includes('camera_axis_vertical'));
    assert.equal(result.cameraAxis.cameraHeadingDegrees, null);
    nearHeading(result.cameraAxis.topEdgeHeadingDegrees, FLAT.heading, 0.01);
    assert.equal(result.verdict, 'ok');
  });

  it('skips the baseline right after the camera opens, and the model without a position', () => {
    const result = record({ startAt: CAPTURE_AT - 1_500, position: null });
    assert.ok(result.skipped.includes('baseline_too_short'));
    assert.ok(result.skipped.includes('no_position'));
    assert.equal(result.fieldStrength.baselineMicroTesla, null);
    assert.equal(result.fieldStrength.modelMicroTesla, null);
    assert.equal(result.verdict, 'ok', 'the camera axis still ran');
  });

  it('is unavailable without sensor samples', () => {
    const result = createCompassSelfCheckRecorder('android').check({
      capturedAt: CAPTURE_AT, appHeading: null, appHeadingReference: 'unknown', appHeadingAccuracyLevel: null, position: POSITION,
    });
    assert.equal(result.verdict, 'unavailable');
    assert.deepEqual(result.reasons, []);
    assert.deepEqual(result.skipped, ['no_magnetometer', 'baseline_too_short', 'no_compass_samples', 'no_app_heading']);
    assert.equal(result.cameraAxis.reference, 'magnetic');
  });

  it('starts a new baseline after the camera closes, but keeps the compass', () => {
    const recorder = createCompassSelfCheckRecorder('ios');
    recorder.addHeading({ magHeading: 90, trueHeading: -1 }, CAPTURE_AT - 10_000);
    recorder.addMagneticField(magnetometerEvent(UPRIGHT, 50, 60), CAPTURE_AT - 500);
    recorder.resetSensors();
    const result = recorder.check({
      capturedAt: CAPTURE_AT, appHeading: 90, appHeadingReference: 'magnetic', appHeadingAccuracyLevel: 3, position: null,
    });
    assert.equal(result.samples.magnetometer, 0);
    assert.ok(!result.skipped.includes('no_compass_samples'));
    assert.ok(result.skipped.includes('gyro_samples_sparse'));
  });
});

describe('the self-check at capture', () => {
  const capture = {
    capturedAt: CAPTURE_AT, appHeading: 90, appHeadingReference: 'true' as const, appHeadingAccuracyLevel: 3, position: POSITION,
  };

  it('returns nothing on web, where there is no recorder', () => {
    assert.equal(checkCompassAtCapture(null, capture), null);
  });

  it('lets the photo go without a self-check when the check fails', (t: TestContext) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const failing = { check(): CompassSelfCheck { throw new Error('sensor glitch'); } };
    assert.equal(checkCompassAtCapture(failing, capture), null);
    assert.equal(warn.mock.callCount(), 1);
  });
});

describe('the self-check is log-only', () => {
  it('does not change what the safety gate decides', () => {
    const now = CAPTURE_AT;
    const sensors: LastMetersSensors = {
      photoCapturedAt: now, positionTimestamp: now, headingTimestamp: now, headingReference: 'true',
      latestPosition: { ...POSITION, accuracy: 5, timestamp: now },
      latestHeading: 359, latestHeadingTimestamp: now, latestHeadingReference: 'true',
    };
    const disturbed = record({
      field: () => ({ strength: MODEL.fieldStrengthMicroTesla * 1.5, dip: MODEL.dipDegrees }),
      appHeading: heading => wrap360(heading + 90),
    });
    assert.equal(disturbed.verdict, 'disturbed');
    for (const heading of [1, 90]) {
      assert.deepEqual(
        sensorSafetyReasons({ ...sensors, compassSelfCheck: disturbed }, POSITION, heading, 5, now),
        sensorSafetyReasons(sensors, POSITION, heading, 5, now),
      );
    }
  });
});
