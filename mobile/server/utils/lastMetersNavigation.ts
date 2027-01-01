/** Farther than this from Google's own point for the place, Last Meters gives no turn. */
export const LAST_METERS_EXACT_RADIUS_METERS = 250;

/** How a Trial ended. Several are only on Trials from before pipeline 4.0.0. */
export type LastMetersTestScenario =
  | "test_a_photo"
  | "test_a_visible"
  | "test_a_reference"
  | "test_a_sign_text"
  | "test_b_approach"
  | "heading_aligned"
  | "heading_conflict"
  | "destination_unverified"
  | "no_panorama"
  | "direction_unclear"
  | "question_routed";

export const LAST_METERS_TEST_SCENARIOS: readonly LastMetersTestScenario[] = [
  "test_a_photo",
  "test_a_visible",
  "test_a_reference",
  "test_a_sign_text",
  "test_b_approach",
  "heading_aligned",
  "heading_conflict",
  "destination_unverified",
  "no_panorama",
  "direction_unclear",
  "question_routed",
];

export function formatLastMetersDistance(distanceMeters: number): string {
  if (distanceMeters >= 1_000) {
    return `${(distanceMeters / 1_609.344).toFixed(1)} miles`;
  }

  const feet = distanceMeters * 3.28084;

  // For very short distances, round to nearest 5 feet
  if (feet <= 30) {
    const minFeet = Math.max(5, Math.round(feet / 5) * 5);
    return `${minFeet} feet`;
  }

  // For 30-100 feet, round to nearest 10 feet
  if (feet <= 100) {
    return `${Math.round(feet / 10) * 10} feet`;
  }

  const roundedFeet = Math.round(feet / 50) * 50;
  return `${roundedFeet.toLocaleString("en-US")} feet`;
}

export function buildClosedNowNotice(destination: string, temporarily = false): string {
  return temporarily
    ? ` Google Maps lists ${destination} as temporarily closed.`
    : ` Google Maps lists ${destination} as closed right now.`;
}

export function buildLastMetersSourceNote(streetViewDate?: string | null): string {
  if (streetViewDate === null) return " Source: Google Maps.";
  return streetViewDate
    ? ` Source: Google Maps and Street View imagery from ${streetViewDate}.`
    : " Source: Google Maps and Street View.";
}
