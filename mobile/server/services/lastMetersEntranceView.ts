import type OpenAI from "openai";
import {
  bearing, canSee, distanceMeters, doorAt, look, nearestOnLine, step, toPoint, turnBetween, type CityPlan, type DoorPoint, type LatLng, type Point,
} from "../utils/cityPlan";
import { preferredEntrances } from "./googleMaps";
import { identifiesPlace, type PhotoSearchPlace } from "./lastMetersPhotoSearch";
import {
  degreesInView, findCameras, PICTURES, streetContent, takePictures, THIRDS, viewOf, wallsAt, type StreetCamera, type StreetView,
} from "./lastMetersStreetView";
import type { LastMetersTrial } from "./lastMetersTrial";
import type { VerifiedNearbyDestination } from "./verifiedDestination";
import { askAboutPictures, pictureQuestion } from "./lastMetersVision";

// Step 2: where the store's own entrance is. The city plan gives the wall that
// carries its door number. A Street View camera in front of that wall shows
// which door in it is the store's. When none of them shows the store, a camera
// looks at the entrance that Google lists for it. The user's position plays no
// part, so a bad GPS fix cannot spoil it.

export interface Entrance {
  /** The best guess. */
  point: Point;
  /** Everywhere it may be, with shares that add up to 1. */
  spots: { point: Point; share: number }[];
  source: "street_view_door" | "street_view_sign" | "door_number";
  /** The camera that shows it. Not set for the city's point: the door in front of that can be the neighbour's. */
  camera?: StreetCamera;
}

/** Which way from the middle of the pictures, and whether that is a door or only a sign. */
export interface EntranceSighting { degrees: number; door: boolean }

const CAMERA_SEARCH_METERS = [0, -10, 10, -20, 20, -30, 30, -40, 40];
const BEST_CAMERA_METERS = 14;
const CLOSEST_CAMERA_METERS = 5;
const FARTHEST_CAMERA_METERS = 40;
/** How far along the street the second and third camera look for a door that is not at the city's point. */
const NEXT_CAMERA_METERS = 18;
/** A store on a corner can have its entrance on the other street. */
const MOST_OTHER_STREETS = 2;
const STREET_REACH_METERS = 35;
const FARTHEST_ENTRANCE_METERS = 45;
/** How far around Google's entrance its camera is looked for. */
const AROUND_ENTRANCE_METERS = [10, 20];
/** The pictures are turned by up to this much, a different amount for each store, so that the middle is not always the right answer. */
const MOST_TURN_DEGREES = 20;
/**
 * How far off the best guess may be, and how often the entrance is in another
 * part of the same building's wall. On past Trials the city's point for the
 * door number was more than 5 m from the real door at four stores out of seven,
 * and a door or sign found in Street View was never more than 4 m from it.
 */
const SURENESS = {
  street_view_door: { spreadMeters: 3, elsewhere: 0.1 },
  street_view_sign: { spreadMeters: 5, elsewhere: 0.15 },
  door_number: { spreadMeters: 4, elsewhere: 0.5 },
};
/** The next part of the wall is a likelier place for the entrance than the far end. */
const ELSEWHERE_METERS = 20;
const WALL_STEP_METERS = 5;
const MOST_WALL_SPOTS = 40;
/** A row of shops can stand behind its own parking lot. */
const STREET_SIDE_METERS = 30;

/** Points along a building's wall where it faces a street. */
function streetWall(plan: CityPlan, building: string): Point[] {
  const corners = plan.outlines.find(outline => outline.building === building)?.outline ?? [];
  const around = corners.slice(1).reduce((sum, corner, i) => sum + distanceMeters(corners[i], corner), 0);
  const gap = Math.max(WALL_STEP_METERS, around / MOST_WALL_SPOTS);
  const points = corners.slice(1).flatMap((corner, i) => {
    const length = distanceMeters(corners[i], corner);
    const pieces = Math.round(length / gap);
    return Array.from({ length: pieces }, (_, k) => step(corners[i], bearing(corners[i], corner), ((k + 0.5) * length) / pieces));
  });
  const facesStreet = (point: Point) => Array.from({ length: 16 }, (_, i) => i * 22.5).some(degrees => {
    const outside = step(point, degrees, 2);
    return plan.surfaceAt(outside) !== "building" && look(plan, outside, degrees, STREET_SIDE_METERS).road !== null;
  });
  return points.filter(facesStreet);
}

/** A side of the building that faces a street: what to look at, and the street's point and direction in front of it. */
interface StreetSide { target: Point; foot: Point; along: number; toWall: number }

