import { resolveLastMetersStep } from "./resolveLastMetersStep";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import axios from "axios";
import { findEntrance, verifyDestination } from "../../server/services/lastMetersDestination";
import { LastMetersTrial } from "../../server/services/lastMetersTrial";
import { lastMetersTestLogService } from "../../server/services/lastMetersTestLog";
import { strictLastMetersGuidancePolicy } from "../../server/utils/lastMetersGuidancePolicy";
import type { LatLng } from "../../server/services/googleMaps";
import { getVerifiedNearbyDestination, type VerifiedNearbyDestination } from "../../server/services/verifiedDestination";
import type { LastMetersRequestInput } from "../../server/utils/lastMetersReplay";
import { setTestEnv } from "./testEnv";

const NOW = Date.parse("2026-10-27T12:00:00Z");
const REQUEST: LastMetersRequestInput = { destination: "McDonald's", lat: 40.7, lng: -74, gpsAccuracyMeters: 14 };
/** Straight north of the user, about 50 meters away. */
const NEAR = { lat: 40.70045, lng: -74 };

/** The Verified destination findEntrance starts from: about 56 meters north of the user. */
const DESTINATION: VerifiedNearbyDestination = {
  placeId: "mcdonalds",
  placeName: "McDonald's",
  placeAddress: "10 Test Street",
  types: ["restaurant"],
  location: { lat: 40.7005, lng: -74 },
  distanceMeters: 56,
  candidateSummary: "McDonald's, 56 meters",
  placeCandidates: [],
  placesSearches: ["nearby"],
  openNow: true,
  businessStatus: "OPERATIONAL",
};

function place(location: LatLng, placeId = "mcdonalds", vicinity = "10 Test Street", extra: object = {}) {
  return { place_id: placeId, name: "McDonald's", vicinity, geometry: { location }, types: ["restaurant"], ...extra };
}

/** What Google answers: Nearby Search results and the Geocoding building, if any, or an error for every request. */
interface Google {
  places: object[];
  textPlaces?: object[];
  building?: object;
  failure?: Error;
}

/** Fake Google, record what the Trial saves, and start a Trial for REQUEST. */
function arrange(t: TestContext, google: Google) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  setTestEnv(t, { GOOGLE_MAPS_API_KEY: "test-maps" });
  const requests: string[] = [];
  const googleRequests: { url: string; params: any }[] = [];
  t.mock.method(axios, "get", async (url: string, options?: any) => {
    requests.push(url);
    googleRequests.push({ url, params: options?.params });
    if (google.failure) throw google.failure;
    if (url.includes("/place/nearbysearch/")) {
      return { data: google.places.length ? { status: "OK", results: google.places } : { status: "ZERO_RESULTS", results: [] } };
    }
    if (url.includes("/place/textsearch/")) return { data: { status: google.textPlaces?.length ? "OK" : "ZERO_RESULTS", results: google.textPlaces || [] } };
    if (url.includes("/geocode/")) return { data: google.building ? { status: "OK", results: [google.building] } : { status: "ZERO_RESULTS" } };
    return assert.fail(`Unexpected Google request: ${url}`);
  });
  const rows: Record<string, any>[] = [];
  t.mock.method(lastMetersTestLogService, "record", async (row: Record<string, any>) => {
    rows.push(row);
    return `trial-${rows.length}`;
  });
  // A replay saves no photo of its own, so the placeholder image is never compressed.
  const trial = new LastMetersTrial({
    request: REQUEST, image: "data:image/jpeg;base64,AAAA",
    options: { retry: { retryOf: "original-1", panoramaMode: "fresh", defaultsApplied: [], replayInput: { receivedAt: NOW } as any } },
    policy: strictLastMetersGuidancePolicy,
  });
  /** End the Trial so its saved row shows what the step logged. */
  const saved = async () => {
    await trial.answer({}, { success: true });
    return rows[0];
  };
  return { trial, requests, googleRequests, rows, saved };
}

test("verifyDestination returns the nearest matching place and logs the candidates it ranked", async t => {
  const { trial, saved } = arrange(t, { places: [place(NEAR)] });

  const result = await resolveLastMetersStep(await verifyDestination(trial, REQUEST, "McDonald's"));

  assert.equal(result.kind, "ok");
  const destination = result.kind === "ok" ? result.value : assert.fail();
  assert.deepEqual(
    { placeId: destination.placeId, placeAddress: destination.placeAddress, location: destination.location, distanceMeters: Math.round(destination.distanceMeters) },
    { placeId: "mcdonalds", placeAddress: "10 Test Street", location: NEAR, distanceMeters: 50 },
  );
  const row = await saved();
  assert.deepEqual(row.dataSources, ["google_places"]);
  assert.equal(row.destinationPlaceName, "McDonald's");
  assert.deepEqual(row.steps.map((step: any) => [step.name, step.model, step.success]), [["destination_candidates", "google-places", true]]);
});

