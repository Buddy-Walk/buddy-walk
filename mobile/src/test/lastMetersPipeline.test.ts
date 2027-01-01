import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { LastMetersService } from "../../server/services/lastMetersService";
import { lastMetersTestLogService } from "../../server/services/lastMetersTestLog";
import type { LastMetersModule } from "../utils/lastMetersProgress";
import {
  BOOKS, DOOR_IN_STREET_VIEW, elmStreet, entranceInPhoto, placeAt, runOnElmStreet, signsInPhoto, storeInPhoto, storeInStreetView, type World,
} from "./elmStreet";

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
  assert.match(notSeen.body.output, /I could not find its door\. Source/);
});

test("there is only a direction when a picture shows where it leads", async t => {
  const SIGN_IN_STREET_VIEW = { ...DOOR_IN_STREET_VIEW, points_to: "sign" };
  const answer = async (inPhoto: string | undefined, inStreetView: Record<string, string>, north = 12) => {
    const world = await elmStreet();
    world.places = [placeAt(world.town, { east: 0, north })];
    if (inPhoto) world.replies.destination_in_photo = storeInPhoto("yes", "name", "Corner Books", inPhoto, "few_steps");
    world.replies.store_entrance = storeInStreetView(inStreetView);
    const { body, row } = await runOnElmStreet(t, world);
    if (body.entranceGuidance) return [body.entranceGuidance.what, body.entranceGuidance.degrees];
    assert.deepEqual([body.warning, row.success, row.error], ["direction_unclear", false, "direction_unclear"]);
    return body.output;
  };
  // The city lists the store's door number, and the GPS and the compass are good. That is not enough.
  const pause = "I can't tell which way Corner Books is from here. I could not find its door. Its address is 106 Elm St. Source: Google Maps.";
  assert.equal(await answer(undefined, {}), pause, "nothing shows the store");
  assert.equal(await answer(".ff..", {}), pause, "the photo shows the store, but no door");
  assert.equal(await answer(".ff..", {}, 290), pause, "the same when the map puts the store far away");

  assert.deepEqual(await answer(".EE..", {}), ["The entrance of Corner Books", -6], "the photo shows the door");
  for (const shown of [SIGN_IN_STREET_VIEW, DOOR_IN_STREET_VIEW]) {
    assert.deepEqual(await answer(".ff..", shown), ["The front of Corner Books", -6], "Street View shows the store as well");
    assert.deepEqual(await answer(".ff..", shown, 290), ["The front of Corner Books", -6]);
    assert.ok(Array.isArray(await answer(undefined, shown)), "only Street View shows the store");
  }
});

test("a photo that shows the door does not wait for Street View", async t => {
  const world = await elmStreet();
  world.replies.destination_in_photo = storeInPhoto("yes", "name", "Corner Books", ".EE..", "few_steps");
  world.replies.store_entrance = () => new Promise(() => {});
  assert.equal((await runOnElmStreet(t, world)).body.entranceGuidance.what, "The entrance of Corner Books");
});

test("another store's door in Street View is not taken for the entrance", async t => {
  const world = await elmStreet();
  world.replies.store_entrance = storeInStreetView({ ...DOOR_IN_STREET_VIEW, evidence: "Elm Pharmacy" });
  world.replies.entrance_in_photo = entranceInPhoto("yes", "..E..");
  const { body, step } = await runOnElmStreet(t, world);
  assert.equal(body.warning, "direction_unclear");
  assert.equal(step("entrance_in_photo"), undefined, "nor is the photo compared with it");
});

test("the entrance that Google lists counts when Street View shows the store there", async t => {
  // The store's door is 45 m east of its address. No camera in front of the address shows it.
  const doorSeenFrom = (camera: string) => (panoId: string) => storeInStreetView(panoId === camera ? DOOR_IN_STREET_VIEW : {});
  const run = async (googleEntrances: World["googleEntrances"], store_entrance: World["replies"]["store_entrance"]) => {
    const world = await elmStreet();
    const { body, step, row } = await runOnElmStreet(t, { ...world, googleEntrances, replies: { ...world.replies, store_entrance } });
    const looks = row.steps.filter(({ name }: { name: string }) => name === "store_entrance").map(({ panoId }: { panoId: string }) => panoId);
    return { guidance: body.entranceGuidance, asked: step("google_entrance"), from: /Entrance from: (\w+)\.$/.exec(step("turn")?.response)?.[1], looks };
  };
  const listed = [{ east: -58, north: 9 }, { east: 45, north: 9 }];
  const seen = await run(listed, doorSeenFrom("camera45"));
  assert.deepEqual([seen.asked.success, seen.asked.response], [true, "2 listed, the nearest 45 meters from the address"]);
  assert.equal(seen.looks.at(-1), "camera45");
  // The user faces south between the two: the address is to the right, the door to the left.
  assert.ok(Math.abs(seen.guidance.degrees + 97) < 15, `got ${seen.guidance.degrees}`);
  assert.deepEqual([seen.from, seen.guidance.what], ["street_view_door", "The entrance of Corner Books"]);

  // Google's point alone is not enough.
  const alone = await run([], storeInStreetView());
  assert.deepEqual([alone.guidance, alone.asked.error], [undefined, "Google lists no entrance for this place."]);
  const notSeen = await run(listed, storeInStreetView());
  assert.deepEqual([notSeen.guidance, notSeen.looks.length], [undefined, alone.looks.length + 1]);
  const refused = await run(new Error("Request failed with status code 403"), storeInStreetView());
  assert.deepEqual([refused.guidance, refused.asked.error], [undefined, "Request failed with status code 403"]);
});

test("Google is only asked for an entrance when no camera in front of the address shows the store", async t => {
  const asked = async (shown: Record<string, string>) => {
    const world = await elmStreet();
    world.replies.store_entrance = storeInStreetView(shown);
    return (await runOnElmStreet(t, world)).sent.filter(line => line.startsWith("entrances"));
  };
  assert.deepEqual(await asked(DOOR_IN_STREET_VIEW), []);
  assert.deepEqual(await asked({ ...DOOR_IN_STREET_VIEW, points_to: "sign" }), []);
  assert.deepEqual(await asked({}), ["entrances of books"]);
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
});

test("Street View pictures are not saved, only a link to what the camera showed", async t => {
  const { row, step } = await runOnElmStreet(t, await elmStreet());
  assert.equal(step("store_entrance").panoId, "camera0");
  assert.match(step("store_entrance").prompt, /Pictures: https:\/\/www\.google\.com\/maps\/@\?api=1&map_action=pano&pano=camera0&heading=\d+$/);
  assert.doesNotMatch(JSON.stringify({ ...row, userPhoto: undefined }), /data:image/);
});

test("a Trial keeps which way the camera looks at the entrance", async t => {
  const headingTo = async (shown: Record<string, string>) => {
    const world = await elmStreet();
    world.replies.store_entrance = storeInStreetView(shown);
    return (await runOnElmStreet(t, world)).step("store_entrance").parsedHeading;
  };
  // The camera's middle picture looks to 350 degrees, and the left third of the right one is 26 degrees farther.
  assert.equal(await headingTo(DOOR_IN_STREET_VIEW), 350);
  assert.equal(await headingTo({ ...DOOR_IN_STREET_VIEW, picture: "C", third: "left" }), 16);
  assert.equal(await headingTo({}), undefined, "nothing was found");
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
