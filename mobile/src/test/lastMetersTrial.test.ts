import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import sharp from "sharp";
import { LastMetersTrial } from "../../server/services/lastMetersTrial";
import { lastMetersTestLogService } from "../../server/services/lastMetersTestLog";
import type { VerifiedNearbyDestination } from "../../server/services/verifiedDestination";
import type { LastMetersRequestInput, ReplayInput } from "../../server/utils/lastMetersReplay";

const NOW = Date.parse("2026-10-27T12:00:00Z");
const REQUEST: LastMetersRequestInput = {
  destination: "McDonald's", lat: 40.7, lng: -74, deviceHeading: 90, gpsAccuracyMeters: 14, compassAccuracyLevel: 3,
};
const PLACE: VerifiedNearbyDestination = {
  placeId: "mcdonalds",
  placeName: "McDonald's",
  placeAddress: "10 Test Street",
  types: ["restaurant"],
  location: { lat: 40.7005, lng: -74 },
  distanceMeters: 56,
  candidateSummary: "McDonald's, 56 meters",
  placeCandidates: [{ placeId: "mcdonalds", name: "McDonald's", address: "10 Test Street", distanceMeters: 56, types: ["restaurant"], relevant: true, source: "nearby" }],
  placesSearches: ["nearby:mcdonald's"],
  openNow: true,
  businessStatus: "OPERATIONAL",
};

/** Capture what the Trial saves instead of writing it. */
function recordTrials(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  t.mock.method(performance, "now", () => 0);
  const rows: Record<string, unknown>[] = [];
  t.mock.method(lastMetersTestLogService, "record", async (row: Record<string, unknown>) => {
    rows.push(row);
    return `trial-${rows.length}`;
  });
  return rows;
}

async function largePhoto() {
  const jpeg = await sharp({ create: { width: 2048, height: 1024, channels: 3, background: "#808080" } }).jpeg().toBuffer();
  return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
}

test("a field run saves the Verified destination, Google's point and the resized photo as the flat Trial row", async t => {
  const rows = recordTrials(t);
  const trial = new LastMetersTrial({ request: REQUEST, image: await largePhoto(), options: { requestPath: "/api/last-meters" } });
  trial.note({ destinationQuery: "McDonald's", verifiedDestination: PLACE });
  trial.source("google_places");
  trial.note({ mapPoint: { source: "geocoding_entrance", location: { lat: 40.7004, lng: -74.0001 }, distanceMeters: 48 } });
  trial.note({ navigationMode: "approach", testScenario: "test_b_approach" });
  trial.step({ name: "proximity_gate", prompt: "Gate", response: "TOO_FAR: 300 meters", model: "google-places", success: true });

  const result = await trial.answer({ warning: "destination_too_far" }, { finalOutput: "Walk closer.", success: true });

  assert.deepEqual(result, {
    kind: "response",
    status: 200,
    body: {
      output: "Walk closer.", testLogId: "trial-1", mode: "approach", testScenario: "test_b_approach", warning: "destination_too_far",
      // For earlier iOS builds: they read the output as it is.
      guidanceKind: "withheld", targetHeading: null,
    },
    testLogId: "trial-1",
  });
  assert.equal(rows.length, 1);
  const { userPhoto, replayInput, ...row } = rows[0];
  const stored = await sharp(Buffer.from(String(userPhoto).split(",")[1], "base64")).metadata();
  assert.equal(stored.width, 1024, "the user's photo is resized before it is saved");
  assert.equal((replayInput as ReplayInput).receivedAt, NOW);
  assert.equal((replayInput as ReplayInput).destination, "McDonald's");
  assert.deepEqual(row, {
    destination: "McDonald's",
    destinationQuery: "McDonald's",
    lat: 40.7,
    lng: -74,
    panoramaHeadings: [],
    placeCandidates: PLACE.placeCandidates,
    placesSearches: ["nearby:mcdonald's"],
    entranceSource: "geocoding_entrance",
    entranceLat: 40.7004,
    entranceLng: -74.0001,
    destinationOpenNow: true,
    destinationBusinessStatus: "OPERATIONAL",
    dataSources: ["google_places"],
    destinationPlaceName: "McDonald's",
    destinationPlaceAddress: "10 Test Street",
    destinationTypes: ["restaurant"],
    // The distance to the listed entrance, not to the place's map pin.
    destinationDistanceMeters: 48,
    gpsAccuracyMeters: 14,
    compassAccuracyLevel: 3,
    deviceHeading: 90,
    currentHeading: 90,
    navigationMode: "approach",
    testScenario: "test_b_approach",
    steps: [{ name: "proximity_gate", prompt: "Gate", response: "TOO_FAR: 300 meters", model: "google-places", success: true }],
    latencyMs: 0,
    moduleTimingsMs: {},
    runKind: "field",
    requestPath: "/api/last-meters",
    finalOutput: "Walk closer.",
    success: true,
  });
});

test("a replay links to its original, keeps its snapshot and saves no photo of its own", async t => {
  const rows = recordTrials(t);
  const replayInput = { receivedAt: NOW - 86_400_000, destination: "McDonald's" } as ReplayInput;
  const trial = new LastMetersTrial({
    request: REQUEST,
    image: "data:image/jpeg;base64,AAAA",
    options: { retry: { retryOf: "original-1", panoramaMode: "fresh", defaultsApplied: ["sensors"], replayInput } },
  });
  trial.note({ verifiedDestination: PLACE, mapPoint: { source: "places_pin", location: PLACE.location, distanceMeters: 56 } });

  const result = await trial.answer({}, { finalOutput: "Turn left.", success: true, targetHeading: 0, turnInstruction: "Turn left." });

  assert.equal(result.testLogId, "trial-1");
  const row = rows[0];
  assert.equal(row.replayInput, replayInput);
  assert.equal("userPhoto" in row, false);
  assert.deepEqual(
    { runKind: row.runKind, retryOf: row.retryOf, retryPanoramaMode: row.retryPanoramaMode, retryDefaultsApplied: row.retryDefaultsApplied },
    { runKind: "replay", retryOf: "original-1", retryPanoramaMode: "fresh", retryDefaultsApplied: ["sensors"] },
  );
  // A map pin is not a listed entrance, so no entrance coordinates are saved.
  assert.deepEqual({ source: row.entranceSource, lat: row.entranceLat, meters: row.destinationDistanceMeters }, { source: "places_pin", lat: undefined, meters: 56 });
  assert.deepEqual([row.targetHeading, row.turnInstruction], [0, "Turn left."]);
});

test("a failed run answers 502 naming the stage it was in", async t => {
  const rows = recordTrials(t);
  t.mock.method(console, "error", () => undefined);
  const trial = new LastMetersTrial({ request: REQUEST, image: await largePhoto(), options: {} });
  trial.stage("photo and entrance search");

  const result = await trial.fail(Object.assign(new Error("Rate limited"), { status: 429 }));

  assert.deepEqual(result, {
    kind: "response", status: 502, testLogId: "trial-1",
    body: { error: "Last Meters failed during photo and entrance search: upstream returned HTTP 429." },
  });
  assert.deepEqual({ success: rows[0].success, error: rows[0].error }, { success: false, error: "Rate limited" });
});