/** The side with the door number first, then the sides on other streets, nearest first. */
function streetSides(plan: CityPlan, door: DoorPoint): StreetSide[] {
  const pieces = plan.streets.flatMap(({ name, line }) => line.slice(1).map((end, i) => ({ name: name.toLowerCase(), line: [line[i], end] })));
  const side = (target: Point, line: readonly Point[]): StreetSide => {
    const foot = nearestOnLine(target, line);
    const along = bearing(line[0], line[1]);
    return { target, foot, along, toWall: (along + (turnBetween(along, bearing(foot, target)) > 0 ? 90 : -90) + 360) % 360 };
  };
  const away = (point: Point, line: readonly Point[]) => distanceMeters(point, nearestOnLine(point, line));
  const nearestPiece = (point: Point, among: typeof pieces) => among.reduce((best, piece) => (away(point, piece.line) < away(point, best.line) ? piece : best), among[0]);
  const own = pieces.filter(({ name }) => name && name === door.street.toLowerCase());
  const ownPiece = nearestPiece(door.point, own.length ? own : pieces);
  if (!ownPiece) return [];
  const wall = streetWall(plan, door.building);
  const others = [...new Set(pieces.map(({ name }) => name))].filter(name => name && name !== ownPiece.name).flatMap(name => {
    const street = pieces.filter(piece => piece.name === name);
    const reach = wall.map(point => away(point, nearestPiece(point, street).line));
    const closest = Math.min(...reach);
    if (closest > STREET_REACH_METERS) return [];
    // The middle of the wall that runs along this street.
    const facing = wall.filter((_, i) => reach[i] <= closest + 4);
    const target = { east: facing.reduce((sum, { east }) => sum + east, 0) / facing.length, north: facing.reduce((sum, { north }) => sum + north, 0) / facing.length };
    return [{ closest, side: side(target, nearestPiece(target, street).line) }];
  }).sort((a, b) => a.closest - b.closest).slice(0, MOST_OTHER_STREETS);
  return [side(door.point, ownPiece.line), ...others.map(other => other.side)];
}

/** Points along the store's streets to look for cameras at. None of them depends on the user. */
export function cameraSearchPoints(plan: CityPlan, door: DoorPoint): Point[] {
  return streetSides(plan, door).flatMap(({ foot, along }, i) =>
    CAMERA_SEARCH_METERS.slice(0, i === 0 ? undefined : 5).map(meters => step(foot, along, meters)));
}

/**
 * Up to five views, best first: one at the city's point for the door number,
 * one on each side of it, because the point can be 20 m from the real door of a
 * large building, and one from every other street the building stands on.
 */
export function entranceViews(plan: CityPlan, door: DoorPoint, cameras: readonly StreetCamera[], offset: number): StreetView[] {
  const views: StreetView[] = [];
  const [own, ...others] = streetSides(plan, door);
  if (!own) return views;
  const wanted = [
    ...[0, -NEXT_CAMERA_METERS, NEXT_CAMERA_METERS].map(shift => ({ target: step(door.point, own.along, shift), toWall: own.toWall, mustSee: shift === 0 ? door.point : null })),
    ...others.map(({ target, toWall }) => ({ target, toWall, mustSee: target })),
  ];
  for (const { target, toWall, mustSee } of wanted) {
    const best = cameras.map(camera => {
      const meters = distanceMeters(camera.point, target);
      const heading = bearing(camera.point, target);
      const sideways = Math.abs(turnBetween(toWall, heading));
      const usable = meters >= CLOSEST_CAMERA_METERS && meters <= FARTHEST_CAMERA_METERS && sideways <= 50 &&
        (mustSee ? canSee(plan, camera.point, mustSee) : look(plan, camera.point, heading, FARTHEST_CAMERA_METERS).wall !== null) &&
        views.every(view => view.camera.panoId !== camera.panoId);
      return { view: { camera, heading: (heading + offset + 360) % 360 }, usable, cost: Math.abs(meters - BEST_CAMERA_METERS) / 14 + sideways / 45 + camera.ageYears / 5 };
    }).filter(({ usable }) => usable).sort((a, b) => a.cost - b.cost)[0];
    if (best) views.push(best.view);
  }
  return views;
}

const ENTRANCE_PROMPT = `You will see three street pictures taken by one camera: A (left), B (middle) and C (right). They join edge to edge.
You will also get the name and door number of a place. Find the place's own entrance or its own sign in these pictures. It may not be there; that is a normal answer, and a wrong door can put a blind pedestrian in danger.
First describe in one sentence which businesses and doors you see. Then answer:
- found: something identifies the place: its name on a sign, its brand logo or its door number
- unsure: a front fits this kind of place, but nothing identifies it. A shop of the same kind is not proof.
- not_there: anything else
Say what identifies it, and copy that writing exactly. If you cannot read it, do not guess.
Point to the door if you can see it: say in which picture it is and in which third of that picture. If you cannot see the door, point to the sign and say so.
If another business is at that door number, copy its name.`;

