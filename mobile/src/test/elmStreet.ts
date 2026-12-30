import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import axios from "axios";
import OpenAI from "openai";
import sharp from "sharp";
import { LastMetersService, type LastMetersRunOptions } from "../../server/services/lastMetersService";
import { lastMetersTestLogService } from "../../server/services/lastMetersTestLog";
import {
  distanceMeters, doorAt, drawCityPlan, loadCityPlan, toLatLng, toPoint, type CitySquare, type LatLng, type Point,
} from "../../server/utils/cityPlan";
import { setTestEnv } from "./testEnv";

// An invented town for the Last Meters tests. Elm Street runs from west to
// east, 10 m wide, with a sidewalk of 4 m and a row of shops 20 m wide on each
// side: even door numbers in the north, odd ones in the south. Oak Avenue
// crosses it at the east end, past the last shops. Street View has a camera
// every 15 m along Elm Street.

export const TOWN: LatLng = { lat: 40.01, lng: -73.01 };

const SHOPS = [-60, -40, -20, 0, 20, 40, 60].flatMap((east, i) => [
  { number: `${100 + 2 * i}`, east, wall: 9, back: 25 },
  { number: `${101 + 2 * i}`, east, wall: -9, back: -25 },
]);

/** What the city's maps say about the town. */
export function citySquareOf(town: LatLng): CitySquare {
  const at = (east: number, north: number): [number, number] => {
    const { lat, lng } = toLatLng(town, { east, north });
    return [lng, lat];
  };
  const street = (street_name: string, from: [number, number], to: [number, number]) =>
    ({ street_name, streetwidth: "32.8", rw_type: "1", the_geom: { type: "MultiLineString", coordinates: [[from, to]] } });
  return {
    streets: [street("ELM", at(-200, 0), at(200, 0)), street("OAK", at(80, -200), at(80, 200))],
    buildings: SHOPS.map(({ number, east, wall, back }) => ({
      bin: number,
      the_geom: { type: "MultiPolygon", coordinates: [[[at(east - 10, wall), at(east + 10, wall), at(east + 10, back), at(east - 10, back), at(east - 10, wall)]]] },
    })),
    doors: SHOPS.map(({ number, east, wall }) => ({
      house_number: number, street_name: "ELM", bin: number,
      the_geom: { type: "Point", coordinates: at(east, wall + Math.sign(wall) * 1.5) },
    })),
  };
}

export const PLAN = drawCityPlan(citySquareOf(TOWN), TOWN);
/** The store in the middle of the north side. */
export const BOOKS = { placeName: "Corner Books", placeAddress: "106 Elm St, Sometown", types: ["book_store"] };
export const BOOKS_DOOR = doorAt(PLAN, BOOKS.placeAddress)!;
/** On the sidewalk, 3 m from its door. */
export const IN_FRONT: Point = { east: 0, north: 6 };
export const CAMERAS = [-60, -45, -30, -15, 0, 15, 30, 45, 60].map(east => ({ panoId: `camera${east}`, point: { east, north: 0 }, ageYears: 1 }));

/** One letter for each part of the photo, left to right: E a door, f only the front, . neither. */
const sidesOf = (parts: string) =>
  Object.fromEntries([...parts].map((part, i) => [`part_${i + 1}`, { front: part !== ".", entrance: part === "E" }]));

/** Whether the photo shows the store, and in which of its parts. */
export function storeInPhoto(answer: string, identifiedBy = "nothing", evidence = "", parts = ".....", howFar = "cannot_tell"): string {
  return JSON.stringify({
    photo_shows: "A street.", place_in_photo: answer, identified_by: identifiedBy, evidence, how_far: howFar,
    ...sidesOf(parts),
  });
}

type Sign = { text: string; kind: string };
/** The signs in the photo, for the whole photo and for each of its five parts. */
export function signsInPhoto(whole: Sign[] = [], parts: Sign[][] = [[], [], [], [], []]): string {
  return JSON.stringify({ photo_shows: "A street.", whole_photo: whole, ...Object.fromEntries(parts.map((signs, i) => [`part_${i + 1}`, signs])) });
}

