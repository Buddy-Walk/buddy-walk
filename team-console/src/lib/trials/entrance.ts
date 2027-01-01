// The entrance that Last Meters found in Street View. A Trial keeps no picture of
// it, only the camera and which way it looked, so Google shows the view again, live.
import { ANSWERED_AS_QUESTION } from "./display";
import type { Trial } from "./schema";

export interface EntranceView {
  panoId: string;
  /** Which way the camera looks at the door or sign that the AI found. */
  heading: number | undefined;
}

const lastStep = ({ steps }: Pick<Trial, "steps">, name: string) =>
  steps.filter((step) => step.name === name).at(-1);

/** The view in which the AI saw the destination. The search ends there, so it is the last one. */
export function entranceView(trial: Pick<Trial, "steps">): EntranceView | undefined {
  const search = lastStep(trial, "store_entrance");
  return search?.success && search.panoId
    ? { panoId: search.panoId, heading: search.parsedHeading }
    : undefined;
}

/** Why a Trial without an entranceView has none. */
export function noEntranceReason(
  trial: Pick<Trial, "steps" | "testScenario" | "turnInstruction">,
): string {
  if (trial.testScenario === "question_routed") return ANSWERED_AS_QUESTION;
  if (lastStep(trial, "destination_in_photo")?.success && trial.turnInstruction) {
    return "Not needed: the user's photo already shows the entrance.";
  }
  if (lastStep(trial, "store_entrance")) {
    return "Not found: the AI did not see the destination in Street View. The steps in Module C link to where it looked.";
  }
  return lastStep(trial, "google_entrance")
    ? "Not found: there was no Street View picture of the destination to look at."
    : "The AI did not look for the entrance in Street View.";
}

const viewParams = ({ panoId, heading }: EntranceView) => ({
  pano: panoId,
  ...(heading !== undefined && { heading: String(heading) }),
  // In degrees: wide enough for the whole front of a store.
  fov: "75",
});

/** Opens the view in Google Maps. */
export const streetViewLink = (view: EntranceView) =>
  `https://www.google.com/maps/@?${new URLSearchParams({ api: "1", map_action: "pano", ...viewParams(view) }).toString()}`;

/** Shows the view inside a page, through Google's Maps Embed API. */
export const streetViewEmbed = (view: EntranceView, key: string) =>
  `https://www.google.com/maps/embed/v1/streetview?${new URLSearchParams({ key, ...viewParams(view) }).toString()}`;
