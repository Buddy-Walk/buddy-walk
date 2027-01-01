import type OpenAI from "openai";
import { distanceMeters, type CityPlan, type Point } from "../utils/cityPlan";
import { normalizeMatchText } from "../utils/nearbyPlaces";
import { degreesOfParts, PARTS, photoContent } from "./lastMetersPhotoParts";
import type { LastMetersTrial } from "./lastMetersTrial";
import type { Landmark } from "./lastMetersUserPosition";
import { askAboutPictures, objectOf, pictureQuestion } from "./lastMetersVision";

// A sign stands still, so once its place is known it tells where the user
// stands. Step 1 reads the signs in the user's photo, and the city plan knows
// where a door number is. The model is not told what is looked for, so it can't
// be led.

const SIGN_KINDS = ["building_number", "shop_name", "building_name", "street_name", "advert", "vehicle", "other"] as const;

export interface PhotoSign {
  text: string;
  kind: (typeof SIGN_KINDS)[number];
  /** Right of the photo's middle, or left when negative; null when the parts do not settle it. */
  degrees: number | null;
}

const PHOTO_SIGNS_PROMPT = `A blind pedestrian took a photo with a phone so that a map can work out where they stand. You will receive the whole photo, then the same photo cut into ${PARTS.length} overlapping parts, from left to right.
First describe in one sentence what the photo shows. Then list, for the whole photo and for each part, the writing you can actually read in that image: building numbers and the names of shops, buildings, stations and streets.
Copy writing exactly. Do not guess letters or numbers you cannot read, and do not add names that are not clearly visible. Many images show no readable writing; their list is empty. Give a building number that is written in words as digits.
For each one say what it is on:
- building_number: the number of a building, on its door, wall or awning
- shop_name: the name of a shop or business, on its own front
- building_name: the name of a building, school or station, on that building
- street_name: a street sign on a pole
- advert: a poster, screen, banner or notice, even when it shows a brand's name
- vehicle: a car, van, truck, bicycle or food cart
- other: anything else`;

const SIGN = objectOf({ text: { type: "string" }, kind: { type: "string", enum: SIGN_KINDS } });

/** `images` as cutPhoto returns them. */
export function photoSignsRequest(images: readonly string[]): OpenAI.Chat.ChatCompletionCreateParamsNonStreaming {
  return pictureQuestion("photo_signs", PHOTO_SIGNS_PROMPT, photoContent(images), {
    photo_shows: { type: "string" },
    ...Object.fromEntries(["whole_photo", ...PARTS].map(image => [image, { type: "array", items: SIGN }])),
  }, 1_200);
}

/** The letters two pieces of one sign must share. */
const SHARED_LETTERS = 4;

/** Whether two texts, normalized, are one sign, read whole or cut by the edge of a part. */
function sameSign(a: string, b: string): boolean {
  if (a === b) return true;
  if (/^\d+$/.test(a) || /^\d+$/.test(b)) return a.split(" ").includes(b) || b.split(" ").includes(a);
  const [short, long] = [a.replace(/ /g, ""), b.replace(/ /g, "")].sort((x, y) => x.length - y.length);
  return short.length >= SHARED_LETTERS && long.includes(short);
}

/** The signs in the model's reply. Throws when it is not in the asked-for format. */
export function readPhotoSigns(reply: string): PhotoSign[] {
  const fields = JSON.parse(reply);
  if (!["whole_photo", ...PARTS].every(image => Array.isArray(fields?.[image]))) throw new Error("The signs are not in the asked-for format.");
  const signs: { plain: string; sign: PhotoSign; parts: number[] }[] = [];
  ["whole_photo", ...PARTS].forEach((image, part) => {
    for (const { text, kind } of fields[image] as PhotoSign[]) {
      const plain = normalizeMatchText(text) || text.trim();
      if (!plain) continue;
      let known = signs.find(other => sameSign(other.plain, plain));
      if (!known) signs.push(known = { plain, sign: { text: text.trim(), kind, degrees: null }, parts: [] });
      if (part > 0) known.parts.push(part);
    }
  });
  return signs.map(({ sign, parts }) => ({ ...sign, degrees: degreesOfParts(parts) }));
}

/** Reads the signs in the user's photo. */
export async function readSigns(trial: Pick<LastMetersTrial, "step">, images: readonly string[]): Promise<PhotoSign[]> {
  return await askAboutPictures(trial, { name: "photo_signs" }, async () => photoSignsRequest(images), readPhotoSigns) ?? [];
}

const LANDMARK_REACH_METERS = 90;
/** The model sometimes reads a door number that is not there, and one number is at more than one door. */
const NUMBER_LANDMARK = { spreadMeters: 3, wrong: 0.2 };

/** The door numbers in the photo that are on the city plan near the user. */
export function doorNumberLandmarks(plan: CityPlan, user: Point, signs: readonly PhotoSign[]): Landmark[] {
  return signs.filter(({ kind, degrees }) => kind === "building_number" && degrees !== null).flatMap(({ text, degrees }) => {
    const number = text.trim().toLowerCase();
    const places = plan.doors.filter(door => door.number.toLowerCase() === number && distanceMeters(door.point, user) <= LANDMARK_REACH_METERS)
      .map(({ point }) => point);
    return places.length ? [{ text, degrees: degrees!, places, ...NUMBER_LANDMARK }] : [];
  });
}
