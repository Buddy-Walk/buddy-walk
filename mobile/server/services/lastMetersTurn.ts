import { bearing, distanceMeters, streetBetween, turnBetween, type CityPlan } from "../utils/cityPlan";
import type { Entrance } from "./lastMetersEntranceView";
import type { LastMetersTrial } from "./lastMetersTrial";
import type { Spot } from "./lastMetersUserPosition";

// Step 3: one turn. It is the direction from the user to the entrance minus the
// compass, worked out for every spot the user may stand on. A blind user cannot
// check a guess, so only what most of the spots agree on is ever said.

/** The entrance may be this far to either side of straight ahead after the turn. */
const SAME_WAY_DEGREES = 45;
/** The part of the spots that must agree: 8 out of 10. */
const MOST_SPOTS = 0.8;

export interface Turn {
  /** Right of where the photo was pointed, or left when negative. Null when the spots do not agree. */
  degrees: number | null;
  /** The part of the spots that agree on the direction they agree on most. */
  agree: number;
  /**
   * Most of the spots are nearer to the entrance than this. The exact distance
   * is not known: on past Trials every distance taken from the GPS was wrong.
   */
  withinMeters: number;
  /** The part of the spots with a street between them and the entrance. Null when there is no street plan to tell. */
  acrossStreet: number | null;
}

/** `heading` is the compass when the photo was taken. */
export function decideTurn(plan: CityPlan, spots: readonly Spot[], entrance: Pick<Entrance, "spots">, heading: number): Turn {
  const weightAt = new Float64Array(360);
  const distances: { meters: number; weight: number }[] = [];
  let acrossStreet = 0;
  for (const spot of spots) for (const place of entrance.spots) {
    const weight = spot.weight * place.share;
    weightAt[Math.floor((bearing(spot.point, place.point) - heading + 720) % 360)] += weight;
    distances.push({ meters: distanceMeters(spot.point, place.point), weight });
    if (streetBetween(plan, spot.point, place.point)) acrossStreet += weight;
  }
  /** What lies within 45 degrees of a direction: how much, and how far its middle is from that direction. */
  const around = (degrees: number) => {
    let [weight, off] = [0, 0];
    weightAt.forEach((here, i) => {
      const away = turnBetween(degrees, i + 0.5);
      if (Math.abs(away) <= SAME_WAY_DEGREES) { weight += here; off += here * away; }
    });
    return { weight, middle: turnBetween(0, degrees + off / (weight || 1)) };
  };
  const best = Array.from({ length: 360 }, (_, degrees) => around(degrees)).reduce((a, b) => (b.weight > a.weight + 1e-9 ? b : a));
  const degrees = Math.round(best.middle);
  const agree = around(degrees).weight;

  distances.sort((a, b) => a.meters - b.meters);
  let passed = 0;
  const withinMeters = distances.find(({ weight }) => (passed += weight) >= MOST_SPOTS)?.meters ?? 0;
  return { degrees: agree >= MOST_SPOTS ? degrees : null, agree, withinMeters, acrossStreet: plan.streets.length ? acrossStreet : null };
}

/** Logs the turn, so that a reviewer sees why there was one or not. */
export function logTurn(trial: Pick<LastMetersTrial, "step">, { degrees, agree, withinMeters, acrossStreet }: Turn, entrance: Pick<Entrance, "source">): void {
  // Rounded down, so that a log never says 8 of 10 agree when there were too few for a turn.
  const outOfTen = (share: number) => `${Math.floor(share * 10 + 0.01)} of 10`;
  trial.step({
    name: "turn",
    prompt: "The direction from the user to the entrance, minus the compass. A turn is only given when at least 8 of 10 spots the user may stand on agree.",
    response: `${degrees === null ? "NO_TURN" : `TURN: ${degrees} degrees`} (${outOfTen(agree)} spots agree). ` +
      `Within ${Math.round(withinMeters)} meters. ` +
      `Street in between: ${acrossStreet === null ? "unknown" : outOfTen(acrossStreet)}. Entrance from: ${entrance.source}.`,
    model: "calculation",
    success: degrees !== null,
    ...(degrees === null && { error: "The spots the user may stand on give different turns." }),
  });
}
