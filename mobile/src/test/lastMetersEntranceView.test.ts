import assert from "node:assert/strict";
import test from "node:test";
import {
  cameraSearchPoints, entranceAt, entranceOnPlan, entranceViews, readEntranceReply, viewOfPoint,
} from "../../server/services/lastMetersEntranceView";
import { decideTurn, logTurn } from "../../server/services/lastMetersTurn";
import { bearing, doorAt, emptyCityPlan, turnBetween } from "../../server/utils/cityPlan";
import { BOOKS, BOOKS_DOOR, CAMERAS, DOOR_IN_STREET_VIEW, IN_FRONT, PLAN, storeInStreetView, TOWN } from "./elmStreet";

const LAST_SHOP = doorAt(PLAN, "112 Elm St")!;

test("the camera looks at the door from the street, first from in front and then from both sides", () => {
  const views = entranceViews(PLAN, BOOKS_DOOR, CAMERAS, 0);
  assert.equal(views[0].camera.panoId, "camera0");
  assert.ok(Math.abs(turnBetween(0, views[0].heading)) < 1, "faces north");
  assert.equal(new Set(views.map(view => view.camera.panoId)).size, 3);
  assert.deepEqual(entranceViews(PLAN, BOOKS_DOOR, [{ panoId: "behind", point: { east: 0, north: 45 }, ageYears: 1 }], 0), []);
});

test("a store on a corner is also looked for from the other street", () => {
  const cameras = [{ panoId: "elm", point: { east: 60, north: 0 }, ageYears: 1 }, { panoId: "oak", point: { east: 80, north: 17 }, ageYears: 1 }];
  const views = entranceViews(PLAN, LAST_SHOP, cameras, 0);
  assert.deepEqual(views.map(({ camera }) => camera.panoId), ["elm", "oak"]);
  assert.ok(Math.abs(turnBetween(270, views[1].heading)) < 15, "faces the wall on Oak Avenue");
  assert.ok(cameraSearchPoints(PLAN, LAST_SHOP).some(({ east }) => Math.abs(east - 80) < 1), "cameras on Oak Avenue are asked for");
});

for (const { name, fields, sighting } of [
  { name: "its own name above a door", fields: {}, sighting: { degrees: 0, door: true } },
  { name: "its own sign, when no door is visible", fields: { points_to: "sign" }, sighting: { degrees: 0, door: false } },
  { name: "another shop's name", fields: { evidence: "Elm Pharmacy" }, sighting: undefined },
  { name: "another door number", fields: { identified_by: "building_number", evidence: "108" }, sighting: undefined },
  { name: "a front that only fits the kind of place", fields: { answer: "unsure" }, sighting: undefined },
  { name: "no picture named", fields: { picture: "none" }, sighting: undefined },
]) {
  test(`the entrance in Street View: ${name}`, () => {
    assert.deepEqual(readEntranceReply(storeInStreetView({ ...DOOR_IN_STREET_VIEW, ...fields }), BOOKS), sighting);
  });
}

test("the door is put where the camera's line meets the wall", () => {
  const [view] = entranceViews(PLAN, BOOKS_DOOR, CAMERAS, 0);
  const right = readEntranceReply(storeInStreetView({ ...DOOR_IN_STREET_VIEW, picture: "C", third: "left" }), BOOKS)!;
  const entrance = entranceOnPlan(PLAN, BOOKS_DOOR, view, right)!;
  assert.equal(entrance.source, "street_view_door");
  assert.ok(entrance.point.east > 3 && entrance.point.east < 8 && Math.abs(entrance.point.north - 9) < 1.5, JSON.stringify(entrance.point));
  assert.equal(entranceOnPlan(PLAN, BOOKS_DOOR, { ...view, heading: 90 }, { degrees: 0, door: true }), undefined, "along the street there is no wall");
});

test("the entrance that Google lists is looked at by the nearest camera that can see it", () => {
  const door = { east: 0, north: 9 };
  const from = (...cameras: Parameters<typeof viewOfPoint>[2]) => viewOfPoint(PLAN, door, cameras, 0)?.camera.panoId;
  const [front, beside, old, behind, near] = [
    { panoId: "front", point: { east: 1, north: 0 }, ageYears: 1 }, { panoId: "beside", point: { east: 12, north: 0 }, ageYears: 1 },
    { panoId: "old", point: { east: 0, north: 0 }, ageYears: 12 }, { panoId: "behind", point: { east: 0, north: 30 }, ageYears: 1 },
    { panoId: "near", point: { east: 0, north: 6 }, ageYears: 1 },
  ];
  assert.equal(from(beside, front), "front");
  assert.equal(from(old, beside), "beside", "a new picture from a little farther is better than an old one");
  assert.equal(from(behind, near), undefined, "a building in between, and too close to see a front");
  assert.ok(Math.abs(turnBetween(viewOfPoint(PLAN, door, [front], 15)!.heading, 15 - 6.3)) < 0.5, "turned by 15 degrees");
});

