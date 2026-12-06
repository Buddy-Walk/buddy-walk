import assert from "node:assert/strict";
import test, { snapshot, type TestContext } from "node:test";
import axios from "axios";
import OpenAI from "openai";
import sharp from "sharp";
import { performance } from "node:perf_hooks";
import { LastMetersTrial } from "../../server/services/lastMetersTrial";
import { strictLastMetersGuidancePolicy } from "../../server/utils/lastMetersGuidancePolicy";
import type { LastMetersModuleTimings } from "../../server/utils/lastMetersTiming";
import { LastMetersService } from "../../server/services/lastMetersService";
import { MobileLastMetersService } from "../../server/services/mobileLastMeters";
import { lastMetersTestLogService } from "../../server/services/lastMetersTestLog";
import type { LatLng } from "../../server/services/googleMaps";
import type { LastMetersRequestInput } from "../../server/utils/lastMetersReplay";
import { setTestEnv } from "./testEnv";

// Characterization tests: one per way runLastMeters can end, under each guidance policy that can
// reach it. Each compares the whole answer and the whole saved Trial row against
// lastMetersExits.test.ts.snapshot. After an intended change, review the diff and regenerate with
// `npx tsx --test-update-snapshots src/test/lastMetersExits.test.ts`.
// The snapshot path is process-wide, so another snapshot test would need its own resolver here.
snapshot.setResolveSnapshotPath(() => `${__filename}.snapshot`);

const NOW = Date.parse("2026-10-27T12:00:00Z");
const USER = { lat: 40.7, lng: -74 };
/** Destinations straight north of the user, about 50, 111 and 300 meters away. */
const NEAR = { lat: 40.70045, lng: -74 };
const MID = { lat: 40.701, lng: -74 };
const FAR = { lat: 40.7027, lng: -74 };

const services = {
  /** App requests (controllers/lastMetersController.ts). */
  mobile: () => new MobileLastMetersService(),
  /** The default service and strict policy, which dashboard retries use. */
  strict: () => new LastMetersService(),
};
type Policy = keyof typeof services;

type Vision = "scene" | "currentView" | "destination" | "reference" | "signText" | "landmarks";

/** The app request and what Google and OpenAI answer during one run. */
interface World {
  /** Opt-in response for the experimental doorway assessment; legacy snapshots omit it. */
  entranceAssessment?: string | Error;
  streetViewError?: Error;
  fallbackStreetViewError?: Error;
  occlusionAware?: boolean;
  request: LastMetersRequestInput;
  /** Nearby Search results; the first is the destination. */
  places: object[];
  /** The Geocoding building and entrances result, if Google has one. */
  building?: object;
  directions: object;
  panoramaMetadata: object;
  vision: Record<Vision, string | Error>;
  /** Runs while the landmark guidance is being written. */
  duringGuidance?: (t: TestContext) => void;
}

function place(location: LatLng, placeId = "mcdonalds", vicinity = "10 Test Street") {
  return { place_id: placeId, name: "McDonald's", vicinity, geometry: { location }, types: ["restaurant"] };
}

function building(entrance: LatLng) {
  return { buildings: [{ place_id: "mcdonalds" }], entrances: [{ location: entrance, building_place_id: "mcdonalds" }] };
}

/** Move the destination and its listed entrance. */
function moveDestination(world: World, location: LatLng) {
  world.places = [place(location)];
  world.building = building(location);
}

/** Every piece of evidence agrees, so both policies give a precise turn. */
function verifiedTurnWorld(): World {
  return {
    request: {
      ...USER, destination: "McDonald's", deviceHeading: 90, gpsAccuracyMeters: 14, compassAccuracyLevel: 3,
      sensors: {
        photoCapturedAt: NOW, positionTimestamp: NOW, headingTimestamp: NOW, headingReference: "true",
        latestPosition: { ...USER, accuracy: 14, timestamp: NOW },
        latestHeading: 90, latestHeadingTimestamp: NOW, latestHeadingReference: "true",
      },
    },
    places: [place(NEAR)],
    building: building(NEAR),
    directions: { status: "OK", routes: [{ legs: [{
      start_location: USER, end_location: NEAR, distance: { value: 50 },
      steps: [{ travel_mode: "WALKING", start_location: USER, end_location: NEAR }],
    }] }] },
    panoramaMetadata: { status: "OK", pano_id: "outdoor-pano", copyright: "Google", date: "2025-01", location: USER },
    vision: {
      scene: "OUTDOOR",
      currentView: "90",
      destination: "0",
      reference: "NOT_VISIBLE",
      signText: "NO_TEXT",
      landmarks: "A recessed doorway is on the brick wall in your photo.",
    },
  };
}

