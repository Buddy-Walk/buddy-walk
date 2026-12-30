import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { LastMetersService } from "../../server/services/lastMetersService";
import { lastMetersTestLogService } from "../../server/services/lastMetersTestLog";
import type { LastMetersModule } from "../utils/lastMetersProgress";
import { BOOKS, DOOR_IN_STREET_VIEW, elmStreet, entranceInPhoto, placeAt, runOnElmStreet, signsInPhoto, storeInPhoto, storeInStreetView } from "./elmStreet";

// Whole Last Meters runs on Elm Street. lastMetersExits.test.ts has one run for
// every way a run can end; these check what the three steps do together.

const NUMBER_105 = { text: "105", kind: "building_number" };

test("a door without a name is the entrance when Street View shows the same one", async t => {
  // Two metres from the door and without a compass, the map gives no direction.
  const world = { ...await elmStreet(), phone: { east: 2, north: 6 }, gpsAccuracyMeters: 15, heading: undefined };
  assert.equal((await runOnElmStreet(t, world)).body.warning, "direction_unclear");

  world.replies.entrance_in_photo = entranceInPhoto("yes", "..EE.", "few_steps");
  const { body, row, step, sent } = await runOnElmStreet(t, world);
  assert.deepEqual([body.entranceGuidance.degrees, body.entranceGuidance.what, body.entranceGuidance.howFar], [6, "The entrance of Corner Books", "a few steps"]);
  assert.deepEqual(row.dataSources.slice(2), ["street_view_panorama", "user_photo"], "neither the GPS nor the compass");

  // The camera that showed the store looks at its entrance once more. It is 9 m away and shows 10 m of the wall, then 5 m.
  const entrance = sent.filter(line => line.startsWith("streetview")).map(line => JSON.parse(line.slice("streetview ".length))).filter(({ fov }) => fov !== 40);
  assert.deepEqual(entrance.map(({ pano }) => pano), ["camera0", "camera0"]);
  assert.match(step("entrance_in_photo").prompt, new RegExp(`pano=camera0&heading=${entrance[0].heading}$`));
  const radians = Math.PI / 180;
  const metersToWall = 9 / Math.cos(entrance[0].heading * radians);
  entrance.forEach(({ fov }, i) => assert.ok(Math.abs(2 * metersToWall * Math.tan((fov * radians) / 2) - [10, 5][i]) < 1.5, `${fov} degrees`));
});

test("a door number in the photo tells on which side of the door the user is", async t => {
  // The user stands 14 m west of the door and faces number 105 across the road. The phone says 8 m.
  const world = { ...await elmStreet(), phone: { east: -8, north: 6 }, gpsAccuracyMeters: 10, heading: 200 };
  assert.equal((await runOnElmStreet(t, world)).body.warning, "direction_unclear");

  world.replies.photo_signs = signsInPhoto([NUMBER_105], [[], [NUMBER_105], [NUMBER_105], [NUMBER_105], []]);
  const { body, step } = await runOnElmStreet(t, world);
  assert.match(step("user_location").prompt, /"105"/);
  // From there the door is 118 degrees to the left. A turn is right when the door is then within 45 degrees of straight ahead.
  assert.ok(Math.abs(body.entranceGuidance.degrees + 118) <= 45, `got ${body.entranceGuidance.degrees}`);
});

test("nothing sent to Street View or OpenAI depends on where the user stands", async t => {
  const sent = [];
  for (const phone of [{ east: 20, north: 6 }, { east: -31, north: -7 }]) {
    const world = await elmStreet();
    sent.push((await runOnElmStreet(t, { ...world, phone })).sent.sort());
  }
  assert.ok(sent[0].some(line => line.startsWith("metadata")) && sent[0].some(line => line.startsWith("streetview")));
  assert.deepEqual(sent[0], sent[1]);
});

test("a photo that does not show the store for sure leaves the answer to the map", async t => {
  const answers = [];
  const late = new Error("Request timed out.");
  for (const [told, signs, compared] of [
    [storeInPhoto("no"), signsInPhoto(), entranceInPhoto("no")], [storeInPhoto("unsure"), signsInPhoto(), entranceInPhoto("unsure", "EEEEE")], [late, late, late],
  ]) {
    const world = await elmStreet();
    Object.assign(world.replies, { destination_in_photo: told, photo_signs: signs, entrance_in_photo: compared });
    answers.push((await runOnElmStreet(t, world)).body.entranceGuidance);
  }
  assert.ok(answers[0].degrees > 70 && answers[0].degrees < 110, `to the right, got ${answers[0].degrees}`);
  assert.deepEqual(answers.slice(1), [answers[0], answers[0]]);
});

test("the photo alone answers when it shows the store, whatever the map says", async t => {
  // On the map the store is behind the user.
  const world = await elmStreet();
  world.replies.destination_in_photo = storeInPhoto("yes", "name", "Corner Books", "EE...", "few_steps");
  const { body, row } = await runOnElmStreet(t, world);
  assert.deepEqual([body.entranceGuidance.degrees, body.entranceGuidance.what, body.entranceGuidance.howFar], [-18, "The entrance of Corner Books", "a few steps"]);
  assert.equal(row.targetHeading, 162);
});

