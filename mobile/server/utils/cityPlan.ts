import axios from "axios";

// A plan of the streets around a place, seen from above: buildings, roads and
// door numbers. It comes from New York City's open maps, which are free and
// need no key, because Google does not hand out its own plan as data. They are
// asked for in fixed squares about 2 km wide, so the city never learns where
// the user is.

const ROADS_URL = "https://data.cityofnewyork.us/resource/inkn-q76z.json";
const BUILDINGS_URL = "https://data.cityofnewyork.us/resource/5zhs-2jue.json";
const DOORS_URL = "https://data.cityofnewyork.us/resource/uf93-f8nk.json";
const REQUEST_TIMEOUT_MS = 15_000;
/** The city's server drops a request now and then. */
const TRIES = 2;
/** Trials come in rows at one place, and a square takes seconds to download and about 20 MB of memory. */
const MOST_SQUARES = 3;
const SQUARE_DEGREES = 0.02;
/** About 300 m around a square, so a user near its edge still has the surroundings. */
const MARGIN_DEGREES = 0.003;
const METERS_PER_DEGREE = 111_320;
const METERS_PER_FOOT = 0.3048;
/** The city's code for an ordinary street. Tunnels, footpaths and ferry lines have others. */
const STREET = "1";
/** For the few streets without a width in the city's list. */
const USUAL_ROAD_FEET = 30;
/** How far the plan reaches from its middle, in each direction: as far as a store can be, and its building behind it. */
const PLAN_REACH_METERS = 300;
/** The city's point for a door number lies about 1.5 m inside the wall. */
const DOOR_INSIDE_WALL_METERS = 3;

export interface LatLng { lat: number; lng: number }
/** Metres from the middle of the plan. */
export interface Point { east: number; north: number }

type Ring = [number, number][];
interface Shape { type: string; coordinates: unknown }
export interface CitySquare {
  streets: { the_geom?: Shape; street_name?: string; streetwidth?: string; rw_type?: string }[];
  buildings: { the_geom?: Shape; bin?: string }[];
  doors: { the_geom?: Shape; house_number?: string; house_number_suffix?: string; street_name?: string; bin?: string }[];
}

export interface DoorPoint {
  number: string;
  /** Without its type or direction: "GREENWICH", "23". */
  street: string;
  building: string;
  point: Point;
}

export type Surface = "building" | "road" | "open";

export interface CityPlan {
  middle: LatLng;
  doors: DoorPoint[];
  /** The middle line of each street, for finding cameras along it. */
  streets: { name: string; line: Point[] }[];
  outlines: { building: string; outline: Point[] }[];
  surfaceAt(point: Point): Surface;
  isInBuilding(point: Point, building: string): boolean;
}

/** What a straight line meets first, in metres; null when it does not within reach. */
export interface Sightline { wall: number | null; road: number | null }

export function toPoint(middle: LatLng, { lat, lng }: LatLng): Point {
  return {
    east: (lng - middle.lng) * METERS_PER_DEGREE * Math.cos((middle.lat * Math.PI) / 180),
    north: (lat - middle.lat) * METERS_PER_DEGREE,
  };
}

export function toLatLng(middle: LatLng, { east, north }: Point): LatLng {
  return {
    lat: middle.lat + north / METERS_PER_DEGREE,
    lng: middle.lng + east / (METERS_PER_DEGREE * Math.cos((middle.lat * Math.PI) / 180)),
  };
}

export const distanceMeters = (a: Point, b: Point) => Math.hypot(a.east - b.east, a.north - b.north);
/** Degrees clockwise from north. */
export const bearing = (from: Point, to: Point) => ((Math.atan2(to.east - from.east, to.north - from.north) * 180) / Math.PI + 360) % 360;
export const step = (from: Point, degrees: number, meters: number): Point => ({
  east: from.east + Math.sin((degrees * Math.PI) / 180) * meters,
  north: from.north + Math.cos((degrees * Math.PI) / 180) * meters,
});
/** From one direction to another, in [-180, 180): right is positive. */
export const turnBetween = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;

/** The point on a line that is nearest. */
export function nearestOnLine(point: Point, line: readonly Point[]): Point {
  let nearest = line[0];
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const [east, north] = [b.east - a.east, b.north - a.north];
    const length = east * east + north * north;
    const along = length && Math.min(1, Math.max(0, ((point.east - a.east) * east + (point.north - a.north) * north) / length));
    const candidate = { east: a.east + along * east, north: a.north + along * north };
    if (distanceMeters(point, candidate) < distanceMeters(point, nearest)) nearest = candidate;
  }
  return nearest;
}