function visionFor(prompt: string): Vision {
  if (prompt.startsWith("Classify the CAMERA")) return "scene";
  if (prompt.includes("center of the user's photo")) return "currentView";
  if (prompt.includes("Find the storefront, sign, or entrance")) return "destination";
  if (prompt.includes("destination-focused Street View image for")) return "reference";
  if (prompt.includes("Transcribe the business names")) return "signText";
  if (prompt.includes("orientation assistant for a blind pedestrian")) return "landmarks";
  return assert.fail(`Unexpected prompt: ${prompt}`);
}

const photoJpeg = (() => {
  // Noise so the JPEG passes the 10 KB usable-tile check.
  const pixels = Buffer.alloc(640 * 640 * 3);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 13 + Math.floor(i / 19)) % 256;
  return sharp(pixels, { raw: { width: 640, height: 640, channels: 3 } }).jpeg().toBuffer();
})();

/** JSON as the app and the Trial store see it, without timings or photo bytes. */
function comparable(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (key, field) => {
    if (key === "latencyMs" || key === "durationMs" || key === "moduleTimingsMs") return undefined;
    if (key === "originalPhotoSha256") return "<photo hash>";
    return typeof field === "string" && field.startsWith("data:image/") ? "<photo data URL>" : field;
  }));
}

/** Run one app request against the faked providers and collect everything it answered and saved. */
async function runExit(
  t: TestContext, policy: Policy, world: World, checkTimings?: (timings: LastMetersModuleTimings) => void,
  onModule?: (module: keyof LastMetersModuleTimings) => void,
) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  setTestEnv(t, { GOOGLE_MAPS_API_KEY: "test-maps", OPENAI_API_KEY: "test-openai",
    LAST_METERS_OCCLUSION_AWARE: String(world.occlusionAware ?? false) });
  if (world.occlusionAware === undefined) delete process.env.LAST_METERS_OCCLUSION_AWARE;
  const jpeg = await photoJpeg;
  let metadataRequests = 0;
  t.mock.method(axios, "get", async (url: string) => {
    if (url.includes("/place/nearbysearch/")) {
      return { data: world.places.length ? { status: "OK", results: world.places } : { status: "ZERO_RESULTS", results: [] } };
    }
    if (url.includes("/place/textsearch/")) return { data: { status: "ZERO_RESULTS", results: [] } };
    if (url.includes("/geocode/")) return { data: world.building ? { status: "OK", results: [world.building] } : { status: "ZERO_RESULTS" } };
    if (url.includes("/directions/")) return { data: world.directions };
    if (url.includes("/streetview/metadata")) {
      metadataRequests++;
      if (world.fallbackStreetViewError && metadataRequests > 1) throw world.fallbackStreetViewError;
      if (world.streetViewError) throw world.streetViewError;
      return { data: world.panoramaMetadata };
    }
    if (url.includes("/streetview")) return { status: 200, data: jpeg };
    return assert.fail(`Unexpected Google request: ${url}`);
  });
  t.mock.method(OpenAI.Chat.Completions.prototype, "create", async (request: any) => {
    if (request.messages[0].content.startsWith("Assess the entrance")) {
      if (world.entranceAssessment instanceof Error) throw world.entranceAssessment;
      return { choices: [{ message: { content: world.entranceAssessment ?? "{}" } }] };
    }
    const vision = visionFor(request.messages[0].content);
    if (vision === "landmarks") world.duringGuidance?.(t);
    const answer = world.vision[vision];
    if (answer instanceof Error) throw answer;
    return { choices: [{ message: { content: answer } }], usage: { total_tokens: 10 } };
  });
  const trials: unknown[] = [];
  t.mock.method(lastMetersTestLogService, "record", async (row: unknown) => {
    // Keep characterization snapshots stable, but verify every exit saves its timings.
    const timings = (row as { moduleTimingsMs: Record<string, number> }).moduleTimingsMs;
    assert.equal(typeof timings.preCheck, "number");
    for (const ms of Object.values(timings)) assert.ok(Number.isFinite(ms) && ms >= 0);
    checkTimings?.(timings);
    trials.push(row);
    return `trial-${trials.length}`;
  });
  const reviewPanoramas: unknown[] = [];
  t.mock.method(lastMetersTestLogService, "attachPanorama", async (testLogId: string, panorama: unknown) => {
    reviewPanoramas.push({ testLogId, panorama });
  });

  const result = await services[policy]().runLastMeters(
    world.request, `data:image/jpeg;base64,${jpeg.toString("base64")}`, {
      requestPath: "/api/last-meters", onProgress: onModule ? event => onModule(event.module) : undefined,
    },
  );
  if (result.kind === "response") await result.reviewPanorama;
  // The review promise is not part of the answer, and JSON leaves out undefined.
  return comparable({ answer: { ...result, reviewPanorama: undefined }, trials, reviewPanoramas });
}