test("without the city's plan, the wall runs through the entrance that Google lists", () => {
  const door = { number: "", street: "", building: "", point: { east: 0, north: 9 } };
  const plan = emptyCityPlan(TOWN);
  const view = viewOfPoint(plan, door.point, [CAMERAS[4]], 0)!;
  const at = (degrees: number) => entranceOnPlan(plan, door, view, { degrees, door: true })!;
  assert.ok(Math.abs(at(0).point.east) < 0.1 && Math.abs(at(0).point.north - 9) < 0.1);
  assert.ok(Math.abs(at(30).point.east - 9 * Math.tan(Math.PI / 6)) < 0.1 && Math.abs(at(30).point.north - 9) < 0.1, "to the right along the wall");
  assert.equal(at(0).spots.length, 5, "no other parts of a wall are known");
  // A street in between is then unknown, not absent.
  assert.equal(decideTurn(plan, [{ point: { east: 25, north: 6 }, weight: 1 }], at(0), 200).acrossStreet, null);
});

test("a line just past the last wall still means that wall", () => {
  const camera = { panoId: "oak", point: { east: 80, north: 40 }, ageYears: 1 };
  const past = turnBetween(0, bearing(camera.point, { east: 70, north: 9 })) - 4;
  assert.ok(entranceOnPlan(PLAN, LAST_SHOP, { camera, heading: past }, { degrees: 0, door: false })!.point.east < 72);
});

test("the turn is the direction to the entrance minus the compass, when most spots agree on it", () => {
  const entrance = entranceAt(PLAN, BOOKS_DOOR, { east: 0, north: 8 }, "street_view_door");
  const at = (point: { east: number; north: number }, weight: number) => ({ point, weight });
  const east = { east: 25, north: 6 };
  const turn = decideTurn(PLAN, [at(east, 1)], entrance, 200);
  assert.ok(Math.abs(turn.degrees! - 75) <= 5 && turn.agree > 0.95, JSON.stringify(turn));
  assert.ok(turn.withinMeters > 24 && turn.withinMeters < 32 && turn.acrossStreet === 0);

  // One spot in ten on the other side of the door changes nothing. Three in ten do.
  const west = { east: -25, north: 6 };
  assert.ok(Math.abs(decideTurn(PLAN, [at(east, 0.9), at(west, 0.1)], entrance, 200).degrees! - 75) <= 5);
  assert.equal(decideTurn(PLAN, [at(east, 0.7), at(west, 0.3)], entrance, 200).degrees, null);
  // From the other sidewalk there is a street in between.
  assert.ok(decideTurn(PLAN, [at({ east: 0, north: -7 }, 1)], entrance, 0).acrossStreet > 0.95);
});

test("the city's point for a door number is less sure than a door seen in Street View", () => {
  const agree = (source: "street_view_door" | "door_number") =>
    decideTurn(PLAN, [{ point: { east: 14, north: 6 }, weight: 1 }], entranceAt(PLAN, BOOKS_DOOR, { east: 0, north: 8 }, source), 270).agree;
  assert.ok(agree("street_view_door") > agree("door_number"));
  assert.equal(decideTurn(PLAN, [{ point: IN_FRONT, weight: 1 }], entranceAt(PLAN, BOOKS_DOOR, { east: 0, north: 8 }, "door_number"), 0).degrees, null);
});

test("the log only says that 8 of 10 spots agree when that is enough for a turn", () => {
  const entrance = entranceAt(PLAN, BOOKS_DOOR, { east: 0, north: 8 }, "street_view_door");
  const logged = (agree: number) => {
    let response = "";
    logTurn({ step: step => { response = step.response; } }, { degrees: agree >= 0.8 ? 90 : null, agree, withinMeters: 20, acrossStreet: 0 }, entrance);
    return response;
  };
  assert.match(logged(0.77), /^NO_TURN \(7 of 10 spots agree\)/);
  assert.match(logged(0.8), /^TURN: 90 degrees \(8 of 10 spots agree\)/);
  assert.match(logged(0.9995), /\(10 of 10 spots agree\)/);
});