test("verifyDestination ends the run when no nearby place matches, saving what Google searched", async t => {
  const { trial, rows } = arrange(t, { places: [] });

  const result = await resolveLastMetersStep(await verifyDestination(trial, REQUEST, "McDonald's"));

  assert.equal(result.kind, "exit");
  const answer = result.kind === "exit" ? result.result : assert.fail();
  const output = "I could not verify a nearby McDonald's from your current location. Try a more specific name or street address. Source: Google Maps.";
  assert.equal(answer.kind, "response");
  assert.deepEqual(answer.kind === "response" && answer.body, {
    output, testLogId: "trial-1", mode: undefined, testScenario: "destination_unverified", warning: "destination_not_verified",
  });
  const row = rows[0];
  assert.deepEqual(
    { success: row.success, error: row.error, finalOutput: row.finalOutput, placesSearches: row.placesSearches, dataSources: row.dataSources },
    { success: false, error: "destination_not_verified", finalOutput: output, placesSearches: ["nearby", "text"], dataSources: ["google_places"] },
  );
  assert.deepEqual(row.steps.map((step: any) => [step.name, step.response, step.success]), [["proximity_gate", "DESTINATION_NOT_VERIFIED", false]]);
});

test("verifyDestination ends the run when Google Places fails, saving the error", async t => {
  const { trial, rows } = arrange(t, { places: [], failure: new Error("Request failed with status code 503") });

  const result = await resolveLastMetersStep(await verifyDestination(trial, REQUEST, "McDonald's"));

  assert.equal(result.kind === "exit" && result.result.kind === "response" && result.result.body.warning, "destination_not_verified");
  assert.deepEqual(rows[0].dataSources, [], "no Places answer, so no Places source");
  assert.deepEqual(rows[0].steps.map((step: any) => [step.name, step.error]), [["proximity_gate", "Request failed with status code 503"]]);
});

test("verifyDestination asks for the street address when another branch is about as close", async t => {
  const { trial, rows } = arrange(t, { places: [place(NEAR), place({ lat: 40.70046, lng: -74 }, "mcdonalds-two", "12 Test Street")] });

  const result = await resolveLastMetersStep(await verifyDestination(trial, REQUEST, "McDonald's"));

  assert.equal(result.kind, "exit");
  const answer = result.kind === "exit" ? result.result : assert.fail();
  assert.deepEqual(answer.kind === "response" && answer.body.output,
    "I found more than one nearby McDonald's. Please specify the street address: 10 Test Street or 12 Test Street.");
  assert.deepEqual(rows[0].safetyReasons, ["destination_branch_ambiguous"]);
});

test("verifyDestination ignores a permanently closed branch at the same distance", async t => {
  const { trial } = arrange(t, {
    places: [place(NEAR), place({ lat: 40.70046, lng: -74 }, "mcdonalds-two", "12 Test Street", { business_status: "CLOSED_PERMANENTLY" })],
  });

  const result = await resolveLastMetersStep(await verifyDestination(trial, REQUEST, "McDonald's"));

  assert.equal(result.kind === "ok" && result.value.placeId, "mcdonalds");
});

test("verifyDestination treats another listing at the destination's address as the same building", async t => {
  // Like "Target" and "Target Grocery", both listed at 255 Greenwich St.
  const { trial } = arrange(t, {
    places: [place(NEAR), place({ lat: 40.70046, lng: -74 }, "mcdonalds-express", "10 Test Street", { name: "McDonald's Express" })],
  });

  const result = await resolveLastMetersStep(await verifyDestination(trial, REQUEST, "McDonald's"));

  assert.equal(result.kind === "ok" && result.value.placeId, "mcdonalds");
});

test("verifyDestination names only another branch's address when the destination's building has two listings", async t => {
  const { trial } = arrange(t, { places: [
    place(NEAR),
    place({ lat: 40.70046, lng: -74 }, "mcdonalds-express", "10 Test Street", { name: "McDonald's Express" }),
    place({ lat: 40.70047, lng: -74 }, "mcdonalds-two", "12 Test Street"),
  ] });

  const result = await resolveLastMetersStep(await verifyDestination(trial, REQUEST, "McDonald's"));

  const answer = result.kind === "exit" ? result.result : assert.fail();
  assert.equal(answer.kind === "response" && answer.body.output,
    "I found more than one nearby McDonald's. Please specify the street address: 10 Test Street or 12 Test Street.");
});