const exits: { name: string; policies: Policy[]; arrange?: (world: World) => void }[] = [
  {
    // Strict only: the mobile policy's first sensor check never withholds.
    name: "first sensor check withholds the turn",
    policies: ["strict"],
    arrange: world => { world.request.sensors = undefined; },
  },
  {
    // Both policies.
    name: "question handed to the Question service",
    policies: ["mobile", "strict"],
    arrange: world => { world.request.destination = "When is the next A train?"; },
  },
  {
    // Both policies.
    name: "destination_not_verified",
    policies: ["mobile", "strict"],
    arrange: world => { world.places = []; },
  },
  {
    // Both policies.
    name: "destination_branch_ambiguous",
    policies: ["mobile", "strict"],
    arrange: world => { world.places.push(place({ lat: 40.70046, lng: -74 }, "mcdonalds-two", "12 Test Street")); },
  },
  {
    // Both policies.
    name: "heading_already_aligned",
    policies: ["mobile", "strict"],
    arrange: world => {
      moveDestination(world, FAR);
      world.request.deviceHeading = 0;
      world.request.sensors!.latestHeading = 0;
    },
  },
  {
    // Both policies.
    name: "destination_too_far",
    policies: ["mobile", "strict"],
    arrange: world => { moveDestination(world, FAR); },
  },
  {
    // Both policies.
    name: "no_validated_outdoor_panorama",
    policies: ["mobile", "strict"],
    arrange: world => { world.panoramaMetadata = { status: "ZERO_RESULTS" }; },
  },
  {
    // Mobile only: without a compass heading the strict policy's first sensor check withholds.
    name: "compass_heading_unavailable",
    policies: ["mobile"],
    arrange: world => { world.request.deviceHeading = undefined; },
  },
  {
    // Both policies.
    name: "heading_sources_disagree",
    policies: ["mobile", "strict"],
    arrange: world => { world.vision.currentView = "270"; },
  },
  {
    // Both policies.
    name: "photo_mostly_ground",
    policies: ["mobile", "strict"],
    arrange: world => { world.vision.currentView = "MOSTLY_GROUND"; },
  },
  {
    // Both policies. Too far for the reference photo and sign text backups, and the only
    // panorama nearby has already been tried.
    name: "destination_not_visible_move_closer",
    policies: ["mobile", "strict"],
    arrange: world => {
      moveDestination(world, MID);
      world.vision.destination = "NOT_VISIBLE";
    },
  },
  {
    // Both policies. As above, but the user stands beside the destination's building.
    name: "entrance_not_visually_confirmed beside the building",
    policies: ["mobile", "strict"],
    arrange: world => {
      moveDestination(world, MID);
      world.building = {
        buildings: [{ place_id: "mcdonalds", building_outlines: [{ display_polygon: { type: "Polygon", coordinates: [[
          [-74.0003, 40.70005], [-73.9997, 40.70005], [-73.9997, 40.7011], [-74.0003, 40.7011], [-74.0003, 40.70005],
        ]] } }] }],
        entrances: [{ location: MID, building_place_id: "mcdonalds" }],
      };
      world.vision.destination = "NOT_VISIBLE";
    },
  },
  {
    // Both policies. Neither the reference photo nor the sign text confirms the destination.
    name: "entrance_not_visually_confirmed after the backups",
    policies: ["mobile", "strict"],
    arrange: world => { world.vision.destination = "NOT_VISIBLE"; },
  },
  {
    // Both policies.
    name: "turn checks withhold the turn",
    policies: ["mobile", "strict"],
    arrange: world => { world.vision.currentView = "NOT_VISIBLE"; },
  },
  {
    // Strict only: the mobile policy judges sensors as of when the request arrived, so its late
    // check always agrees with its earlier turn check.
    name: "late sensor check withholds the turn",
    policies: ["strict"],
    arrange: world => { world.duringGuidance = t => t.mock.timers.tick(70_000); },
  },
  {
    // Both policies.
    name: "precise turn",
    policies: ["mobile", "strict"],
  },
  {
    // Both policies.
    name: "unexpected error answers 502",
    policies: ["mobile", "strict"],
    arrange: world => { world.vision.currentView = Object.assign(new Error("Internal server error"), { status: 500 }); },
  },
];

