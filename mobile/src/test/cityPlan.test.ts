import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { canSee, doorAt, drawCityPlan, loadCityPlan, look, streetBetween, toLatLng } from "../../server/utils/cityPlan";
import { BOOKS_DOOR, citySquareOf, IN_FRONT, PLAN, TOWN } from "./elmStreet";

test("the plan knows walls, the road and door numbers", () => {
  assert.equal(PLAN.surfaceAt({ east: 0, north: 0 }), "road");
  assert.equal(PLAN.surfaceAt(IN_FRONT), "open");
  assert.equal(PLAN.surfaceAt({ east: 0, north: 15 }), "building");
  assert.deepEqual(look(PLAN, IN_FRONT, 0, 40), { wall: 3, road: null });
  const { wall, road } = look(PLAN, IN_FRONT, 180, 40);
  assert.ok(road !== null && road <= 2 && wall !== null && wall >= 15, "across the road stands another row of shops");
  assert.ok(canSee(PLAN, IN_FRONT, BOOKS_DOOR.point), "a door point just inside its own wall can be seen");
  assert.ok(!canSee(PLAN, { east: 0, north: 40 }, BOOKS_DOOR.point), "but not from behind the building");
});

test("an address is matched by number and street, wherever the number stands in it", () => {
  assert.equal(doorAt(PLAN, "Elm & Oak, 107 Elm Street, Sometown")?.number, "107");
  assert.equal(doorAt(PLAN, "106 Oak St, Sometown"), undefined);
  const { lat, lng } = toLatLng(TOWN, { east: 0, north: 9 });
  const numbered = drawCityPlan({
    ...citySquareOf(TOWN), doors: [{ house_number: "101", street_name: "23", bin: "1", the_geom: { type: "Point", coordinates: [lng, lat] } }],
  }, TOWN);
  assert.equal(doorAt(numbered, "101 W 23rd St, New York")?.number, "101");
  assert.equal(doorAt(numbered, "101 W 24th St, New York"), undefined);
});

test("standing at the curb is not across the street", () => {
  assert.ok(!streetBetween(PLAN, { east: 0, north: 3 }, BOOKS_DOOR.point), "two metres into the road, on the store's side");
  assert.ok(streetBetween(PLAN, { east: 0, north: -6 }, BOOKS_DOOR.point), "on the other sidewalk");
});

test("the city is asked for a fixed square, once, and never learns where the user is", async t => {
  const town = { lat: 42.01, lng: -73.01 };
  const square = citySquareOf(town);
  const asked: string[] = [];
  let fails = true;
  t.mock.method(axios, "get", async (_url: string, { params }: any) => {
    if (fails) throw new Error("socket hang up");
    asked.push(JSON.stringify(params));
    return { data: params.$select.startsWith("street_name") ? square.streets : params.$select.startsWith("bin") ? square.buildings : square.doors };
  });
  await assert.rejects(loadCityPlan(town), /socket hang up/);
  fails = false; // A failed download is not kept.
  const here = await loadCityPlan({ lat: 42.0113, lng: -73.0117 });
  const there = await loadCityPlan({ lat: 42.0087, lng: -73.0084 });
  assert.deepEqual([here.doors.length, there.doors.length], [14, 14]);
  assert.equal(asked.length, 3, "streets, buildings and doors, for both users together");
  assert.doesNotMatch(asked.join(), /42\.0113|42\.0087|73\.0117|73\.0084/);
});
