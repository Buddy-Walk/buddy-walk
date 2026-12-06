import { distanceBetween, validPoint } from "./lastMetersSafety";
import { MOVEMENT_DIAGNOSTICS_CONFIG as defaults, type MovementDiagnosticsConfig } from "./movementDiagnosticsConfig";

export interface GpsMeasurement {
  lat: number;
  lng: number;
  accuracy?: number;
  timestamp?: number;
}

export interface GpsQualityInput {
  capture?: GpsMeasurement;
  latest?: GpsMeasurement;
  photoCapturedAt: number;
  observedAt: number;
  captureReferenceAt?: number;
}

export interface GpsQualityAssessment {
  usable: boolean;
  issues: string[];
  displacementMeters?: number;
  captureAccuracyMeters?: number;
  latestAccuracyMeters?: number;
  captureTimestamp?: number;
  latestTimestamp?: number;
  intervalMs?: number;
  uncertaintyMeters?: number;
  adjustedSpeedMps?: number;
}

const positiveFinite = (value: number | undefined): value is number =>
  Number.isFinite(value) && value! > 0;

/** Checks the photo's GPS fix and the latest one. It doesn't decide whether the user moved. */
export function assessGpsQuality(input: GpsQualityInput, config: MovementDiagnosticsConfig = defaults): GpsQualityAssessment {
  const issues: string[] = [];
  const result: GpsQualityAssessment = { usable: false, issues };
  const captureReferenceAt = input.captureReferenceAt ?? input.observedAt;
  const observedValid = positiveFinite(input.observedAt);
  const photoValid = positiveFinite(input.photoCapturedAt);
  const referenceValid = positiveFinite(captureReferenceAt);
  if (!observedValid) issues.push("observation_timestamp_invalid");
  if (!photoValid) issues.push("photo_timestamp_invalid");
  if (!referenceValid) issues.push("capture_reference_timestamp_invalid");
  if (observedValid && photoValid && input.photoCapturedAt - input.observedAt > config.futureToleranceMs) {
    issues.push("photo_timestamp_future");
  }
  if (observedValid && referenceValid && captureReferenceAt - input.observedAt > config.futureToleranceMs) {
    issues.push("capture_reference_timestamp_future");
  }

  const inspect = (measurement: GpsMeasurement | undefined, label: "capture" | "latest") => {
    if (!measurement) {
      issues.push(`${label}_missing`);
      return {};
    }
    const point = validPoint(measurement) ? measurement : undefined;
    if (!point) issues.push(`${label}_coordinates_invalid`);
    const accuracy = positiveFinite(measurement.accuracy) ? measurement.accuracy : undefined;
    if (accuracy === undefined) {
      issues.push(`${label}_accuracy_${measurement.accuracy === undefined ? "missing" : "invalid"}`);
    } else if (accuracy > config.maxAccuracyMeters) {
      issues.push(`${label}_accuracy_poor`);
    }
    const timestamp = positiveFinite(measurement.timestamp) ? measurement.timestamp : undefined;
    if (timestamp === undefined) {
      issues.push(`${label}_timestamp_${measurement.timestamp === undefined ? "missing" : "invalid"}`);
    } else if (observedValid && timestamp - input.observedAt > config.futureToleranceMs) {
      issues.push(`${label}_timestamp_future`);
    }
    return { point, accuracy, timestamp };
  };

  const capture = inspect(input.capture, "capture");
  const latest = inspect(input.latest, "latest");
  if (capture.accuracy !== undefined) result.captureAccuracyMeters = capture.accuracy;
  if (latest.accuracy !== undefined) result.latestAccuracyMeters = latest.accuracy;
  if (capture.timestamp !== undefined) {
    result.captureTimestamp = capture.timestamp;
    if (photoValid && capture.timestamp - input.photoCapturedAt > config.futureToleranceMs) {
      issues.push("capture_after_photo");
    }
    if (photoValid && Math.abs(capture.timestamp - input.photoCapturedAt) > config.capturePhotoToleranceMs) {
      issues.push("capture_not_near_photo");
    }
    if (referenceValid && captureReferenceAt - capture.timestamp > config.captureMaxAgeMs) {
      issues.push("capture_stale");
    }
  }
  if (latest.timestamp !== undefined) {
    result.latestTimestamp = latest.timestamp;
    if (observedValid && input.observedAt - latest.timestamp > config.latestMaxAgeMs) issues.push("latest_stale");
    if (photoValid && latest.timestamp < input.photoCapturedAt) issues.push("latest_before_photo");
  }
  if (capture.point && latest.point) {
    result.displacementMeters = distanceBetween(capture.point, latest.point);
  }
  if (capture.accuracy !== undefined && latest.accuracy !== undefined) {
    // A diagnostic noise scale, not a confidence probability or a hard error bound.
    const uncertainty = Math.hypot(capture.accuracy, latest.accuracy);
    if (Number.isFinite(uncertainty)) result.uncertaintyMeters = uncertainty;
  }
  if (capture.timestamp !== undefined && latest.timestamp !== undefined) {
    const interval = latest.timestamp - capture.timestamp;
    result.intervalMs = interval;
    if (interval < 0) issues.push("latest_before_capture");
    if (interval === 0) {
      issues.push("duplicate_measurement");
      if (capture.point && latest.point &&
          (capture.point.lat !== latest.point.lat || capture.point.lng !== latest.point.lng)) {
        issues.push("inconsistent_timestamp");
      }
    }
    if (interval > 0 && result.displacementMeters !== undefined && result.uncertaintyMeters !== undefined) {
      const adjustedSpeed = Math.max(0, result.displacementMeters - result.uncertaintyMeters) / interval * 1000;
      if (Number.isFinite(adjustedSpeed)) result.adjustedSpeedMps = adjustedSpeed;
      if (adjustedSpeed > config.maxApparentSpeedMps) issues.push("implausible_jump");
    }
  }
  result.usable = issues.length === 0;
  return result;
}
