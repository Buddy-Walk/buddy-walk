import { doorAt, drawCityPlan, toLatLng, type CitySquare, type LatLng, type Point } from "../../server/utils/cityPlan";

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
