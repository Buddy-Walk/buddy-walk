import assert from "node:assert/strict";
import test from "node:test";
import { doorNumberLandmarks, photoSignsRequest, readPhotoSigns, type PhotoSign } from "../../server/services/lastMetersSigns";
import { IN_FRONT, PLAN, signsInPhoto } from "./elmStreet";

test("signs are read without telling the model the place, the compass or the position", () => {
  assert.doesNotMatch(JSON.stringify(photoSignsRequest(["data:image/jpeg;base64,AAAA"]).messages), /Corner Books|Elm|-?\d{2}\.\d{3,}/);
});

test("a sign read whole and in parts is one sign, with the side of the parts it is in", () => {
  const signs = readPhotoSigns(signsInPhoto(
    [{ text: "Flower Shop", kind: "shop_name" }, { text: "Nike", kind: "advert" }],
    [[], [], [], [{ text: "FLOWER", kind: "shop_name" }], [{ text: "Flower Shop", kind: "shop_name" }]]));
  assert.deepEqual(signs.map(({ text }) => text), ["Flower Shop", "Nike"]);
  assert.ok(signs[0].degrees! > 10 && signs[0].degrees! < 30, `right of the middle, got ${signs[0].degrees}`);
  assert.equal(signs[1].degrees, null, "read in no part, so the side is unknown");
  assert.throws(() => readPhotoSigns("{}"), /asked-for format/);
});

test("door numbers that contain each other are different signs", () => {
  const signs = readPhotoSigns(signsInPhoto([{ text: "10", kind: "building_number" }, { text: "109", kind: "building_number" }]));
  assert.deepEqual(signs.map(({ text }) => text), ["10", "109"]);
});

const sign = (text: string, kind: PhotoSign["kind"], degrees: number | null = 0): PhotoSign => ({ text, kind, degrees });

test("a door number is found on the city's plan, when it is near", () => {
  const numbers = (...signs: PhotoSign[]) => doorNumberLandmarks(PLAN, IN_FRONT, signs).map(({ text, places }) => [text, places.length]);
  assert.deepEqual(numbers(sign("109", "building_number"), sign("999", "building_number"), sign("107", "shop_name"), sign("111", "building_number", null)), [["109", 1]]);
  assert.deepEqual(doorNumberLandmarks(PLAN, { east: 0, north: 200 }, [sign("109", "building_number")]), []);
});