const ENTRANCE_FIELDS = {
  pictures_show: { type: "string" },
  answer: { type: "string", enum: ["found", "unsure", "not_there"] },
  identified_by: { type: "string", enum: ["name", "brand", "building_number", "nothing"] },
  evidence: { type: "string" },
  points_to: { type: "string", enum: ["door", "sign", "nothing"] },
  picture: { type: "string", enum: [...PICTURES, "none"] },
  third: { type: "string", enum: [...THIRDS, "none"] },
  other_business: { type: "string" },
};

/** `pictures` as takePictures returns them. */
function entranceRequest(pictures: readonly string[], place: Pick<PhotoSearchPlace, "placeName" | "placeAddress">): OpenAI.Chat.ChatCompletionCreateParamsNonStreaming {
  return pictureQuestion("store_entrance", ENTRANCE_PROMPT, [
    { type: "text", text: `The place: "${place.placeName}", ${place.placeAddress}.` }, ...streetContent(pictures),
  ], ENTRANCE_FIELDS, 500);
}

/** Which way from the view's middle the reply points, or undefined when nothing it copied identifies the place. */
export function readEntranceReply(reply: string, place: PhotoSearchPlace): EntranceSighting | undefined {
  const fields = JSON.parse(reply);
  const degrees = degreesInView(fields?.picture, fields?.third);
  if (fields?.answer !== "found" || fields.points_to === "nothing" || degrees === undefined ||
      !identifiesPlace(fields.identified_by, String(fields.evidence ?? ""), place)) return undefined;
  return { degrees, door: fields.points_to === "door" };
}

/** Where the line from the camera meets a wall, the store's own when the picture's third holds any of it. */
export function entranceOnPlan(plan: CityPlan, door: DoorPoint, view: StreetView, sighting: EntranceSighting): Entrance | undefined {
  const meets = plan.outlines.length ? wallsAt(plan, view, sighting.degrees, FARTHEST_CAMERA_METERS + 10) : [wallThroughDoor(door, view, sighting.degrees)];
  const walls = meets.filter(({ outside }) => distanceMeters(outside, door.point) <= FARTHEST_ENTRANCE_METERS);
  const wall = walls.find(({ inside }) => plan.isInBuilding(inside, door.building)) ?? walls[0];
  return wall && entranceAt(plan, door, wall.outside, sighting.door ? "street_view_door" : "street_view_sign");
}

/** The same without the city's plan: the wall then runs through the door's point, straight across the view. */
function wallThroughDoor(door: DoorPoint, { camera, heading }: StreetView, degrees: number): { outside: Point; inside: Point } {
  const off = turnBetween(bearing(camera.point, door.point), heading + degrees);
  const point = step(camera.point, heading + degrees, distanceMeters(camera.point, door.point) / Math.cos((off * Math.PI) / 180));
  return { outside: point, inside: point };
}

/** The best guess, spots around it, and the rest of the wall, nearer parts more than farther ones. */
export function entranceAt(plan: CityPlan, door: DoorPoint, point: Point, source: Entrance["source"]): Entrance {
  const { spreadMeters, elsewhere } = SURENESS[source];
  const wall = streetWall(plan, door.building).map(other => ({ point: other, meters: distanceMeters(other, point) })).filter(({ meters }) => meters > spreadMeters)
    .map(other => ({ point: other.point, weight: Math.exp(-other.meters / ELSEWHERE_METERS) }));
  const total = wall.reduce((sum, { weight }) => sum + weight, 0);
  const near = wall.length ? 1 - elsewhere : 1;
  const around = [0, 90, 180, 270].map(degrees => ({ point: step(point, degrees, spreadMeters), share: 0.15 * near }));
  return { point, source, spots: [{ point, share: 0.4 * near }, ...around, ...wall.map(other => ({ point: other.point, share: (elsewhere * other.weight) / total }))] };
}

/** Where to look for an address the city does not list: the point of a street wall that is nearest to Google's own point for the store. */
function doorNearPin(plan: CityPlan, pin: Point): DoorPoint | undefined {
  const nearest = (points: readonly Point[]) => points.reduce((best, point) => (distanceMeters(point, pin) < distanceMeters(best, pin) ? point : best), points[0]);
  const buildings = plan.outlines.map(({ building, outline }) => ({ building, meters: plan.isInBuilding(pin, building) ? 0 : distanceMeters(pin, nearestOnLine(pin, outline)) }));
  const own = buildings.sort((a, b) => a.meters - b.meters)[0];
  const point = own && nearest(streetWall(plan, own.building));
  return point && { number: "", street: "", building: own.building, point };
}

/** A fixed turn for each store, between -20 and 20 degrees. */
const turnFor = (name: string) =>
  ([...name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 9973, 7) % (2 * MOST_TURN_DEGREES + 1)) - MOST_TURN_DEGREES;