test("findEntrance aims at the map pin when Google lists no building", async t => {
  const { trial, requests, saved } = arrange(t, { places: [] });

  const { entrance, closedNotice } = await findEntrance(trial, REQUEST, DESTINATION);

  assert.deepEqual(entrance, { source: "places_pin", location: { lat: 40.7005, lng: -74 }, distanceMeters: 56 });
  assert.equal(closedNotice, "");
  assert.equal(requests.filter(url => url.includes("/geocode/")).length, 1);
  const row = await saved();
  assert.deepEqual(
    { entranceSource: row.entranceSource, entranceLat: row.entranceLat, destinationDistanceMeters: row.destinationDistanceMeters, steps: row.steps },
    { entranceSource: "places_pin", entranceLat: undefined, destinationDistanceMeters: 56, steps: [] },
  );
});

test("findEntrance falls back to the map pin when the Geocoding request fails", async t => {
  const { trial } = arrange(t, { places: [], failure: new Error("timeout of 8000ms exceeded") });
  t.mock.method(console, "warn", () => undefined);

  const { entrance } = await findEntrance(trial, REQUEST, DESTINATION);

  assert.deepEqual(entrance, { source: "places_pin", location: { lat: 40.7005, lng: -74 }, distanceMeters: 56 });
});

test("findEntrance aims at the listed entrance nearest the user and notes when they are beside the building", async t => {
  // The outline's south edge is about 17 meters north of the user, within the 20 meter allowance.
  const outline = [[-74.0002, 40.70015], [-73.9998, 40.70015], [-73.9998, 40.7006], [-74.0002, 40.7006], [-74.0002, 40.70015]];
  const { trial, saved } = arrange(t, { places: [], building: {
    buildings: [{ place_id: "mcdonalds", building_outlines: [{ display_polygon: { type: "Polygon", coordinates: [outline] } }] }],
    entrances: [
      { location: { lat: 40.7004, lng: -74 }, building_place_id: "mcdonalds" },
      { location: { lat: 40.7006, lng: -74 }, building_place_id: "mcdonalds" },
    ],
  } });

  const { entrance } = await findEntrance(trial, REQUEST, DESTINATION);

  assert.deepEqual({ ...entrance, distanceMeters: Math.round(entrance.distanceMeters) },
    { source: "geocoding_entrance", location: { lat: 40.7004, lng: -74 }, distanceMeters: 44, besideBuilding: true });
  const row = await saved();
  assert.deepEqual(
    { entranceSource: row.entranceSource, entranceLat: row.entranceLat, besideBuilding: row.besideBuilding, dataSources: row.dataSources },
    { entranceSource: "geocoding_entrance", entranceLat: 40.7004, besideBuilding: true, dataSources: ["google_building_entrances"] },
  );
  assert.deepEqual(row.steps.map((step: any) => [step.name, step.response, step.model, step.success]),
    [["building_entrances", "NEAREST_ENTRANCE: 44 meters (2 listed); USER_BESIDE_BUILDING", "google-geocoding", true]]);
});

test("findEntrance keeps the map pin, noting the outline, when the building lists no entrances", async t => {
  const { trial, saved } = arrange(t, { places: [], building: { buildings: [{ place_id: "mcdonalds" }], entrances: [] } });

  const { entrance } = await findEntrance(trial, REQUEST, DESTINATION);

  assert.deepEqual(entrance, { source: "places_pin", location: { lat: 40.7005, lng: -74 }, distanceMeters: 56, besideBuilding: false });
  const row = await saved();
  assert.deepEqual(row.steps.map((step: any) => [step.name, step.response, step.success]),
    [["building_entrances", "NO_ENTRANCES_LISTED", false]]);
});

test("findEntrance ignores another building's entrances for a small business inside it", async t => {
  const { trial } = arrange(t, { places: [], building: {
    buildings: [{ place_id: "office-tower" }], entrances: [{ location: { lat: 40.7004, lng: -74 }, building_place_id: "office-tower" }],
  } });

  const { entrance } = await findEntrance(trial, REQUEST, DESTINATION);

  assert.equal(entrance.source, "places_pin");
  assert.equal(entrance.besideBuilding, undefined);
});

