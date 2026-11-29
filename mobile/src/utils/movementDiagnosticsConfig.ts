import {
  CAPTURE_GPS_MAX_AGE_MS,
  CAPTURE_GPS_PHOTO_ALIGNMENT_MS,
  CURRENT_GPS_MAX_AGE_MS,
  GPS_ACCURACY_MAX_METERS,
  SENSOR_CLOCK_SKEW_TOLERANCE_MS,
} from "./lastMetersSafety";

/** Settings for movement diagnostics only. They never change a Safety Gate decision. */
export const MOVEMENT_DIAGNOSTICS_CONFIG = Object.freeze({
  // The Safety Gate's own limits.
  maxAccuracyMeters: GPS_ACCURACY_MAX_METERS,
  latestMaxAgeMs: CURRENT_GPS_MAX_AGE_MS,
  captureMaxAgeMs: CAPTURE_GPS_MAX_AGE_MS,
  capturePhotoToleranceMs: CAPTURE_GPS_PHOTO_ALIGNMENT_MS,
  futureToleranceMs: SENSOR_CLOCK_SKEW_TOLERANCE_MS,
  // Starting points to adjust after Field tests, not proven limits.
  maxApparentSpeedMps: 8,
  movingSpeedMps: 0.3,
  speedDisagreementMps: 1,
  significantDisplacementMeters: 5,
  maxSampleGapMs: 5_000,
  minAcceptedSamples: 4,
  minCoverageDurationMs: 3_000,
  minCoverageRatio: 0.8,
  maxHistorySamples: 96,
  maxSessionDurationMs: 90_000,
});

export type MovementDiagnosticsConfig = { readonly [K in keyof typeof MOVEMENT_DIAGNOSTICS_CONFIG]: number };
