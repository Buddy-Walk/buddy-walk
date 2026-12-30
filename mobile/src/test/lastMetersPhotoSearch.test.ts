import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import OpenAI from "openai";
import sharp from "sharp";
import { cutPhoto } from "../../server/services/lastMetersPhotoParts";
import { photoSearchRequest, readSighting, searchPhoto } from "../../server/services/lastMetersPhotoSearch";
import { storeInPhoto } from "./elmStreet";
import { setTestEnv } from "./testEnv";

const PLACE = { placeName: "Target", placeAddress: "310 Test Street, New York", types: ["department_store", "establishment", "point_of_interest", "store"] };

/** Six upright stripes, so each part of the photo should hold two of them. */
const stripes = async () => {
  const pixels = Buffer.alloc(600 * 300 * 3);
  for (let i = 0; i < pixels.length; i++) pixels[i] = Math.floor((Math.floor(i / 3) % 600) / 100) * 40 + 20;
  const jpeg = await sharp(pixels, { raw: { width: 600, height: 300, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
};

test("the photo is sent whole, then in five overlapping parts from left to right", async () => {
  const images = await cutPhoto(await stripes());
  assert.equal(images.length, 6);
  const shades = await Promise.all(images.map(async image => {
    const { data, info } = await sharp(Buffer.from(image.split(",")[1], "base64")).greyscale().raw().toBuffer({ resolveWithObject: true });
    return [0.25, 0.75].map(x => Math.round((data[Math.floor(info.height / 2) * info.width + Math.floor(x * info.width)] - 20) / 40));
  }));
  assert.deepEqual(shades, [[1, 4], [0, 1], [1, 2], [2, 3], [3, 4], [4, 5]]);
});

test("the question names the place and never says where the user is", async () => {
  const request = photoSearchRequest(await cutPhoto(await stripes()), PLACE);
  const text = JSON.stringify(request.messages).replace(/data:image[^"]+/g, "");
  assert.match(text, /The place: \\"Target\\" \(department store, store\), 310 Test Street, New York\./);
  assert.doesNotMatch(text, /-?\d{2}\.\d{3,}/, "no coordinates");
  assert.equal(text.match(/"detail":"high"/g)?.length, 6);
  assert.match(JSON.stringify(photoSearchRequest([], { ...PLACE, types: ["establishment"] }).messages), /The place: \\"Target\\", 310/);
});

for (const { name, place, types, answer, sighting } of [
  { name: "a brand's logo", answer: storeInPhoto("yes", "brand", "Target", "EEEEE"), sighting: { degrees: 0, doorSeen: true } },
  { name: "a door left of the storefront", answer: storeInPhoto("yes", "name", "TARGET", "EEfff"), sighting: { degrees: -18, doorSeen: true } },
  { name: "only the storefront, at the right edge", answer: storeInPhoto("yes", "name", "TARGET", "....f"), sighting: { degrees: 23, doorSeen: false } },
  { name: "two separate fronts", answer: storeInPhoto("yes", "name", "TARGET", "f...f"), sighting: { degrees: null, doorSeen: false } },
  { name: "no part that shows it", answer: storeInPhoto("yes", "name", "TARGET"), sighting: { degrees: null, doorSeen: false } },
  { name: "its door number", answer: storeInPhoto("yes", "building_number", "310 TEST STREET", "..E.."), sighting: { degrees: 0, doorSeen: true } },
  { name: "the short name on its sign", place: "Popeyes Louisiana Kitchen", answer: storeInPhoto("yes", "name", "POPEYES", "..E.."), sighting: { degrees: 0, doorSeen: true } },
  { name: "a name without the branch Google adds", place: "Xi'an Famous Foods 西安名吃 | Seaport", answer: storeInPhoto("yes", "name", "XI'AN FAMOUS FOODS.", "fffff"), sighting: { degrees: 0, doorSeen: false } },
  { name: "a sign that goes on after the name", place: "Elm College, CUNY (Student Center)", answer: storeInPhoto("yes", "name", "ELM COLLEGE THE CITY UNIVERSITY OF NEW YORK", "..E.."), sighting: { degrees: 0, doorSeen: true } },
  { name: "its name and kind in one word", place: "Citi", types: ["atm", "bank"], answer: storeInPhoto("yes", "name", "citibank", "..E.."), sighting: { degrees: 0, doorSeen: true } },
  { name: "how far away it is", answer: storeInPhoto("yes", "name", "TARGET", "..E..", "across_the_road"), sighting: { degrees: 0, doorSeen: true, howFar: "across_the_road" } },
  { name: "a distance that was not asked for", answer: storeInPhoto("yes", "name", "TARGET", "..E..", "30 metres"), sighting: { degrees: 0, doorSeen: true } },
  { name: "another door number", answer: storeInPhoto("yes", "building_number", "1310 TEST STREET", "..E.."), sighting: undefined },
  { name: "writing that is not its name", answer: storeInPhoto("yes", "name", "hiring holiday helpers", "fffff"), sighting: undefined },
  { name: "a name that only begins the same way", place: "Citi", types: ["atm", "bank"], answer: storeInPhoto("yes", "name", "CITIZENS BANK", "..E.."), sighting: undefined },
  { name: "the kind of place without its name", place: "Joe's Pizza", types: ["restaurant"], answer: storeInPhoto("yes", "name", "PIZZA RESTAURANT", "..E.."), sighting: undefined },
  { name: "the kind of place, when the name has no Latin letters", place: "西安名吃", types: ["restaurant"], answer: storeInPhoto("yes", "name", "RESTAURANT", "..E.."), sighting: undefined },
  { name: "a yes that names nothing", answer: storeInPhoto("yes", "nothing", "", "EEEEE"), sighting: undefined },
  { name: "a place that only fits the kind", answer: storeInPhoto("unsure", "nothing", "", "..EE."), sighting: undefined },
  { name: "another street", answer: storeInPhoto("no"), sighting: undefined },
]) {
  test(`the photo reply is read: ${name}`, () => {
    assert.deepEqual(readSighting(answer, { ...PLACE, placeName: place ?? PLACE.placeName, types: types ?? PLACE.types }), sighting && { howFar: "cannot_tell", ...sighting });
  });
}

/** Search a photo while OpenAI answers `content`, and collect what the Trial logs. */
async function search(t: TestContext, content: string | Error) {
  setTestEnv(t, { OPENAI_API_KEY: "test-openai" });
  const calls: { request: any; options: any }[] = [];
  t.mock.method(OpenAI.Chat.Completions.prototype, "create", async (request: any, options: any) => {
    calls.push({ request, options });
    if (content instanceof Error) throw content;
    return { choices: [{ message: { content } }], usage: { total_tokens: 42 } };
  });
  const steps: any[] = [];
  const found = await searchPhoto({ step: step => { steps.push(step); } }, await cutPhoto(await stripes()), PLACE);
  return { found, steps, calls };
}

test("a photo that shows the destination is logged with the reply behind it", async t => {
  const answer = storeInPhoto("yes", "brand", "Target", "EEEEE");
  const { found, steps, calls } = await search(t, answer);
  assert.deepEqual(found, { degrees: 0, doorSeen: true, howFar: "cannot_tell" });
  assert.equal(steps.length, 1);
  const [{ prompt, durationMs, ...step }] = steps;
  assert.deepEqual(step, { name: "destination_in_photo", model: "gpt-4o", response: answer, success: true, error: undefined, tokenCount: 42 });
  assert.match(prompt, /The place: "Target"/);
  assert.ok(Number.isFinite(durationMs));
  assert.deepEqual(calls[0].options, { timeout: 12_000, maxRetries: 0 }, "a slow answer must not hold up the run");
});

for (const { name, content, error } of [
  { name: "the destination is not in it", content: storeInPhoto("no"), error: /Nothing in the pictures identifies/ },
  { name: "OpenAI does not answer", content: new Error("Request timed out."), error: /timed out/ },
  { name: "the reply is cut off", content: storeInPhoto("yes").slice(0, 40), error: /JSON/ },
  { name: "the reply leaves out the parts", content: JSON.stringify({ place_in_photo: "yes", identified_by: "name", evidence: "TARGET" }), error: /asked-for format/ },
]) {
  test(`the run goes on without the photo when ${name}`, async t => {
    const { found, steps } = await search(t, content);
    assert.equal(found, undefined);
    assert.equal(steps.length, 1);
    assert.equal(steps[0].success, false);
    assert.match(steps[0].error, error);
  });
}
