import assert from "node:assert/strict";
import test from "node:test";
import {
  parseBuildingGeometry,
  selectNearestEntrance,
  usesBuildingEntrances,
} from "../../server/utils/buildingEntrances";

const geocodeResult = {
  buildings: [{ place_id: "building-1" }],
  entrances: [
    { location: { lat: 40.7135, lng: -74.0158 }, entrance_tags: [], building_place_id: "building-1" },
    { location: { lat: 40.7125, lng: -74.0158 }, entrance_tags: ["PREFERRED"], building_place_id: "building-1" },
    { location: { latitude: 40.713, longitude: -74.0165 } },
    { location: { lat: "bad" } },
  ],
};

test("parseBuildingGeometry reads entrances and building ids", () => {
  const geometry = parseBuildingGeometry(geocodeResult);
  assert.equal(geometry.entrances.length, 3);
  assert.deepEqual(geometry.entrances[1].tags, ["PREFERRED"]);
  assert.equal(geometry.entrances[0].buildingPlaceId, "building-1");
  assert.deepEqual(geometry.buildingPlaceIds, ["building-1"]);
  assert.deepEqual(parseBuildingGeometry(undefined), { entrances: [], buildingPlaceIds: [] });
});

test("selectNearestEntrance picks the door nearest the user", () => {
  const { entrances } = parseBuildingGeometry(geocodeResult);
  const northSide = { lat: 40.7137, lng: -74.0158 };
  const nearest = selectNearestEntrance(northSide, entrances);
  assert.ok(nearest);
  assert.equal(nearest.entrance.location.lat, 40.7135);
  assert.ok(nearest.distanceMeters < 30);
  assert.equal(selectNearestEntrance(northSide, []), null);
});

test("selectNearestEntrance prefers a PREFERRED door within 10 meters of the nearest", () => {
  const entrances = [
    { location: { lat: 40.7130, lng: -74.0158 }, tags: [] },
    { location: { lat: 40.71305, lng: -74.0158 }, tags: ["PREFERRED"] },
  ];
  const nearest = selectNearestEntrance({ lat: 40.7129, lng: -74.0158 }, entrances);
  assert.deepEqual(nearest?.entrance.tags, ["PREFERRED"]);
});

test("usesBuildingEntrances only applies to the building itself or large venues", () => {
  const geometry = parseBuildingGeometry(geocodeResult);
  assert.equal(usesBuildingEntrances("building-1", ["establishment"], geometry), true);
  assert.equal(usesBuildingEntrances("shop-1", ["shopping_mall", "establishment"], geometry), true);
  assert.equal(usesBuildingEntrances("shop-2", ["cafe", "food"], geometry), false);
});