for (const exit of exits) {
  for (const policy of exit.policies) {
    test(`Last Meters exit: ${exit.name} (${policy} policy)`, async t => {
      const world = verifiedTurnWorld();
      exit.arrange?.(world);
      t.assert.snapshot(await runExit(t, policy, world));
    });
  }
}

test("guidance stops before the answer is assembled and saved", async t => {
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  const world = verifiedTurnWorld();
  world.duringGuidance = () => { clock = 25; };
  const answer = LastMetersTrial.prototype.answer;
  t.mock.method(LastMetersTrial.prototype, "answer", function (this: LastMetersTrial, ...args: Parameters<typeof answer>) {
    clock = 1_000;
    return answer.apply(this, args);
  });
  let recorded = false;
  await runExit(t, "strict", world, timings => {
    recorded = true;
    assert.equal(timings.guidance, 25);
    assert.equal(timings.turnDecision, 0);
  });
  assert.ok(recorded);
});

for (const module of ["guidance", "turnDecision"] as const) {
  test(`${module} keeps its runtime when work throws before the failure is saved`, async t => {
    let clock = 0;
    t.mock.method(performance, "now", () => clock);
    const world = verifiedTurnWorld();
    if (module === "guidance") {
      world.duringGuidance = () => { clock = 25; };
      world.vision.landmarks = new Error("Guidance provider failed");
    } else {
      t.mock.method(strictLastMetersGuidancePolicy, "turnReasons", () => {
        clock = 25; throw new Error("Turn decision failed");
      });
    }
    const fail = LastMetersTrial.prototype.fail;
    t.mock.method(LastMetersTrial.prototype, "fail", function (this: LastMetersTrial, error: unknown) {
      clock = 1_000;
      return fail.call(this, error);
    });
    let recorded = false;
    const result = await runExit(t, "strict", world, timings => {
      recorded = true;
      assert.equal(timings[module], 25);
    }) as { answer: { status: number } };
    assert.equal(result.answer.status, 502);
    assert.ok(recorded);
  });
}

test("classification errors stay outside the pipeline failure handler", async t => {
  const error = new Error("Classification failed");
  const step = LastMetersTrial.prototype.step;
  t.mock.method(LastMetersTrial.prototype, "step", function (this: LastMetersTrial, value: Parameters<typeof step>[0]) {
    if (value.name === "input_classification") throw error;
    step.call(this, value);
  });
  const fail = t.mock.method(LastMetersTrial.prototype, "fail");
  await assert.rejects(runExit(t, "strict", verifiedTurnWorld(), () => assert.fail("must not save a failed Trial here")), e => e === error);
  assert.equal(fail.mock.callCount(), 0);
});

test("pre-check errors after classification still save a failed Trial with completed timing", async t => {
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  const note = LastMetersTrial.prototype.note;
  t.mock.method(LastMetersTrial.prototype, "note", function (this: LastMetersTrial, facts: Parameters<typeof note>[0]) {
    if (facts.entrance) { clock = 30; throw new Error("Entrance failed"); }
    note.call(this, facts);
  });
  let recorded = false;
  const result = await runExit(t, "strict", verifiedTurnWorld(), timings => {
    recorded = true;
    assert.deepEqual(timings, { preCheck: 30 });
  }) as { answer: { status: number } };
  assert.equal(result.answer.status, 502);
  assert.ok(recorded);
});

for (const policy of ["mobile", "strict"] as const) {
  test(`${policy} runLastMeters opt-in verifies the actual door before composing guidance`, async t => {
    const world = verifiedTurnWorld();
    world.occlusionAware = true;
    world.entranceAssessment = JSON.stringify({ storefrontMatches: true, panoramaEntrance: "VISIBLE", photoEntrance: "VISIBLE",
      sameEntrance: true, appearanceChanged: false, entranceHeading: 0, obstruction: "none" });
    let guidanceCalls = 0;
    world.duringGuidance = () => { guidanceCalls++; };
    const run = await runExit(t, policy, world) as any;
    assert.equal(guidanceCalls, 1);
    assert.equal(run.answer.body.warning, undefined);
    const evidence = run.trials[0].steps.find((s: any) => s.name === "entrance_assessment");
    assert.equal(JSON.parse(evidence.response).entranceVerified, true);
  });

  test(`${policy} runLastMeters cannot compose a turn from an obstructed storefront`, async t => {
    const world = verifiedTurnWorld();
    world.occlusionAware = true;
    world.entranceAssessment = JSON.stringify({ storefrontMatches: true, panoramaEntrance: "OCCLUDED", photoEntrance: "VISIBLE",
      sameEntrance: false, appearanceChanged: false, entranceHeading: null, obstruction: "scaffolding" });
    world.duringGuidance = () => assert.fail("Unverified entrances must never reach guidance");
    const run = await runExit(t, policy, world) as any;
    assert.equal(run.answer.body.warning, "turn_withheld");
    assert.equal(run.answer.body.targetHeading, null);
    assert.deepEqual(run.answer.body.safetyReasons, ["entrance_not_visually_confirmed"]);
    const evidence = JSON.parse(run.trials[0].steps.find((s: any) => s.name === "entrance_assessment").response);
    assert.equal(evidence.entranceVerified, false);
  });
}