test("findEntrance warns when Google lists the destination as closed", async t => {
  const { trial } = arrange(t, { places: [] });

  const closedNow = await findEntrance(trial, REQUEST, { ...DESTINATION, openNow: false });
  const temporarilyClosed = await findEntrance(trial, REQUEST, { ...DESTINATION, openNow: false, businessStatus: "CLOSED_TEMPORARILY" });

  assert.equal(closedNow.closedNotice, " Google Maps lists McDonald's as closed right now.");
  assert.equal(temporarilyClosed.closedNotice, " Google Maps lists McDonald's as temporarily closed.");
});

function business(placeId: string, name: string, meters: number, address = "255 Greenwich St", extra: object = {}) {
  return place({ lat: REQUEST.lat + meters / 6_371_000 * 180 / Math.PI, lng: REQUEST.lng }, placeId, address, { name, ...extra });
}

test("Last Meters selects Target over nearer same-building counters and preserves every Place ID", async t => {
  const { trial, requests } = arrange(t, { places: [business("mobile", "Target Mobile", 15), business("grocery", "Target Grocery", 18), business("main", "Target", 25)] });
  const result = await verifyDestination(trial, REQUEST, "Target");
  const destination = result.kind === "ok" ? result.value : assert.fail();
  assert.equal(destination.placeId, "main");
  assert.equal(destination.placeName, "Target");
  assert.deepEqual(destination.placeCandidates.map(candidate => candidate.placeId).sort(), ["grocery", "main", "mobile"]);
  assert.equal(requests.length, 1, "the original near-result rule still skips Text Search");
});

test("Last Meters exact subsidiary query selects Target Mobile rather than a nearer parent", async t => {
  const { trial } = arrange(t, { places: [business("main", "Target", 10), business("mobile", "Target Mobile", 30)] });
  const result = await verifyDestination(trial, REQUEST, "Target Mobile");
  assert.equal(result.kind === "ok" && result.value.placeId, "mobile");
});

test("Last Meters weaker names at other addresses do not create a false branch warning", async t => {
  const { trial } = arrange(t, { places: [business("mobile", "Target Mobile", 15, "600 Broadway"), business("main", "Target", 25)] });
  const result = await verifyDestination(trial, REQUEST, "Target");
  assert.equal(result.kind === "ok" && result.value.placeId, "main");
});

for (const [accuracy, expected] of [[5, "ok"], [40, "exit"]] as const) test(`Last Meters different-address branches with GPS accuracy ${accuracy} retain ${expected} behavior`, async t => {
  const { trial, rows } = arrange(t, { places: [business("a", "Target", 50, "1 A St"), business("b", "Target", 80, "2 B St")] });
  const result = await resolveLastMetersStep(await verifyDestination(trial, { ...REQUEST, gpsAccuracyMeters: accuracy }, "Target"));
  assert.equal(result.kind, expected);
  if (expected === "exit") assert.deepEqual(rows[0].safetyReasons, ["destination_branch_ambiguous"]);
});

test("Last Meters explicit business address selects the requested branch, not the nearest branch", async t => {
  const { trial } = arrange(t, { places: [business("wrong", "Target", 10, "600 Broadway"), business("unrelated", "Other Store", 5), business("right", "Target", 60)] });
  const result = await verifyDestination(trial, REQUEST, "Target, 255 Greenwich Street");
  assert.equal(result.kind === "ok" && result.value.placeId, "right");
});

/** `choose` runs verifyDestination on these Google results and returns the chosen Place ID, if any. */
function startChoosing(t: TestContext) {
  const google: Google = { places: [] };
  const { trial, rows } = arrange(t, google);
  const choose = async (destination: string, ...places: object[]) => {
    google.places = places;
    const result = await verifyDestination(trial, REQUEST, destination);
    return result.kind === "ok" ? result.value.placeId : undefined;
  };
  return { google, trial, rows, choose };
}

