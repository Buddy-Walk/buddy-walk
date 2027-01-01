import { describe, expect, it } from "vite-plus/test";

import { dataSourceFacts, formatRuntime, noPanoramaReason, storedImage } from "./display";
import { trialFrom as trial } from "./fixtures";

describe("formatRuntime", () => {
  it.each([
    [12, "12 ms"],
    [34.5, "35 ms"],
    [19.9, "20 ms"],
    [0, "0 ms"],
  ])("shows %s as whole milliseconds", (durationMs, expected) => {
    expect(formatRuntime(durationMs)).toBe(expected);
  });

  it.each([undefined, Number.NaN, Number.POSITIVE_INFINITY])(
    "shows %s as missing",
    (durationMs) => {
      expect(formatRuntime(durationMs)).toBe("-");
    },
  );
});

describe("a Trial that ran the three steps", () => {
  const answered = trial({
    pipelineVersion: "4.0.0-three-steps",
    testScenario: "test_a_photo",
    navigationMode: "exact",
    dataSources: ["google_places", "nyc_street_plan", "user_photo"],
  });

  it("names the photo and the city's street plan as sources", () => {
    expect(dataSourceFacts(answered).used).toBe(
      "Google Places, New York City street plan, User's photo",
    );
  });

  it("says where to find what Street View showed", () => {
    expect(noPanoramaReason(answered)).toBe(
      "Street View pictures are not saved. The steps in Modules B and C link to what the camera showed.",
    );
  });

  it("keeps the older note for a Trial that saved its panorama after the answer", () => {
    expect(
      noPanoramaReason({
        ...answered,
        pipelineVersion: "3.0.0-safety-gated",
        navigationMode: "aligned",
      }),
    ).toBe(
      "The review panorama is saved after the answer is sent. Reopen this Trial in a few seconds.",
    );
  });
});

describe("storedImage", () => {
  it("keeps a data URL", () => {
    const image = "data:image/jpeg;base64,pano";
    expect(storedImage(image)).toBe(image);
  });

  it.each(["[image stored]", "", undefined])("has no image for %j", (value) => {
    expect(storedImage(value)).toBeUndefined();
  });
});
