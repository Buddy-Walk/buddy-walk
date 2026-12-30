import type OpenAI from "openai";
import { normalizeMatchText, signTextMatchesPlaceName } from "../utils/nearbyPlaces";
import { degreesOfParts, PARTS, photoContent } from "./lastMetersPhotoParts";
import type { LastMetersTrial } from "./lastMetersTrial";
import type { VerifiedNearbyDestination } from "./verifiedDestination";
import { askAboutPictures, objectOf, pictureQuestion } from "./lastMetersVision";

// Step 1, first photo question: is the Verified destination itself in the
// user's photo, and on which side? When it is, that side is the direction.

/** How far away something in the photo is. The model is good at these four, and poor at metres. */
const HOW_FAR = ["few_steps", "across_the_road", "farther", "cannot_tell"] as const;
export type HowFar = (typeof HOW_FAR)[number];

export type PhotoSearchPlace = Pick<VerifiedNearbyDestination, "placeName" | "placeAddress" | "types">;

/** Where the photo shows the place. */
export interface PhotoSighting {
  /** Right of the photo's middle, or left when negative; null when the photo does not settle the side. */
  degrees: number | null;
  /** The photo shows a door into the place, not only its front or sign. */
  doorSeen: boolean;
  howFar: HowFar;
}

/** How a question about the user's photo ends: how far away the place in it is, and in which parts. */
export const SIDE_PROMPT = `Say how far away the nearest part of the place in the photo is: few_steps (within about 10 metres on the pedestrian's own side), across_the_road, farther, or cannot_tell. When the place is not in the photo, say cannot_tell.
Last, look at each part on its own. Say whether it shows any of the place's own front or sign, and whether it shows a door into the place. When the place is not in the photo, both are false for every part.`;

export const SIDE_FIELDS = {
  how_far: { type: "string", enum: HOW_FAR },
  ...Object.fromEntries(PARTS.map(part => [part, objectOf({ front: { type: "boolean" }, entrance: { type: "boolean" } })])),
};

// The model is told the place, so it can be led into seeing it. That is why it
// may say "unsure" and has to name what identifies the place.
const PHOTO_SEARCH_PROMPT = `A blind pedestrian took a photo with a phone near the place they want to go to. You will receive the name of that place, then the whole photo, then the same photo cut into ${PARTS.length} overlapping parts, from left to right.
Say whether the place itself is in the photo: its own sign, its front or its entrance.
The photo may just as well show another business, the other side of the street, or nothing of interest. That it was taken nearby is no reason to say yes: a wrong yes can send the pedestrian to the wrong door.
First describe in one sentence what the photo shows. Then answer:
- yes: something in the photo identifies the place: its name, its logo or the look of its brand, or its building number
- unsure: what the photo shows fits this kind of place, but nothing identifies it
- no: anything else
Say what identifies it, and copy that writing or name that logo. When nothing does, say "nothing" and leave the writing empty.
${SIDE_PROMPT}`;

const REPLY_FIELDS = {
  photo_shows: { type: "string" },
  place_in_photo: { type: "string", enum: ["yes", "unsure", "no"] },
  identified_by: { type: "string", enum: ["name", "brand", "building_number", "nothing"] },
  evidence: { type: "string" },
  ...SIDE_FIELDS,
};

export function placeLine({ placeName, placeAddress, types }: PhotoSearchPlace): string {
  // Google sorts the types by letter, so none of them is the main one, and it gives these two to every business.
  const kinds = types.filter(type => type !== "establishment" && type !== "point_of_interest").join(", ").replace(/_/g, " ");
  return `The place: "${placeName}"${kinds && ` (${kinds})`}, ${placeAddress}.`;
}

/** `images` as cutPhoto returns them. */
export function photoSearchRequest(images: readonly string[], place: PhotoSearchPlace): OpenAI.Chat.ChatCompletionCreateParamsNonStreaming {
  return pictureQuestion(
    "destination_in_photo", PHOTO_SEARCH_PROMPT, [{ type: "text", text: placeLine(place) }, ...photoContent(images)], REPLY_FIELDS, 600,
  );
}

/** Whether writing on a sign is the place's name. Google's name for it can say more than the sign, or less. */
function isNameOf({ placeName, types }: PhotoSearchPlace, writing: string): boolean {
  const copied = normalizeMatchText(writing);
  // "Popeyes Louisiana Kitchen" has a "POPEYES" sign. "The" or "7" is not enough.
  if (copied.length >= 4 && `${normalizeMatchText(placeName)} `.startsWith(`${copied} `)) return true;
  // What Google adds in brackets, or after a comma or dash, need not be on the sign.
  const ownName = placeName.split(/[,(|]| [-–] /)[0];
  if (signTextMatchesPlaceName(writing, placeName) || signTextMatchesPlaceName(writing, ownName)) return true;
  // The name and the kind of place can be one word: "citibank" for Citi.
  const word = normalizeMatchText(ownName).replace(/ /g, "");
  return word !== "" && types.some(type => ` ${copied} `.includes(` ${word}${type.replace(/_/g, "")} `));
}

/** Whether what a reply copied is the place's own name or door number. A model can also take a notice in a window for its name. */
export function identifiesPlace(identifiedBy: unknown, evidence: string, place: PhotoSearchPlace): boolean {
  if (identifiedBy === "building_number") {
    const doorNumber = /^\s*(\d+(?:-\d+)?[a-z]?)\b/i.exec(place.placeAddress)?.[1];
    return doorNumber !== undefined && ` ${normalizeMatchText(evidence)} `.includes(` ${normalizeMatchText(doorNumber)} `);
  }
  return identifiedBy === "brand" || (identifiedBy === "name" && isNameOf(place, evidence));
}

/** Where a reply says the place is in the photo. Throws when it is not in the asked-for format. */
export function readSides(fields: any): PhotoSighting {
  if (!PARTS.every(part => typeof fields?.[part] === "object" && fields[part])) {
    throw new Error("The photo reply is not in the asked-for format.");
  }
  const partsWith = (what: "front" | "entrance") => PARTS.flatMap((part, i) => (fields[part][what] === true ? [i + 1] : []));
  const doors = partsWith("entrance");
  return {
    degrees: degreesOfParts(doors.length ? doors : partsWith("front")),
    doorSeen: doors.length > 0,
    howFar: HOW_FAR.find(howFar => howFar === fields.how_far) ?? "cannot_tell",
  };
}

/** Where the photo shows the place, or undefined when nothing in it identifies the place. */
export function readSighting(reply: string, place: PhotoSearchPlace): PhotoSighting | undefined {
  const fields = JSON.parse(reply);
  const sides = readSides(fields);
  return fields.place_in_photo === "yes" && identifiesPlace(fields.identified_by, String(fields.evidence ?? ""), place) ? sides : undefined;
}

/** Looks for the Verified destination in the user's photo. */
export function searchPhoto(trial: Pick<LastMetersTrial, "step">, images: readonly string[], place: PhotoSearchPlace): Promise<PhotoSighting | undefined> {
  return askAboutPictures(trial, { name: "destination_in_photo" }, async () => photoSearchRequest(images, place), reply => readSighting(reply, place));
}
