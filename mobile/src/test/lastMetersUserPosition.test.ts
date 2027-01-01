import assert from "node:assert/strict";
import test from "node:test";
import { locateUser, middleSpot, type Landmark, type Spot } from "../../server/services/lastMetersUserPosition";
import { distanceMeters } from "../../server/utils/cityPlan";
import { PLAN } from "./elmStreet";

const PHONE = { point: { east: 0, north: 0 }, accuracyMeters: 12, heading: 0 };
const share = (spots: readonly Spot[], where: (spot: Spot) => boolean) => spots.filter(where).reduce((sum, { weight }) => sum + weight, 0);

test("nobody stands inside a building", () => {
  const spots = locateUser(PLAN, { ...PHONE, point: { east: 0, north: 14 } }, []);
  assert.ok(Math.abs(share(spots, () => true) - 1) < 1e-3, "the weights add up to 1");
  assert.ok(share(spots, ({ point }) => PLAN.surfaceAt(point) === "building") < 0.2);
});

test("signs across the road show how far along the street the user is", () => {
  // The user stands at 30 m east, on the north side, facing south. The phone says 12 m east.
  const landmark = (number: string, degrees: number): Landmark =>
    ({ text: number, degrees, places: [PLAN.doors.find(door => door.number === number)!.point], spreadMeters: 3, wrong: 0.2 });
  const phone = { ...PHONE, point: { east: 12, north: 0 }, heading: 175 };
  const real = { east: 30, north: 6 };
  const [without, withSigns] = [[], [landmark("109", 30), landmark("111", -30)]].map(landmarks =>
    distanceMeters(middleSpot(locateUser(PLAN, phone, landmarks)), real));
  assert.ok(without > 15 && withSigns < 11, `${without.toFixed(1)} m off without the signs, ${withSigns.toFixed(1)} m with them`);
});

test("one misread sign does not overrule the phone", () => {
  const sign: Landmark = { text: "Bank", degrees: 0, places: [{ east: 60, north: 10 }], spreadMeters: 8, wrong: 0.3 };
  assert.ok(distanceMeters(middleSpot(locateUser(PLAN, PHONE, [])), middleSpot(locateUser(PLAN, PHONE, [sign]))) < 8);
});
