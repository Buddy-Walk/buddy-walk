import assert from "node:assert/strict";
import test from "node:test";
import { buildClosedNowNotice, buildLastMetersSourceNote, formatLastMetersDistance } from "../../server/utils/lastMetersNavigation";
import { buildLastMetersTurnInstruction } from "../utils/turnInstruction";

test("buildLastMetersTurnInstruction always chooses the shortest safe turn", () => {
  assert.equal(
    buildLastMetersTurnInstruction(225, 315),
    "Turn 90 degrees to your right."
  );
  assert.equal(
    buildLastMetersTurnInstruction(315, 0),
    "Turn 45 degrees to your right."
  );
  assert.equal(
    buildLastMetersTurnInstruction(45, 315),
    "Turn 90 degrees to your left."
  );
  assert.equal(
    buildLastMetersTurnInstruction(0, 180),
    "Turn around 180 degrees without moving forward."
  );
  assert.equal(
    buildLastMetersTurnInstruction(90, 90),
    "No turn needed. Keep facing forward."
  );
});

test("buildLastMetersTurnInstruction rejects non-finite headings", () => {
  assert.throws(() => buildLastMetersTurnInstruction(Number.NaN, 45));
  assert.throws(() => buildLastMetersTurnInstruction(0, Number.POSITIVE_INFINITY));
});

test("raw headings near a sector boundary do not flip between left and right", () => {
  // Starbucks 9/11 and 9/14: snapping 67 -> 45 and 68 -> 90 used to say "45 right".
  assert.equal(buildLastMetersTurnInstruction(67, 68), "No turn needed. Keep facing forward.");
  assert.equal(buildLastMetersTurnInstruction(68, 67), "No turn needed. Keep facing forward.");
  assert.equal(buildLastMetersTurnInstruction(355, 5), "No turn needed. Keep facing forward.");
});

test("small corrections use slight-turn wording", () => {
  assert.equal(
    buildLastMetersTurnInstruction(100, 75),
    "Turn slightly to your left, about 25 degrees."
  );
  assert.equal(
    buildLastMetersTurnInstruction(350, 22),
    "Turn slightly to your right, about 30 degrees."
  );
  assert.equal(buildLastMetersTurnInstruction(0, 62), "Turn 60 degrees to your right.");
});

test("distances are said in round numbers", () => {
  assert.deepEqual([1, 4, 14, 27, 66, 335, 2_000].map(formatLastMetersDistance),
    ["5 feet", "15 feet", "50 feet", "90 feet", "200 feet", "1,100 feet", "1.2 miles"]);
});

test("Last Meters answers cite their source and Google's closed status", () => {
  assert.equal(buildLastMetersSourceNote(null), " Source: Google Maps.");
  assert.equal(
    buildLastMetersSourceNote("2016-09"),
    " Source: Google Maps and Street View imagery from 2016-09."
  );
  assert.equal(buildLastMetersSourceNote(undefined), " Source: Google Maps and Street View.");
  assert.equal(buildClosedNowNotice("The UPS Store"), " Google Maps lists The UPS Store as closed right now.");
  assert.equal(buildClosedNowNotice("Citi", true), " Google Maps lists Citi as temporarily closed.");
});
