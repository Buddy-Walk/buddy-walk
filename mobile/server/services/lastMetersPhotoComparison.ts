import type OpenAI from "openai";
import { bearing, distanceMeters, type Point } from "../utils/cityPlan";
import { PARTS, photoContent } from "./lastMetersPhotoParts";
import { placeLine, readSides, SIDE_FIELDS, SIDE_PROMPT, type PhotoSearchPlace, type PhotoSighting } from "./lastMetersPhotoSearch";
import { takeEntrancePictures, viewOf, type StreetCamera } from "./lastMetersStreetView";
import type { LastMetersTrial } from "./lastMetersTrial";
import { askAboutPictures, pictureQuestion } from "./lastMetersVision";

// Step 2, once Street View has shown the store's entrance: does the user's
// photo show that same entrance? Many doors carry no name that can be read, so
// step 1 cannot tell whose they are. When the two are the same, the user is
// looking at the entrance, and its side in the photo is the direction.

const COMPARISON_PROMPT = `A blind pedestrian took a photo with a phone near the place they want to go to. You will receive the name of that place, then two Street View pictures of its front, the second one from closer. Its own sign or door is near the middle, and the shops next to it can be in the pictures too. After them comes the pedestrian's photo, whole and cut into ${PARTS.length} overlapping parts, from left to right.
Say whether the photo shows the place's own front or entrance.
The photo may just as well show the shop next door, the other side of the street, or nothing of interest. That it was taken nearby is no reason to say yes: a wrong yes can send the pedestrian to the wrong door.
First describe the place's own front in Street View, then what the photo shows: the doors and how many there are, their frames and handles, steps, windows, walls, awnings and all writing. Then say what is the same in both, and what is different.
Go by things that stay for years. Posters, goods, lights, shutters and the season change. The photo is usually taken from much closer and from another side, so it may show only a part of the front. Then answer:
- yes: both show the same special things, such as the same writing, the same steps, or the same row of doors and windows
- unsure: it could be the same front, but both only show common things, such as a glass door
- no: anything else, also when the photo shows a door next to the place's own, or a door with the name of another business
${SIDE_PROMPT}`;

const REPLY_FIELDS = {
  street_view_shows: { type: "string" },
  photo_shows: { type: "string" },
  same: { type: "string" },
  different: { type: "string" },
  same_front: { type: "string", enum: ["yes", "unsure", "no"] },
  ...SIDE_FIELDS,
};

/** `pictures` as takeEntrancePictures returns them, `images` as cutPhoto does. */
export function comparisonRequest(
  pictures: readonly string[], images: readonly string[], place: PhotoSearchPlace,
): OpenAI.Chat.ChatCompletionCreateParamsNonStreaming {
  return pictureQuestion("entrance_in_photo", COMPARISON_PROMPT, [
    { type: "text", text: placeLine(place) },
    ...["STREET VIEW", "STREET VIEW, CLOSER"].flatMap((label, i): OpenAI.Chat.ChatCompletionContentPart[] => [
      { type: "text", text: `--- ${label} ---` },
      { type: "image_url", image_url: { url: pictures[i], detail: "high" } },
    ]),
    ...photoContent(images),
  ], REPLY_FIELDS, 700);
}

/** Where the photo shows the entrance, or undefined unless the reply is sure that both are the same. */
export function readComparison(reply: string): PhotoSighting | undefined {
  const fields = JSON.parse(reply);
  const sides = readSides(fields);
  return fields.same_front === "yes" ? sides : undefined;
}

/** Compares the user's photo with what the camera that found the entrance shows of it. */
export function comparePhoto(
  trial: Pick<LastMetersTrial, "step">, images: readonly string[], place: PhotoSearchPlace, camera: StreetCamera, entrance: Point,
): Promise<PhotoSighting | undefined> {
  const view = { camera, heading: bearing(camera.point, entrance) };
  return askAboutPictures(trial, { name: "entrance_in_photo", ...viewOf(view) },
    async () => comparisonRequest(await takeEntrancePictures(view, distanceMeters(camera.point, entrance)), images, place), readComparison);
}
