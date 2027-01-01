import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { comparisonRequest, readComparison } from "../../server/services/lastMetersPhotoComparison";
import { takeEntrancePictures } from "../../server/services/lastMetersStreetView";
import { BOOKS, CAMERAS, entranceInPhoto } from "./elmStreet";
import { setTestEnv } from "./testEnv";

test("an entrance fills the pictures from near, and from far away what the model pointed to stays in them", async t => {
  setTestEnv(t, { GOOGLE_MAPS_API_KEY: "test-maps" });
  const asked: any[] = [];
  t.mock.method(axios, "get", async (_url: string, { params }: any) => { asked.push(params); return { data: Buffer.from("picture") }; });
  for (const meters of [6, 14, 36]) await takeEntrancePictures({ camera: CAMERAS[0], heading: -10 }, meters);
  assert.deepEqual(asked.map(({ fov }) => fov), [80, 45, 40, 20, 40, 20]);
  assert.ok(asked.every(({ heading, size }) => heading === 350 && size === "640x640"));
});

test("the question shows the entrance in Street View first, then the photo, and never says where the user is", () => {
  const { messages } = comparisonRequest(["street-1", "street-2"], ["whole", "1", "2", "3", "4", "5"], BOOKS);
  const parts = messages[1].content as { text?: string; image_url?: { url: string; detail: string } }[];
  assert.deepEqual(parts.map(({ text, image_url }) => text ?? image_url!.url), [
    'The place: "Corner Books" (book store), 106 Elm St, Sometown.',
    "--- STREET VIEW ---", "street-1", "--- STREET VIEW, CLOSER ---", "street-2",
    "--- WHOLE PHOTO ---", "whole", "--- PART 1 ---", "1", "--- PART 2 ---", "2", "--- PART 3 ---", "3", "--- PART 4 ---", "4", "--- PART 5 ---", "5",
  ]);
  assert.ok(parts.every(({ image_url }) => !image_url || image_url.detail === "high"));
  assert.doesNotMatch(JSON.stringify(messages), /-?\d{2}\.\d{3,}/, "no coordinates");
});

for (const { name, answer, sighting } of [
  { name: "the same door, right of the middle", answer: entranceInPhoto("yes", "..fEE", "few_steps"), sighting: { degrees: 18, doorSeen: true, howFar: "few_steps" } },
  { name: "the same front, without its door", answer: entranceInPhoto("yes", "ff..."), sighting: { degrees: -18, doorSeen: false, howFar: "cannot_tell" } },
  { name: "a door that only looks alike", answer: entranceInPhoto("unsure", "..E.."), sighting: undefined },
  { name: "another door", answer: entranceInPhoto("no", "..E.."), sighting: undefined },
]) {
  test(`the comparison is read: ${name}`, () => assert.deepEqual(readComparison(answer), sighting));
}

test("a comparison that leaves out the parts is an error", () => {
  assert.throws(() => readComparison(JSON.stringify({ same_front: "yes", how_far: "few_steps" })), /asked-for format/);
});