test("Last Meters ignores the names of places it can't choose", async t => {
  const { google, trial, rows, choose } = startChoosing(t);
  for (const [meters, extra] of [
    [2000, {}], [501, {}], [40, { business_status: "CLOSED_PERMANENTLY" }], [40, { place_id: undefined }], [40, { geometry: {} }],
  ] as const) {
    const unavailable = (name: string, address: string) => business("unavailable", name, meters, address, extra);
    const label = JSON.stringify([meters, ...Object.keys(extra)]);
    const similar = business("similar", "38 Warren Pl", 30, "38 Warren Pl");
    // 38 Warren St is still an address, not a name that 38 Warren Pl is close to.
    assert.equal(await choose("38 Warren St", similar, business("right", "Noho Books", 60, "38 Warren St"), unavailable("38 Warren St", "38 Warren St")), "right", label);
    assert.equal(await choose("38 Warren St", similar, unavailable("38 Warren St", "38 Warren St")), undefined, label);
    // A request with a name and an address still needs both.
    assert.equal(await choose("Target 255 Greenwich St", business("wrong", "Target", 30, "600 Broadway"), business("right", "Target", 60),
      unavailable("Target 255 Greenwich St", "255 Greenwich St")), "right", label);
    assert.equal(await choose("Pier 57 Food Hall", business("part", "Food Hall", 30), unavailable("Pier 57 Food Hall", "25 11th Ave")), undefined, label);
  }
  // The log still lists places that can't be chosen.
  google.places = [business("right", "Noho Books", 60, "38 Warren St"), business("far", "38 Warren St", 2000, "38 Warren St")];
  const result = await verifyDestination(trial, REQUEST, "38 Warren St");
  const { placeCandidates, candidateSummary } = result.kind === "ok" ? result.value : assert.fail();
  assert.deepEqual(placeCandidates.map(({ placeId, relevant }) => [placeId, relevant]), [["right", true], ["far", false]]);
  assert.match(candidateSummary, /; 2 raw results\n/);
  // Last Meters still asks which unit the user means.
  google.places = [business("four", "Noho Books", 30, "38 Warren St #4"), business("five", "Upstairs Yoga", 35, "38 Warren St #5"),
    business("closed", "38 Warren St", 40, "38 Warren St", { business_status: "CLOSED_PERMANENTLY" })];
  await resolveLastMetersStep(await verifyDestination(trial, REQUEST, "38 Warren St"));
  assert.deepEqual(rows[0].safetyReasons, ["destination_branch_ambiguous"]);
});

test("Last Meters puts places at the requested address before a place with that name on another street", async t => {
  const { choose } = startChoosing(t);
  // OpenStreetMap lists the building named 642 9th Ave at 359 W 45th St.
  assert.equal(await choose("642 9th Ave", business("building", "642 9th Ave", 40, "359 W 45th St"), business("cafe", "Corner Cafe", 60, "642 9th Ave")), "cafe");
  assert.equal(await choose("40 St Marks Place", business("building", "40 St Marks Place", 40, "131 2nd Ave"), business("tea", "Tea Shop", 60, "40 St Marks Pl")), "tea");
  assert.equal(await choose("Target 255 Greenwich St", business("elsewhere", "Target 255 Greenwich St", 40, "600 Broadway"), business("right", "Target", 60)), "right");
  // Among the places at the address, the one with that name still comes first.
  assert.equal(await choose("38 Warren St", business("elsewhere", "38 Warren St", 30, "200 Broadway"), business("shop", "Noho Books", 40, "38 Warren St"),
    business("right", "38 Warren St", 60, "38 Warren St")), "right");
  // Without a place at the address, the name is enough.
  assert.equal(await choose("520 Park Avenue", business("building", "520 Park Avenue", 60, "45 E 60th St"), business("cafe", "Corner Cafe", 40, "500 Park Ave")), "building");
  // The tavern at 80 St Marks Pl isn't the theater, so the theater's full name still decides.
  assert.equal(await choose("Theatre 80 St Marks", business("tavern", "Corner Tavern", 40, "80 St Marks Pl"), business("theater", "Theatre 80 St. Marks", 60, "131 2nd Ave")), "theater");
  // "Court" could be the whole street, but 10 Court still finds 10 Court St.
  assert.equal(await choose("10 Court", business("right", "Noho Books", 60, "10 Court St")), "right");
  // These start with a street's number, not a door number: a clothing store and a subway station.
  assert.equal(await choose("2nd Street", business("cafe", "Corner Cafe", 30, "2nd St"), business("store", "2nd STREET", 60, "2875 Broadway")), "store");
  assert.equal(await choose("116 St", business("cafe", "Corner Cafe", 30, "116 St Nicholas Ave"), business("station", "116 St", 60, "New York")), "station");
});

test("Last Meters chooses a place with the full name over a nearer one with a similar name", async t => {
  const { choose } = startChoosing(t);
  assert.equal(await choose("PS 234 Independence School", business("similar", "I.S. 234 Independence School", 30, "1 Main St"),
    business("right", "P.S. 234 Independence School", 60, "292 Greenwich St")), "right");
  assert.equal(await choose("3101 38th Rd", business("similar", "31-01 38th Dr", 30, "31-01 38th Dr"), business("right", "31-01 38th Rd", 60, "31-01 38th Rd")), "right");
});

