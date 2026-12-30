import { entranceGuidanceText, type EntranceGuidance } from "../../src/utils/entranceGuidance";
import { buildLastMetersSourceNote, formatLastMetersDistance } from "../utils/lastMetersNavigation";
import type { PhotoSighting } from "./lastMetersPhotoSearch";
import type { LastMetersRunResult } from "./lastMetersService";
import type { LastMetersTrial } from "./lastMetersTrial";
import type { Turn } from "./lastMetersTurn";
import type { VerifiedNearbyDestination } from "./verifiedDestination";

// What the user hears. A blind user cannot check a guess, so an answer is
// either a plain direction or "I can't tell which way". It never says
// "probably", and it never asks for another photo.

type Place = Pick<VerifiedNearbyDestination, "placeName" | "placeAddress">;

const ACCESS_NOTE = "Entrance accessibility has not been verified.";
const CHECK_FOR_STREET = "Check for a street in between.";
/** From this part of the spots on, a street in between is worth a word. So is not knowing. */
const STREET_SHARE = 0.2;
/** Why there is no turn, when it is not because the spots give different ones. */
const NO_TURN = {
  no_compass: "Your phone gave no compass reading.",
  no_entrance: "I could not find its entrance on the map.",
};

const notes = (...sentences: (string | false)[]) => sentences.filter(Boolean).map(sentence => (sentence as string).trim()).join(" ");
/** The GPS is often wrong by more than the distance to the door, so only a limit is ever said. */
const within = ({ withinMeters }: Turn) => `It is within about ${formatLastMetersDistance(withinMeters)}.`;

/** The saved answer, and what apps say that do not read entranceGuidance, stays true whichever way the user has turned since. */
function answerDirection(trial: LastMetersTrial, entranceGuidance: EntranceGuidance, heading?: number): Promise<LastMetersRunResult> {
  return trial.answer({ entranceGuidance }, {
    finalOutput: entranceGuidanceText(entranceGuidance), success: true,
    turnInstruction: entranceGuidanceText({ ...entranceGuidance, notes: "" }, 0).trim(),
    targetHeading: heading === undefined ? undefined : (heading + entranceGuidance.degrees + 360) % 360,
  });
}

/** The photo shows the store, so its side in the photo is the direction. */
export function answerFromPhoto(
  trial: LastMetersTrial, { placeName }: Place, { degrees, doorSeen, howFar }: PhotoSighting, closedNotice: string, heading?: number,
): Promise<LastMetersRunResult> {
  trial.source("user_photo");
  trial.note({ navigationMode: "exact", testScenario: "test_a_photo" });
  return answerDirection(trial, {
    // A store without a side fills the photo.
    degrees: degrees ?? 0,
    what: `The ${doorSeen ? "entrance" : "front"} of ${placeName}`,
    ...(howFar === "few_steps" && { howFar: "a few steps" }),
    notes: notes(
      !doorSeen && "I can't see its door in the photo.",
      howFar === "across_the_road" ? "There is a street in between." : howFar !== "few_steps" && CHECK_FOR_STREET,
      closedNotice, ACCESS_NOTE, "Source: your photo and Google Maps."),
  }, heading);
}

/** Most of the places where the user may stand give the same turn. `doorSeen`: Street View shows the door itself, not only the store or nothing of it. */
export function answerTurn(
  trial: LastMetersTrial, { placeName }: Place, turn: Turn & { degrees: number }, doorSeen: boolean, closedNotice: string, heading: number,
): Promise<LastMetersRunResult> {
  trial.note({ navigationMode: "exact", testScenario: "test_a_visible" });
  return answerDirection(trial, {
    degrees: turn.degrees,
    what: `The ${doorSeen ? "entrance" : "front"} of ${placeName}`,
    notes: notes(
      !doorSeen && "I can't see its door in Street View.",
      within(turn), (turn.acrossStreet ?? 1) >= STREET_SHARE && CHECK_FOR_STREET,
      closedNotice, ACCESS_NOTE, `Source: Google Maps${turn.acrossStreet === null ? " and Street View" : ", Street View and New York City's street plan"}.`),
  }, heading);
}

/** The places where the user may stand give different turns, or there is nothing to work one out from. */
export function answerUnclear(
  trial: LastMetersTrial, { placeName, placeAddress }: Place, why: Turn | keyof typeof NO_TURN, closedNotice: string,
): Promise<LastMetersRunResult> {
  const doorAndStreet = placeAddress.split(",").find(part => /^\s*\d/.test(part))?.trim();
  trial.note({ navigationMode: "exact", testScenario: "direction_unclear" });
  return trial.answer({ warning: "direction_unclear" }, {
    finalOutput: notes(
      `I can't tell which way ${placeName} is from here.`,
      typeof why === "string" ? NO_TURN[why] : within(why),
      doorAndStreet !== undefined && `Its address is ${doorAndStreet}.`,
      closedNotice, "Source: Google Maps."),
    success: false, error: "direction_unclear",
  });
}

/** The destination is not close enough for Last Meters. */
export function answerTooFar(
  trial: LastMetersTrial, { placeName, placeAddress }: Place, distanceMeters: number, closedNotice: string,
): Promise<LastMetersRunResult> {
  trial.note({ navigationMode: "approach", testScenario: "test_b_approach" });
  return trial.answer({ warning: "destination_too_far" }, {
    finalOutput: `${placeName}, ${placeAddress}, is approximately ${Math.round(distanceMeters)} meters away in a straight line. A walking route has not been verified. Use your primary walking navigation before trying Last Meters closer to the destination.` +
      closedNotice + buildLastMetersSourceNote(null),
    success: true,
  });
}
