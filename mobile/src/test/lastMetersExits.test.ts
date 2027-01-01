import assert from "node:assert/strict";
import test, { snapshot } from "node:test";
import { LastMetersTrial } from "../../server/services/lastMetersTrial";
import { elmStreet, entranceInPhoto, placeAt, runOnElmStreet, storeInPhoto, storeInStreetView, type World } from "./elmStreet";

// Characterization tests: one per way runLastMeters can end. Each compares the whole answer and the
// whole saved Trial row against lastMetersExits.test.ts.snapshot. After an intended change, review the
// diff and regenerate with `npx tsx --test-update-snapshots src/test/lastMetersExits.test.ts`.
// The snapshot path is process-wide, so another snapshot test would need its own resolver here.
snapshot.setResolveSnapshotPath(() => `${__filename}.snapshot`);

const NOW = Date.parse("2026-10-27T12:00:00Z");
/** The same town in another part of the world, because the city plan of a place is kept for the next run. */
const TOWN_WITHOUT_PLAN = { lat: 41.01, lng: -73.01 };

/** JSON as the app and the Trial store see it, without timings or photo bytes. */
function comparable(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (key, field) => {
    if (key === "latencyMs" || key === "durationMs" || key === "moduleTimingsMs") return undefined;
    if (key === "originalPhotoSha256") return "<photo hash>";
    return typeof field === "string" && field.startsWith("data:image/") ? "<photo data URL>" : field;
  }));
}

const exits: { name: string; town?: World["town"]; arrange: (world: World) => void }[] = [
  {
    name: "question handed to the Question service",
    arrange: world => { world.destination = "When is the next A train?"; },
  },
  {
    name: "destination_not_verified",
    arrange: world => { world.places = []; },
  },
  {
    name: "destination_branch_ambiguous",
    arrange: world => { world.places.push(placeAt(world.town, { east: 41, north: 12 }, { place_id: "books-two", vicinity: "110 Elm St, Sometown" })); },
  },
  {
    // The photo needs neither the GPS nor the compass.
    name: "the photo shows the store's door",
    arrange: world => {
      world.replies.destination_in_photo = storeInPhoto("yes", "name", "CORNER BOOKS", "...E.", "few_steps");
      world.gpsAccuracyMeters = 60;
      world.heading = undefined;
    },
  },
  {
    // Nothing in the photo names the store, but it is the door that Street View shows.
    name: "the photo shows the same door as Street View",
    arrange: world => { world.replies.entrance_in_photo = entranceInPhoto("yes", ".EE..", "few_steps"); },
  },
  {
    // On the map the store is too far away, but the photo shows it, and so does Street View.
    name: "the photo shows the store's front, far away on the map",
    arrange: world => {
      world.places = [placeAt(world.town, { east: 0, north: 290 })];
      world.replies.destination_in_photo = storeInPhoto("yes", "name", "CORNER BOOKS", "ff...", "across_the_road");
    },
  },
  {
    name: "destination_too_far",
    arrange: world => { world.places = [placeAt(world.town, { east: 0, north: 290 })]; },
  },
  {
    name: "no turn without a compass reading",
    arrange: world => { world.heading = undefined; },
  },
  {
    // The city lists the door number, but no picture shows the store.
    name: "no turn when Street View does not show the store",
    arrange: world => { world.replies.store_entrance = storeInStreetView(); },
  },
  {
    name: "no direction when the photo shows only the store's front and Street View does not show it",
    arrange: world => {
      world.replies.destination_in_photo = storeInPhoto("yes", "brand", "Corner Books logo", ".ff..", "few_steps");
      world.replies.store_entrance = storeInStreetView();
    },
  },
  {
    name: "no turn when the city's street plan does not load",
    town: TOWN_WITHOUT_PLAN,
    arrange: world => { world.cityAnswers = false; },
  },
  {
    // The user is across the road. Nothing says so, and the answer has to tell them to check.
    name: "turn without the city's street plan, to the entrance that Google lists",
    town: TOWN_WITHOUT_PLAN,
    arrange: world => {
      world.cityAnswers = false;
      world.phone = { east: 30, north: -7 };
      world.googleEntrances = [{ east: 0, north: 9 }];
    },
  },
  {
    // Right in front of the door, a few steps left or right change the turn completely.
    name: "no turn when the spots the user may stand on disagree",
    arrange: world => { world.phone = { east: 2, north: 6 }; world.gpsAccuracyMeters = 15; },
  },
  {
    name: "turn",
    arrange: () => {},
  },
  {
    // The user is across the road and Google says the store is closed.
    name: "turn, with a street in between and a closed store",
    arrange: world => {
      world.phone = { east: 30, north: -7 };
      world.places = [placeAt(world.town, { east: 0, north: 12 }, { opening_hours: { open_now: false } })];
    },
  },
  {
    name: "unexpected error answers 502",
    arrange: world => { world.image = "data:image/jpeg;base64,AAAA"; },
  },
];

for (const { name, town, arrange } of exits) {
  test(`Last Meters exit: ${name}`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    t.mock.method(console, "error", () => undefined);
    const world = await elmStreet(town);
    arrange(world);
    const { result, row } = await runOnElmStreet(t, world);
    // A blind user cannot check a guess, and one photo is enough.
    assert.doesNotMatch(row.finalOutput ?? "", /probably|perhaps|maybe|may be|might|(new|another) photo/i);
    assert.equal(typeof row.moduleTimingsMs.preCheck, "number");
    for (const ms of Object.values<number>(row.moduleTimingsMs)) assert.ok(Number.isFinite(ms) && ms >= 0);
    t.assert.snapshot(comparable({ answer: result, trial: row }));
  });
}

test("classification errors stay outside the pipeline failure handler", async t => {
  const error = new Error("Classification failed");
  t.mock.method(LastMetersTrial.prototype, "step", () => { throw error; });
  const fail = t.mock.method(LastMetersTrial.prototype, "fail");
  await assert.rejects(runOnElmStreet(t, await elmStreet()), e => e === error);
  assert.equal(fail.mock.callCount(), 0);
});

test("an error after classification still saves a failed Trial", async t => {
  t.mock.method(console, "error", () => undefined);
  const note = LastMetersTrial.prototype.note;
  t.mock.method(LastMetersTrial.prototype, "note", function (this: LastMetersTrial, facts: Parameters<typeof note>[0]) {
    if (facts.mapPoint) throw new Error("Map point failed");
    note.call(this, facts);
  });
  const { result, row } = await runOnElmStreet(t, await elmStreet());
  assert.equal(result.kind === "response" && result.status, 502);
  assert.deepEqual([row.success, row.error, Object.keys(row.moduleTimingsMs)], [false, "Map point failed", ["preCheck"]]);
});