test("Last Meters does not verify a place outside 500 m, while the shared lookup retains its old radius", async t => {
  const { trial, rows, googleRequests } = arrange(t, { places: [business("far", "Target", 600)] });
  const shared = await getVerifiedNearbyDestination(REQUEST.lat, REQUEST.lng, "Target");
  assert.equal(shared.placeId, "far");
  const result = await resolveLastMetersStep(await verifyDestination(trial, REQUEST, "Target"));
  assert.equal(result.kind, "exit");
  assert.equal(rows[0].error, "destination_not_verified");
  assert.match(rows[0].steps[0].error, /within 500 meters/);
  for (const request of googleRequests.filter(request => request.url.includes("/textsearch/"))) assert.equal(request.params.radius, 5000);
});

test("Last Meters skips closed, invalid and missing-ID candidates before selecting a valid business", async t => {
  const { trial } = arrange(t, { places: [
    business("closed", "Target", 5, undefined, { business_status: "CLOSED_PERMANENTLY" }),
    business("invalid", "Target", 1, undefined, { geometry: { location: { lat: 200, lng: -74 } } }),
    business("nonfinite", "Target", 1, undefined, { geometry: { location: { lat: NaN, lng: -74 } } }),
    business("missing", "Target", 2, undefined, { place_id: undefined }), business("valid", "Target", 60),
  ] });
  const result = await verifyDestination(trial, REQUEST, "Target");
  assert.equal(result.kind === "ok" && result.value.placeId, "valid");
  const logs = result.kind === "ok" ? result.value.placeCandidates : assert.fail();
  assert.ok(logs.every(candidate => Number.isFinite(candidate.distanceMeters)));
  assert.ok(!logs.some(candidate => ["invalid", "nonfinite"].includes(candidate.placeId || "")));
});

test("Last Meters ambiguity examines eligible candidates beyond the first eight diagnostic rows", async t => {
  const { trial, rows } = arrange(t, { places: [
    ...Array.from({ length: 8 }, (_, index) => business(`unrelated-${index}`, "Other Store", index + 1, `${index} Other St`)),
    business("main", "Target", 60), business("branch", "Target", 65, "600 Broadway"),
  ] });
  const result = await resolveLastMetersStep(await verifyDestination(trial, REQUEST, "Target"));
  assert.equal(result.kind, "exit");
  assert.deepEqual(rows[0].safetyReasons, ["destination_branch_ambiguous"]);
  assert.equal(rows[0].placeCandidates.length, 10);
});

test("Last Meters Hybrid reuses the original Legacy fallback requests without adding calls or changing parameters", async t => {
  const { trial, googleRequests } = arrange(t, { places: [business("mobile", "Target Mobile", 300)], textPlaces: [business("main", "Target", 280)] });
  const result = await verifyDestination(trial, REQUEST, "Target");
  assert.equal(result.kind === "ok" && result.value.placeId, "main");
  assert.deepEqual(googleRequests.map(request => request.url), [
    "https://maps.googleapis.com/maps/api/place/nearbysearch/json", "https://maps.googleapis.com/maps/api/place/textsearch/json",
  ]);
  assert.deepEqual(googleRequests[0].params, { location: "40.7,-74", rankby: "distance", keyword: "Target", key: "test-maps" });
  assert.deepEqual(googleRequests[1].params, { query: "Target", location: "40.7,-74", radius: 5000, key: "test-maps" });
});

test("Hybrid does not change fallback coverage when a near subsidiary hides an unreturned exact name", async t => {
  const { trial, requests } = arrange(t, { places: [business("mobile", "Target Mobile", 15)], textPlaces: [business("main", "Target", 25)] });
  const result = await verifyDestination(trial, REQUEST, "Target");
  assert.equal(result.kind === "ok" && result.value.placeId, "mobile");
  assert.equal(requests.length, 1, "ranking cannot recover an exact business from a Text Search that never ran");
});

test("shared callers retain distance-first selection when they do not opt into Hybrid", async t => {
  arrange(t, { places: [business("mobile", "Target Mobile", 15), business("main", "Target", 25)] });
  const destination = await getVerifiedNearbyDestination(REQUEST.lat, REQUEST.lng, "Target");
  assert.equal(destination.placeId, "mobile");
});