function inside({ east, north }: Point, outline: readonly Point[]): boolean {
  let within = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [a, b] = [outline[i], outline[j]];
    if (a.north > north !== b.north > north &&
        east < ((b.east - a.east) * (north - a.north)) / (b.north - a.north) + a.east) within = !within;
  }
  return within;
}

/** The fixed square a position falls in. Every position in it gives the same request. */
export function squareKey({ lat, lng }: LatLng): string {
  return `${Math.floor(lat / SQUARE_DEGREES)}_${Math.floor(lng / SQUARE_DEGREES)}`;
}

async function askCity<T>(url: string, key: string, columns: string, triesLeft = TRIES - 1): Promise<T[]> {
  const [row, column] = key.split("_").map(Number);
  const edge = (value: number) => Math.round(value * 1_000) / 1_000;
  const box = [
    edge((row + 1) * SQUARE_DEGREES + MARGIN_DEGREES), edge(column * SQUARE_DEGREES - MARGIN_DEGREES),
    edge(row * SQUARE_DEGREES - MARGIN_DEGREES), edge((column + 1) * SQUARE_DEGREES + MARGIN_DEGREES),
  ].join(", ");
  const params = { $select: `${columns},the_geom`, $where: `within_box(the_geom, ${box})`, $limit: 50_000 };
  try {
    return (await axios.get<T[]>(url, { params, timeout: REQUEST_TIMEOUT_MS })).data;
  } catch (error) {
    if (triesLeft === 0) throw error;
    return askCity(url, key, columns, triesLeft - 1);
  }
}

async function downloadSquare(key: string): Promise<CitySquare> {
  const [streets, buildings, doors] = await Promise.all([
    askCity<CitySquare["streets"][number]>(ROADS_URL, key, "street_name,streetwidth,rw_type"),
    askCity<CitySquare["buildings"][number]>(BUILDINGS_URL, key, "bin"),
    askCity<CitySquare["doors"][number]>(DOORS_URL, key, "house_number,house_number_suffix,street_name,bin"),
  ]);
  return { streets, buildings, doors };
}

const squares = new Map<string, Promise<CitySquare>>();

/** The square a position falls in, kept for the next Trials nearby. */
function citySquare(key: string): Promise<CitySquare> {
  const kept = squares.get(key);
  squares.delete(key);
  const square = kept ?? downloadSquare(key);
  squares.set(key, square);
  if (squares.size > MOST_SQUARES) squares.delete(squares.keys().next().value!);
  // A failed download must not stay.
  if (!kept) square.catch(() => { if (squares.get(key) === square) squares.delete(key); });
  return square;
}

/** The plan around a position. It has no doors or buildings outside New York City. */
export const loadCityPlan = async (middle: LatLng): Promise<CityPlan> => drawCityPlan(await citySquare(squareKey(middle)), middle);

/** The plan to go on with when the city's server does not answer. */
export const emptyCityPlan = (middle: LatLng): CityPlan => drawCityPlan({ streets: [], buildings: [], doors: [] }, middle);

/** The lines of a street, or the outer edges of a building. */
function rings(shape: Shape | undefined): Ring[] {
  if (shape?.type === "LineString") return [shape.coordinates as Ring];
  if (shape?.type === "MultiLineString") return shape.coordinates as Ring[];
  if (shape?.type === "Polygon") return [(shape.coordinates as Ring[])[0]];
  if (shape?.type === "MultiPolygon") return (shape.coordinates as Ring[][]).map(polygon => polygon[0]);
  return [];
}

