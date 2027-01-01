import { describe, expect, it } from "vite-plus/test";

import { entranceView, noEntranceReason, streetViewEmbed, streetViewLink } from "./entrance";
import { trialFrom as trial } from "./fixtures";

const notSeen = { name: "store_entrance", success: false, panoId: "camera1" };
const seen = { name: "store_entrance", success: true, panoId: "camera2", parsedHeading: 350 };
const inPhoto = { name: "destination_in_photo", success: true };

describe("entranceView", () => {
  it("is the last view, where the AI saw the destination", () => {
    expect(entranceView(trial({ steps: [notSeen, seen, inPhoto] }))).toEqual({
      panoId: "camera2",
      heading: 350,
    });
  });

  it("is missing when the last view did not show the destination", () => {
    expect(entranceView(trial({ steps: [seen, notSeen] }))).toBeUndefined();
    expect(entranceView(trial())).toBeUndefined();
  });
});

describe("noEntranceReason", () => {
  const notInStreetView =
    "Not found: the AI did not see the destination in Street View. The steps in Module C link to where it looked.";

  it("is not needed when the photo gave the direction", () => {
    const turnInstruction = "When you took the photo, the entrance of CVS was straight ahead.";
    expect(noEntranceReason(trial({ steps: [notSeen, inPhoto], turnInstruction }))).toBe(
      "Not needed: the user's photo already shows the entrance.",
    );
  });

  it.each([
    [[{ ...inPhoto, success: false }, notSeen], notInStreetView],
    // The photo shows the store without its door, so the run needed Street View.
    [[notSeen, inPhoto], notInStreetView],
    [
      [{ name: "google_entrance", success: false }, inPhoto],
      "Not found: there was no Street View picture of the destination to look at.",
    ],
    [[], "The AI did not look for the entrance in Street View."],
  ])("explains %j", (steps, reason) => {
    expect(noEntranceReason(trial({ steps }))).toBe(reason);
  });

  it("says when the user asked a question instead", () => {
    expect(noEntranceReason(trial({ testScenario: "question_routed" }))).toContain(
      "the input was a question",
    );
  });
});

describe("Google's addresses for a view", () => {
  const view = { panoId: "a-b_c", heading: 0 };

  it("opens it in Google Maps", () => {
    expect(streetViewLink(view)).toBe(
      "https://www.google.com/maps/@?api=1&map_action=pano&pano=a-b_c&heading=0&fov=75",
    );
  });

  it("shows it inside the page", () => {
    expect(streetViewEmbed(view, "k&y")).toBe(
      "https://www.google.com/maps/embed/v1/streetview?key=k%26y&pano=a-b_c&heading=0&fov=75",
    );
  });

  it("leaves out a direction that was not saved", () => {
    expect(streetViewLink({ ...view, heading: undefined })).not.toContain("heading");
  });
});