/** What Street View shows of the store. */
export function storeInStreetView(fields: Record<string, string> = {}): string {
  return JSON.stringify({
    pictures_show: "Shops.", answer: "not_there", identified_by: "nothing", evidence: "", points_to: "nothing", picture: "none", third: "none",
    other_business: "", ...fields,
  });
}
export const DOOR_IN_STREET_VIEW = { answer: "found", identified_by: "name", evidence: "CORNER BOOKS", points_to: "door", picture: "B", third: "middle" };

/** Whether the photo shows the entrance that Street View shows, and in which of its parts. */
export const entranceInPhoto = (answer: string, parts = ".....", howFar = "cannot_tell") =>
  JSON.stringify({ street_view_shows: "A shop.", photo_shows: "A door.", same: "", different: "", same_front: answer, how_far: howFar, ...sidesOf(parts) });

/** One app request, and what Google, the city and OpenAI answer to it. */
export interface World {
  town: LatLng;
  /** Where the phone says it is, in metres from the middle of the town. */
  phone: Point;
  heading?: number;
  gpsAccuracyMeters: number;
  destination: string;
  image: string;
  /** Nearby Search results; the first is the store. */
  places: object[];
  /** The entrances that Google prefers for the store. */
  googleEntrances: Point[] | Error;
  cityAnswers: boolean;
  /** A reply about Street View can depend on the camera that took the pictures. */
  replies: Record<"destination_in_photo" | "photo_signs" | "store_entrance" | "entrance_in_photo", string | Error | ((panoId: string) => string)>;
}

export function placeAt(town: LatLng, point: Point, changes: object = {}): object {
  return {
    place_id: "books", name: BOOKS.placeName, vicinity: BOOKS.placeAddress, geometry: { location: toLatLng(town, point) }, types: BOOKS.types, ...changes,
  };
}

const smallPhoto = sharp({ create: { width: 60, height: 80, channels: 3, background: "gray" } }).jpeg().toBuffer()
  .then(jpeg => `data:image/jpeg;base64,${jpeg.toString("base64")}`);

/** The user is on the store's sidewalk, one shop to the east, facing the other side. Street View shows the store's door. */
export async function elmStreet(town = TOWN): Promise<World> {
  return {
    town, phone: { east: 20, north: 6 }, heading: 180, gpsAccuracyMeters: 5, destination: "Corner Books", image: await smallPhoto,
    places: [placeAt(town, { east: 0, north: 12 })],
    googleEntrances: [],
    cityAnswers: true,
    replies: {
      destination_in_photo: storeInPhoto("no"),
      photo_signs: signsInPhoto(),
      store_entrance: storeInStreetView(DOOR_IN_STREET_VIEW),
      entrance_in_photo: entranceInPhoto("no"),
    },
  };
}

/** What Google, the city and OpenAI were asked in the current run, and the Trials it saved. */
interface Run { world: World; sent: string[]; rows: Record<string, any>[] }
const runs = new WeakMap<TestContext, Run>();