test("a store that fills the photo is straight ahead", async t => {
  const world = await elmStreet();
  world.replies.destination_in_photo = storeInPhoto("yes", "brand", "Corner Books", "f...f", "cannot_tell");
  const { body } = await runOnElmStreet(t, world);
  assert.deepEqual([body.entranceGuidance.degrees, body.entranceGuidance.what], [0, "The front of Corner Books"]);
  assert.match(body.entranceGuidance.notes, /^I can't see its door in the photo\. Check for a street in between\./);
});

test("an address the city does not know only gets a turn when Street View shows the store", async t => {
  const world = await elmStreet();
  world.places = [placeAt(world.town, { east: 0, north: 12 }, { vicinity: "Old Mill, Sometown" })];
  const seen = await runOnElmStreet(t, world);
  assert.ok(Math.abs(seen.body.entranceGuidance.degrees - 90) < 20);

  world.replies.store_entrance = storeInStreetView();
  const notSeen = await runOnElmStreet(t, world);
  assert.equal(notSeen.body.warning, "direction_unclear");
  assert.match(notSeen.body.output, /I could not find its entrance on the map\. Source/);
});

test("another store's door in Street View is not taken for the entrance", async t => {
  const world = await elmStreet();
  world.replies.store_entrance = storeInStreetView({ ...DOOR_IN_STREET_VIEW, evidence: "Elm Pharmacy" });
  world.replies.entrance_in_photo = entranceInPhoto("yes", "..E..");
  const { step } = await runOnElmStreet(t, world);
  assert.match(step("turn").response, /Entrance from: door_number\.$/);
  assert.equal(step("entrance_in_photo"), undefined, "nor is the photo compared with it");
});

test("an answer only speaks of the entrance when a picture shows the door", async t => {
  const answer = async (shown: Record<string, string>) => {
    const world = await elmStreet();
    world.replies.store_entrance = storeInStreetView(shown);
    const { body, step } = await runOnElmStreet(t, world);
    return [/Entrance from: (\w+)\.$/.exec(step("turn").response)?.[1], body.entranceGuidance.what, body.entranceGuidance.notes.split(". ")[0]];
  };
  const withoutDoor = ["The front of Corner Books", "I can't see its door in Street View"];
  assert.deepEqual((await answer(DOOR_IN_STREET_VIEW)).slice(0, 2), ["street_view_door", "The entrance of Corner Books"]);
  assert.deepEqual(await answer({ ...DOOR_IN_STREET_VIEW, points_to: "sign" }), ["street_view_sign", ...withoutDoor]);
  assert.deepEqual(await answer({}), ["door_number", ...withoutDoor], "Street View does not show the store at all");
});

test("Street View pictures are not saved, only a link to what the camera showed", async t => {
  const { row, step } = await runOnElmStreet(t, await elmStreet());
  assert.equal(step("store_entrance").panoId, "camera0");
  assert.match(step("store_entrance").prompt, /Pictures: https:\/\/www\.google\.com\/maps\/@\?api=1&map_action=pano&pano=camera0&heading=\d+$/);
  assert.doesNotMatch(JSON.stringify({ ...row, userPhoto: undefined }), /data:image/);
});

test("the steps are announced once, in order", async t => {
  const announced = async (change: Partial<Awaited<ReturnType<typeof elmStreet>>>) => {
    const modules: LastMetersModule[] = [];
    await runOnElmStreet(t, { ...await elmStreet(), ...change }, { onProgress: ({ module }) => modules.push(module) });
    return modules;
  };
  assert.deepEqual(await announced({}), ["preCheck", "destinationMatch", "currentViewMatch", "turnDecision"]);
  assert.deepEqual(await announced({ places: [] }), ["preCheck"]);
});

test("Last Meters hands a question to the Question service it was given", async t => {
  t.mock.method(axios, "get", async (url: string) => { throw new Error(`Unexpected request: ${url}`); });
  t.mock.method(lastMetersTestLogService, "record", async () => "trial-question");
  const asked: any[] = [];
  const questionService = { textRequest: async (ctx: any, content: any) => {
    asked.push(content);
    ctx.res.status(200).json({ output: "answered" });
  } };
  let answer: any;
  const res = { status: () => res, json: (body: any) => { answer = body; } };
  await new LastMetersService(questionService).lastMetersRequest(
    { res } as any, { lat: 40.7, lng: -74, destination: "When is the next A train?", deviceHeading: 90, gpsAccuracyMeters: 14 },
    (await elmStreet()).image, "/api/last-meters");
  assert.deepEqual(answer, { output: "answered" });
  assert.deepEqual(asked, [{
    text: "When is the next A train?",
    image: undefined,
    coords: { latitude: 40.7, longitude: -74, accuracy: 14, heading: 90 },
    analytics: { feature: "mta" },
  }]);
});

test("the store's name is asked for as Google spells it", async t => {
  const { sent } = await runOnElmStreet(t, { ...await elmStreet(), destination: "corner books" });
  assert.ok(sent.some(line => line.includes(`The place: \\"${BOOKS.placeName}\\"`)));
});
