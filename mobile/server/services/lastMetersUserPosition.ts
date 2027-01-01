import { bearing, canSee, distanceMeters, step, toLatLng, turnBetween, type CityPlan, type Point } from "../utils/cityPlan";
import { PHOTO_VIEW_DEGREES } from "./lastMetersPhotoParts";
import type { LastMetersTrial } from "./lastMetersTrial";

// Where the user stands. The phone's GPS only gives a circle, and between tall
// buildings it is often wrong by more than the distance to the door. Nobody
// stands inside a building, and every sign in the photo whose place is known
// must lie where the compass and the photo say it does. The compass is taken
// as it is: on 32 checked Trials it was within 22 degrees 31 times.

/** A spot the user may stand on. All weights add up to 1. */
export interface Spot { point: Point; weight: number }

/** A sign in the photo whose place on the plan is known. */
export interface Landmark {
  text: string;
  /** Right of the photo's middle, or left when negative. */
  degrees: number;
  /** Where it may be, when more than one place fits. */
  places: Point[];
  spreadMeters: number;
  /** How often it is something else after all. */
  wrong: number;
}

/** Where the phone was when the photo was taken, and where it pointed. */
export interface Phone { point: Point; accuracyMeters: number; heading: number }

const SPOTS_ACROSS = 50;
const SMALLEST_STEP_METERS = 1.5;
const FARTHEST_SPOT_METERS = 60;
/** A phone's GPS accuracy is the circle that holds the user two times out of three. */
const CIRCLE_TO_SPREAD = 1.51;
/** Between tall buildings, a quarter of the fixes were much worse than the phone said. */
const BAD_FIX = { share: 0.25, times: 2.5 };
const ON_THE_ROAD = 0.15;
/** People wait for a light, or stand between parked cars. */
const BY_THE_CURB = { meters: 3, weight: 0.5 };
const INSIDE_A_BUILDING = 0.01;
/** The parts of the photo give a sign's side to about 8 degrees, and the compass was about 12 degrees off. */
const DIRECTION_SPREAD_DEGREES = Math.hypot(8, 12);

function gpsWeight(meters: number, accuracyMeters: number): number {
  const spread = Math.max(2, accuracyMeters / CIRCLE_TO_SPREAD);
  const ring = (s: number) => Math.exp(-0.5 * (meters / s) ** 2) / (s * s);
  return (1 - BAD_FIX.share) * ring(spread) + BAD_FIX.share * ring(spread * BAD_FIX.times);
}

function surfaceWeight(plan: CityPlan, point: Point): number {
  const surface = plan.surfaceAt(point);
  if (surface === "building") return INSIDE_A_BUILDING;
  if (surface === "open") return 1;
  const beside = [0, 45, 90, 135, 180, 225, 270, 315].some(degrees => plan.surfaceAt(step(point, degrees, BY_THE_CURB.meters)) === "open");
  return beside ? BY_THE_CURB.weight : ON_THE_ROAD;
}

/** How well a sign's place fits its side in the photo, against anywhere in the photo. */
function landmarkWeight(plan: CityPlan, point: Point, heading: number, { degrees, places, spreadMeters, wrong }: Landmark): number {
  const fit = Math.max(0, ...places.map(place => {
    if (!canSee(plan, point, place)) return 0;
    const spread = Math.hypot(DIRECTION_SPREAD_DEGREES, (Math.atan(spreadMeters / Math.max(1, distanceMeters(point, place))) * 180) / Math.PI);
    const off = turnBetween(heading + degrees, bearing(point, place)) / spread;
    return (Math.exp(-0.5 * off * off) / (spread * Math.sqrt(2 * Math.PI))) * PHOTO_VIEW_DEGREES;
  }));
  return wrong + (1 - wrong) * fit;
}

/** Every spot worth keeping, each with how likely it is. */
export function locateUser(plan: CityPlan, { point: fix, accuracyMeters, heading }: Phone, landmarks: readonly Landmark[]): Spot[] {
  const reach = Math.min(FARTHEST_SPOT_METERS, (3 * BAD_FIX.times * Math.max(2, accuracyMeters)) / CIRCLE_TO_SPREAD);
  const gap = Math.max(SMALLEST_STEP_METERS, (2 * reach) / SPOTS_ACROSS);
  const spots: Spot[] = [];
  for (let east = -reach; east <= reach; east += gap) for (let north = -reach; north <= reach; north += gap) {
    const fromFix = Math.hypot(east, north);
    if (fromFix > reach) continue;
    const point = { east: fix.east + east, north: fix.north + north };
    const weight = gpsWeight(fromFix, accuracyMeters) * surfaceWeight(plan, point);
    spots.push({ point, weight: landmarks.reduce((product, landmark) => product * landmarkWeight(plan, point, heading, landmark), weight) });
  }
  const total = spots.reduce((sum, { weight }) => sum + weight, 0);
  const most = spots.reduce((max, { weight }) => Math.max(max, weight), 0);
  return spots.filter(({ weight }) => weight > most * 1e-5).map(({ point, weight }) => ({ point, weight: weight / total }));
}

/** The middle of where the user may stand. */
export function middleSpot(spots: readonly Spot[]): Point {
  return {
    east: spots.reduce((sum, { point, weight }) => sum + weight * point.east, 0),
    north: spots.reduce((sum, { point, weight }) => sum + weight * point.north, 0),
  };
}

/** Logs the user's location for the Team console. */
export function logUserLocation(trial: Pick<LastMetersTrial, "step">, plan: CityPlan, { point: fix, accuracyMeters }: Phone, landmarks: readonly Landmark[], spots: readonly Spot[]): void {
  const middle = middleSpot(spots);
  const { lat, lng } = toLatLng(plan.middle, middle);
  trial.step({
    name: "user_location",
    prompt: `The phone's GPS position (accuracy ${Math.round(accuracyMeters)} meters), the walls on the street plan, and the signs in the photo whose place is known: ` +
      `${landmarks.map(({ text }) => `"${text}"`).join(", ") || "none"}.`,
    response: `${lat.toFixed(5)}, ${lng.toFixed(5)}: ${Math.round(distanceMeters(middle, fix))} meters from the GPS position.`,
    model: "calculation",
    success: true,
  });
}