/** Stands in for everything outside the server until the test ends. Only once for each test: of two fakes of one method, Node leaves the first behind. */
function imitateOthers(t: TestContext, run: Run): void {
  setTestEnv(t, { GOOGLE_MAPS_API_KEY: "test-maps", OPENAI_API_KEY: "test-openai" });
  t.mock.method(axios, "get", async (url: string, { params, headers }: any) => {
    const { town, places, googleEntrances, cityAnswers } = run.world;
    if (url.includes("/place/nearbysearch/")) return { data: { status: places.length ? "OK" : "ZERO_RESULTS", results: places } };
    if (url.includes("/place/textsearch/") || url.includes("/geocode/")) return { data: { status: "ZERO_RESULTS", results: [] } };
    if (url.includes("places.googleapis.com")) {
      run.sent.push(`${headers["X-Goog-FieldMask"]} of ${url.split("/").at(-1)}`);
      if (googleEntrances instanceof Error) throw googleEntrances;
      const listed = (point: Point, tags?: string[]) => {
        const { lat, lng } = toLatLng(town, point);
        return { location: { latitude: lat, longitude: lng }, tags };
      };
      // It also lists a door right next to the store that it does not prefer.
      return { data: googleEntrances.length ? { entrances: [listed({ east: 1, north: 9 }), ...googleEntrances.map(point => listed(point, ["PREFERRED"]))] } : {} };
    }
    if (url.includes("data.cityofnewyork.us")) {
      if (!cityAnswers) throw new Error("Request failed with status code 503");
      const { streets, buildings, doors } = citySquareOf(town);
      return { data: params.$select.startsWith("street_name") ? streets : params.$select.startsWith("bin") ? buildings : doors };
    }
    const { key: _key, ...asked } = params;
    run.sent.push(`${url.split("/").at(-1)} ${JSON.stringify(asked)}`);
    if (!url.endsWith("/metadata")) return { data: Buffer.from(params.pano) };
    const [lat, lng] = params.location.split(",").map(Number);
    const near = toPoint(town, { lat, lng });
    const camera = CAMERAS.find(({ point }) => distanceMeters(point, near) <= params.radius);
    return { data: camera
      ? { status: "OK", pano_id: camera.panoId, copyright: "© Google", date: "2026-05", location: toLatLng(town, camera.point) }
      : { status: "ZERO_RESULTS" } };
  });
  t.mock.method(OpenAI.Chat.Completions.prototype, "create", async (request: any) => {
    const reply = run.world.replies[request.response_format.json_schema.name as keyof World["replies"]];
    assert.ok(reply, "only these four questions are asked");
    run.sent.push(JSON.stringify(request.messages));
    if (reply instanceof Error) throw reply;
    const [picture] = request.messages.at(-1).content.filter((part: any) => part.type === "image_url");
    const content = typeof reply === "string" ? reply : reply(Buffer.from(picture.image_url.url.split(",")[1], "base64").toString());
    return { choices: [{ message: { content } }], usage: { total_tokens: 10 } };
  });
  t.mock.method(lastMetersTestLogService, "record", async (row: Record<string, any>) => {
    run.rows.push(row);
    return `trial-${run.rows.length}`;
  });
}

/** Runs one request the way the app's request runs, and returns the answer, the saved Trial and everything sent to Street View and OpenAI. */
export async function runOnElmStreet(t: TestContext, world: World, options: LastMetersRunOptions = { requestPath: "/api/last-meters" }) {
  let run = runs.get(t);
  if (!run) {
    runs.set(t, run = { world, sent: [], rows: [] });
    imitateOthers(t, run);
  }
  Object.assign(run, { world, sent: [], rows: [] });
  const now = Date.now();
  const position = toLatLng(world.town, world.phone);
  // The plan loads next to the other steps. Loaded beforehand, the steps are always saved in the same order.
  await loadCityPlan(position).catch(() => undefined);
  const result = await new LastMetersService().runLastMeters({
    ...position, destination: world.destination, deviceHeading: world.heading, gpsAccuracyMeters: world.gpsAccuracyMeters, compassAccuracyLevel: 3,
    sensors: {
      photoCapturedAt: now, positionTimestamp: now, headingTimestamp: now, headingReference: "true",
      latestPosition: { ...position, accuracy: world.gpsAccuracyMeters, timestamp: now },
      latestHeading: world.heading ?? -1, latestHeadingTimestamp: now, latestHeadingReference: "true",
    },
  }, world.image, options);
  // An entrance search that nobody waits for ends here, while everything outside is still imitated.
  await nextTurn();
  const { rows, sent } = run;
  assert.equal(rows.length, 1, "one run saves one Trial");
  const body = (result.kind === "response" ? result.body : {}) as Record<string, any>;
  const step = (name: string) => rows[0].steps.find((logged: any) => logged.name === name);
  return { result, body, row: rows[0], step, sent };
}
