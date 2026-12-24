/**
 * Takes raw (unsnapped) headings. Snapping both sides to 45 degree sectors
 * first can turn a true 0 degree difference into "45 left" or "45 right".
 */
export function buildLastMetersTurnInstruction(
  currentHeading: number,
  targetHeading: number
): string {
  if (!Number.isFinite(currentHeading) || !Number.isFinite(targetHeading)) {
    throw new Error("Last Meters headings must be finite numbers.");
  }

  // Signed difference in (-180, 180]; positive means turn right.
  const diff = ((((targetHeading - currentHeading) % 360) + 540) % 360) - 180;
  const degrees = Math.round(Math.abs(diff) / 5) * 5;

  if (degrees <= 15) {
    return "No turn needed. Keep facing forward.";
  }
  if (degrees >= 165) {
    return "Turn around 180 degrees without moving forward.";
  }

  const side = diff > 0 ? "right" : "left";
  if (degrees <= 35) {
    return `Turn slightly to your ${side}, about ${degrees} degrees.`;
  }
  return `Turn ${degrees} degrees to your ${side}.`;
}
