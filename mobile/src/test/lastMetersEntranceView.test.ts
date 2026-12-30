import assert from "node:assert/strict";
import test from "node:test";
import { cameraSearchPoints, entranceOnPlan, entranceViews, readEntranceReply } from "../../server/services/lastMetersEntranceView";
import { bearing, doorAt, turnBetween } from "../../server/utils/cityPlan";
import { BOOKS, BOOKS_DOOR, CAMERAS, DOOR_IN_STREET_VIEW, PLAN, storeInStreetView } from "./elmStreet";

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

test("a line just past the last wall still means that wall", () => {
  const camera = { panoId: "oak", point: { east: 80, north: 40 }, ageYears: 1 };
  const past = turnBetween(0, bearing(camera.point, { east: 70, north: 9 })) - 4;
  assert.ok(entranceOnPlan(PLAN, LAST_SHOP, { camera, heading: past }, { degrees: 0, door: false })!.point.east < 72);
});
