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
  it.each([
    [[notSeen, inPhoto], "Not needed: the user's photo already shows the destination."],
    [
      [{ ...inPhoto, success: false }, notSeen],
      "Not found: the AI did not see the destination in Street View. The steps in Module C link to where it looked.",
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