for (const failure of ["OpenAI", "Google", "fallback Google", "application"] as const) {
  test(`experimental ${failure} failure reaches the service error path and stores a safe diagnostic`, async t => {
    const world = verifiedTurnWorld();
    world.occlusionAware = true;
    world.duringGuidance = () => assert.fail("Guidance after a matching failure");
    const secret = "https://provider.invalid/photo?key=private-token";
    const providerError = Object.assign(new Error(secret), { status: 503, code: secret });
    if (failure === "OpenAI") world.entranceAssessment = providerError;
    if (failure === "Google") world.streetViewError = providerError;
    if (failure === "fallback Google") world.fallbackStreetViewError = providerError;
    if (failure === "application") {
      const note = LastMetersTrial.prototype.note;
      t.mock.method(LastMetersTrial.prototype, "note", function (this: LastMetersTrial, facts: Parameters<typeof note>[0]) {
        if (facts.panoramaPhoto) throw new TypeError(secret);
        note.call(this, facts);
      });
    }
    const run = await runExit(t, "strict", world) as any;
    assert.equal(run.answer.status, 502);
    assert.equal(run.trials.length, 1);
    assert.equal(run.trials[0].success, false);
    assert.deepEqual(run.trials[0].safetyReasons, []);
    assert.match(run.trials[0].error, failure === "application" ? /panorama assembly: unexpected backend error/
      : failure.includes("Google") ? /panorama download: upstream returned HTTP 503/ : /entrance assessment: upstream returned HTTP 503/);
    assert.equal(JSON.stringify(run).includes("private-token"), false);
    if (failure !== "Google") {
      const step = run.trials[0].steps.find((entry: { name: string }) => entry.name === "entrance_assessment");
      const report = JSON.parse(step.response);
      assert.equal(report.entranceVerified, false);
      const expectedRequests = failure === "fallback Google" ? 2 : failure === "OpenAI" ? 1 : 0;
      assert.equal(report.additionalApiRequests, expectedRequests);
    }
  });
}

for (const policy of ["mobile", "strict"] as const) {
  for (const flag of [undefined, false]) {
    test(`${policy} runLastMeters keeps legacy behavior when occlusion flag is ${flag ?? "unset"}`, async t => {
      const world = verifiedTurnWorld();
      world.occlusionAware = flag;
      // A doorway result that would withhold if the experiment were accidentally enabled.
      world.entranceAssessment = "{}";
      let guidanceCalls = 0;
      world.duringGuidance = () => { guidanceCalls++; };
      const run = await runExit(t, policy, world) as any;
      assert.equal(guidanceCalls, 1);
      assert.equal(run.answer.body.warning, undefined);
      assert.equal(run.trials.length, 1);
      assert.equal(run.trials[0].steps.some((step: any) => step.name === "entrance_assessment"), false);
    });
  }
}

test("the real pipeline emits one progress event per timed module, including parallel matches", async t => {
  setTestEnv(t, { LAST_METERS_OCCLUSION_AWARE: "false" });
  const modules: string[] = [];
  const expected = ["preCheck", "destinationMatch", "currentViewMatch", "turnDecision", "guidance"];
  const world = verifiedTurnWorld();
  world.duringGuidance = () => assert.deepEqual(modules, expected);
  await runExit(t, "strict", world, timings => {
    assert.deepEqual(new Set(Object.keys(timings)), new Set(expected));
  }, module => modules.push(module));
  assert.deepEqual(modules, expected);
});

test("early safety exit announces only Step 0", async t => {
  const modules: string[] = [];
  const world = verifiedTurnWorld();
  world.request.sensors = undefined;
  await runExit(t, "strict", world, timings => assert.deepEqual(Object.keys(timings), ["preCheck"]),
    module => modules.push(module));
  assert.deepEqual(modules, ["preCheck"]);
});