/** Draws the plan around a position, one square metre at a time. */
export function drawCityPlan(square: CitySquare, middle: LatLng): CityPlan {
  const size = 2 * PLAN_REACH_METERS;
  const cells = new Uint8Array(size * size);
  const local = (ring: Ring) => ring.map(([lng, lat]) => toPoint(middle, { lat, lng }));
  const paint = (shape: readonly Point[], margin: number, value: number, covers: (point: Point) => boolean) => {
    const range = (values: number[]) => [
      Math.max(0, Math.floor(Math.min(...values) - margin + PLAN_REACH_METERS)),
      Math.min(size - 1, Math.ceil(Math.max(...values) + margin + PLAN_REACH_METERS)),
    ];
    const [west, east] = range(shape.map(point => point.east));
    const [south, north] = range(shape.map(point => point.north));
    for (let y = south; y <= north; y++) for (let x = west; x <= east; x++) {
      if (covers({ east: x + 0.5 - PLAN_REACH_METERS, north: y + 0.5 - PLAN_REACH_METERS })) cells[y * size + x] = value;
    }
  };
  const near = (points: readonly Point[]) => points.some(({ east, north }) => Math.max(Math.abs(east), Math.abs(north)) < PLAN_REACH_METERS + 100);
  const streets = square.streets.filter(street => street.rw_type === STREET).flatMap(street => rings(street.the_geom).map(local).filter(near).map(line => ({
    name: street.street_name ?? "", line,
    halfWidth: ((Number(street.streetwidth) || USUAL_ROAD_FEET) * METERS_PER_FOOT) / 2,
  })));
  const outlines = square.buildings.flatMap(({ the_geom, bin }) =>
    rings(the_geom).map(local).filter(near).map(outline => ({ building: bin ?? "", outline })));
  for (const { line, halfWidth } of streets) {
    paint(line, halfWidth, 2, point => distanceMeters(point, nearestOnLine(point, line)) <= halfWidth);
  }
  for (const { outline } of outlines) paint(outline, 0, 1, point => inside(point, outline));
  const doors = square.doors.flatMap(({ the_geom, house_number, house_number_suffix, street_name, bin }) => {
    if (the_geom?.type !== "Point" || !house_number) return [];
    const [point] = local([the_geom.coordinates as [number, number]]);
    return near([point]) ? [{ number: `${house_number}${house_number_suffix ?? ""}`, street: street_name ?? "", building: bin ?? "", point }] : [];
  });
  return {
    middle, doors, outlines, streets: streets.map(({ name, line }) => ({ name, line })),
    surfaceAt({ east, north }) {
      const [x, y] = [Math.floor(east + PLAN_REACH_METERS), Math.floor(north + PLAN_REACH_METERS)];
      if (x < 0 || y < 0 || x >= size || y >= size) return "open";
      return (["open", "building", "road"] as const)[cells[y * size + x]];
    },
    isInBuilding: (point, building) => outlines.some(other => other.building === building && inside(point, other.outline)),
  };
}

/** What someone at a point would meet first in a direction. */
export function look(plan: CityPlan, from: Point, degrees: number, reach: number): Sightline {
  let road: number | null = null;
  for (let meters = 1; meters <= reach; meters++) {
    const surface = plan.surfaceAt(step(from, degrees, meters));
    if (surface === "building") return { wall: meters, road };
    if (surface === "road") road ??= meters;
  }
  return { wall: null, road };
}

/** Standing at the curb, or between parked cars, is not across the street. */
const NARROWEST_STREET_METERS = 5;

/** Whether a street lies between two points. */
export function streetBetween(plan: CityPlan, from: Point, to: Point): boolean {
  const degrees = bearing(from, to);
  let road = 0;
  for (let meters = 1; meters < distanceMeters(from, to); meters++) if (plan.surfaceAt(step(from, degrees, meters)) === "road") road++;
  return road >= NARROWEST_STREET_METERS;
}

/** Whether nothing stands between two points. A point just inside its own wall can be seen. */
export function canSee(plan: CityPlan, from: Point, to: Point): boolean {
  const distance = distanceMeters(from, to);
  const { wall } = look(plan, from, bearing(from, to), Math.max(0, Math.floor(distance - DOOR_INSIDE_WALL_METERS)));
  return wall === null;
}

/** "W 23rd St" and "23" are one street, and so are "7th Ave" and "7". */
const streetWords = (street: string) => street.toLowerCase().replace(/(\d+)(?:st|nd|rd|th)\b/g, "$1").split(/[^a-z0-9]+/).filter(Boolean);

/** The city's door point for an address, or undefined when the plan has none. */
export function doorAt(plan: CityPlan, address: string): DoorPoint | undefined {
  for (const part of address.split(",")) {
    const [, number, street] = /^\s*(\d+(?:-\d+)?[a-z]?)\s+(.+)$/i.exec(part) ?? [];
    if (!number) continue;
    const words = streetWords(street);
    const door = plan.doors.find(candidate => candidate.number.toLowerCase() === number.toLowerCase() &&
      streetWords(candidate.street).length > 0 && streetWords(candidate.street).every(word => words.includes(word)));
    if (door) return door;
  }
  return undefined;
}