type EntrancePlace = PhotoSearchPlace & Pick<VerifiedNearbyDestination, "placeId">;
type StepLog = Pick<LastMetersTrial, "step">;

/** Asks whether a camera shows the store, and works out where its door or sign is. */
async function lookForStore(trial: StepLog, plan: CityPlan, place: EntrancePlace, door: DoorPoint, view: StreetView): Promise<Entrance | undefined> {
  const sighting = await askAboutPictures(trial, { name: "store_entrance", ...viewOf(view) },
    async () => entranceRequest(await takePictures(view), place), reply => readEntranceReply(reply, place),
    ({ degrees }) => Math.round(view.heading + degrees + 360) % 360);
  const entrance = sighting && entranceOnPlan(plan, door, view, sighting);
  return entrance && { ...entrance, camera: view.camera };
}

/** The entrance that Google lists for the store: of several, the one nearest to where the address is. */
async function googleEntrance(trial: StepLog, plan: CityPlan, { placeId }: EntrancePlace, address: Point): Promise<Point | undefined> {
  const startedAt = Date.now();
  let entrances: Point[] = [];
  let error: string | undefined;
  try {
    entrances = (await preferredEntrances(placeId)).map(entrance => toPoint(plan.middle, entrance));
    if (!entrances.length) error = "Google lists no entrance for this place.";
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "Google's entrances could not be loaded.";
  }
  const [nearest] = entrances.sort((a, b) => distanceMeters(a, address) - distanceMeters(b, address));
  trial.step({
    name: "google_entrance",
    prompt: "The entrance that Google lists for the place. It is only asked for when no camera in front of the address shows the place.",
    response: nearest ? `${entrances.length} listed, the nearest ${Math.round(distanceMeters(nearest, address))} meters from the address` : "",
    model: "google-places", success: nearest !== undefined, error, durationMs: Date.now() - startedAt,
  });
  return nearest;
}

/** The view of a point from the nearest camera, because that one is most nearly straight in front of it. Much older pictures count as farther away. */
export function viewOfPoint(plan: CityPlan, point: Point, cameras: readonly StreetCamera[], offset: number): StreetView | undefined {
  const [best] = cameras.map(camera => ({ camera, meters: distanceMeters(camera.point, point) }))
    .filter(({ camera, meters }) => meters >= CLOSEST_CAMERA_METERS && meters <= FARTHEST_CAMERA_METERS && canSee(plan, camera.point, point))
    .map(({ camera, meters }) => ({ camera, cost: meters / BEST_CAMERA_METERS + camera.ageYears / 5 }))
    .sort((a, b) => a.cost - b.cost);
  return best && { camera: best.camera, heading: (bearing(best.camera.point, point) + offset + 360) % 360 };
}

/**
 * One look at the entrance that Google lists. On past Trials it was the wrong
 * door at 6 stores out of 35, so it only says where to look: without a picture
 * that shows the store there, it does not count.
 */
async function lookAtGoogleEntrance(trial: StepLog, plan: CityPlan, place: EntrancePlace, address: Point, stop: AbortSignal): Promise<Entrance | undefined> {
  const point = await googleEntrance(trial, plan, place, address);
  if (!point || stop.aborted) return undefined;
  const around = AROUND_ENTRANCE_METERS.flatMap(meters => Array.from({ length: 8 }, (_, i) => step(point, i * 45, meters)));
  const view = viewOfPoint(plan, point, await findCameras(plan, [point, ...around]), turnFor(place.placeName));
  return view && lookForStore(trial, plan, place, { number: "", street: "", building: doorNearPin(plan, point)?.building ?? "", point }, view);
}

/**
 * Looks for the store's own entrance in Street View: in front of its address
 * first, then where Google lists an entrance. Without a picture that shows the
 * store, it is the city's point for the door number. When the city does not
 * list the address either, there is no entrance: Google's own point alone gave
 * wrong turns on past Trials. `stop` ends the search once nobody needs it.
 */
export async function findStoreEntrance(
  trial: StepLog, plan: CityPlan, place: EntrancePlace, pin: LatLng, stop: AbortSignal,
): Promise<Entrance | undefined> {
  const pinPoint = toPoint(plan.middle, pin);
  const listed = doorAt(plan, place.placeAddress);
  const door = listed ?? doorNearPin(plan, pinPoint);
  if (door) {
    const cameras = await findCameras(plan, cameraSearchPoints(plan, door));
    for (const view of entranceViews(plan, door, cameras, turnFor(place.placeName))) {
      if (stop.aborted) break;
      const entrance = await lookForStore(trial, plan, place, door, view);
      if (entrance) return entrance;
    }
  }
  const listedByGoogle = stop.aborted ? undefined : await lookAtGoogleEntrance(trial, plan, place, door?.point ?? pinPoint, stop);
  return listedByGoogle ?? (listed && entranceAt(plan, listed, listed.point, "door_number"));
}
