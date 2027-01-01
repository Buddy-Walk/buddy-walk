import { describe, expect, it } from "vite-plus/test";

import { trialFrom as trial } from "./fixtures";
import { buildModules } from "./modules";
import type { TrialStep } from "./schema";

const step = (name: string, fields: Partial<TrialStep> = {}): TrialStep => ({
  name,
  prompt: `prompt for ${name}`,
  model: "gpt-5",
  success: true,
  response: `${name} response`,
  ...fields,
});

/** Which steps a module shows, and what each answered. */
const rawOf = (steps: TrialStep[]) => steps.map((s) => `${s.name}:${s.response ?? s.error}`);

// Expected values come from the old dashboard's buildModules on the same Trials.
describe("buildModules", () => {
  describe("a Trial that ran every step", () => {
    const modules = buildModules(
      trial({
        testScenario: "test_a_visible",
        panoramaMatchedHeading: 120,
        headingComparisonAgrees: true,
        compassHeading: 118.5,
        currentHeading: 120,
        panoramaTargetHeading: 200,
        targetHeading: 80,
        gpsAccuracyMeters: 7.6,
        confidenceScore: 0.834,
        confidenceLevel: "high",
        confidenceReasons: ["GPS is precise.", "Sign matched."],
        turnInstruction: "Turn right",
        moduleTimingsMs: {
          preCheck: 12,
          currentViewMatch: 0,
          destinationMatch: 34.5,
          turnDecision: 1,
          guidance: 25,
          moduleB: 999,
        },
        steps: [
          step("input_classification"),
          step("destination_candidates"),
          step("proximity_gate", { response: "first gate" }),
          step("proximity_gate", { response: "within 40 m" }),
          step("building_entrances"),
          step("heading_alignment"),
          step("panorama_current_view_match"),
          step("compass_current_heading"),
          step("heading_source_comparison", { response: "2 degrees apart" }),
          step("target_store_match", { success: false, response: "" }),
          step("destination_reference_match", { success: false, response: "not found" }),
          step("sign_text_match", { response: "CVS pharmacy" }),
          step("confidence_fusion"),
          step("accessible_guidance", { success: false }),
        ],
      }),
    );

    it("shows the pre-check from the last run of each step", () => {
      expect(modules.step0).toMatchObject({
        status: "pass",
        durationMs: 12,
        title: "Step 0 · Geometric Reasoning & Pre-check",
        metrics: [
          ["Input", "input_classification response"],
          ["Destination verification", "destination_candidates response"],
          ["Approach Gate", "within 40 m"],
          ["Building entrances", "building_entrances response"],
          ["Heading Alignment", "heading_alignment response"],
        ],
      });
      expect(rawOf(modules.step0.raw)).toEqual([
        "input_classification:input_classification response",
        "destination_candidates:destination_candidates response",
        "proximity_gate:within 40 m",
        "building_entrances:building_entrances response",
        "heading_alignment:heading_alignment response",
      ]);
    });

    it("passes Module B when the panorama heading and compass agree, with new timing keys winning even at zero", () => {
      expect(modules.moduleB).toMatchObject({
        status: "pass",
        durationMs: 0,
        title: "Module B · User Image Localization",
        metrics: [
          ["Panorama matched heading", "120°"],
          ["Phone compass", "118.5°"],
          ["Comparison difference", "2 degrees apart"],
          ["Authoritative heading", "120°"],
        ],
      });
      expect(rawOf(modules.moduleB.raw)).toEqual([
        "panorama_current_view_match:panorama_current_view_match response",
        "compass_current_heading:compass_current_heading response",
        "heading_source_comparison:2 degrees apart",
      ]);
    });

    it("passes Module C when any destination search matched", () => {
      expect(modules.moduleC).toMatchObject({
        status: "pass",
        durationMs: 34.5,
        title: "Module C · Destination Localization",
        metrics: [
          ["Panorama search", "-"],
          ["Fallback reference search", "not found"],
          ["Sign text close-up", "Matched: CVS pharmacy"],
          ["Camera-origin visual bearing", "200°"],
          ["Phone-origin guidance bearing", "80°"],
        ],
      });
      expect(rawOf(modules.moduleC.raw)).toEqual([
        "target_store_match:",
        "destination_reference_match:not found",
        "sign_text_match:CVS pharmacy",
      ]);
    });

    it("rounds GPS accuracy and the confidence score in Module D", () => {
      expect(modules.moduleD).toMatchObject({
        status: "pass",
        durationMs: 1,
        title: "Module D · Confidence Fusion",
        metrics: [
          ["GPS Accuracy", "8 m"],
          ["Heuristic score (not probability)", "83%"],
          ["Confidence Level", "HIGH"],
          ["Reasons", "GPS is precise. Sign matched."],
        ],
      });
    });

    it("fails Module E when the guidance step failed, even with a turn", () => {
      expect(modules.moduleE).toMatchObject({
        status: "fail",
        durationMs: 25,
        title: "Module E · Guidance Generation",
        metrics: [
          ["Calculated Turn", "Turn right"],
          ["Visual Landmarks", "accessible_guidance response"],
        ],
      });
    });
  });

  it("marks what a Trial with no steps never ran", () => {
    const modules = buildModules(trial({}));

    expect(Object.fromEntries(Object.entries(modules).map(([key, m]) => [key, m.status]))).toEqual({
      step0: "na",
      moduleB: "fail",
      moduleC: "na",
      moduleD: "na",
      moduleE: "na",
    });
    expect(modules.step0.metrics).toEqual([
      ["Input", "-"],
      ["Destination verification", "-"],
      ["Approach Gate", "-"],
      ["Building entrances", "Not used (single map pin)"],
      ["Heading Alignment", "-"],
    ]);
    expect(modules.moduleC.metrics.slice(3)).toEqual([
      ["Camera-origin visual bearing", "Not confirmed"],
      ["Phone-origin guidance bearing", "Withheld / not calculated"],
    ]);
    expect(modules.moduleD.metrics.at(-1)).toEqual(["Reasons", "None"]);
    expect(modules.moduleB.durationMs).toBeUndefined();
  });

  it("skips Module B for an unverified destination, passes Module E on the turn alone, and reads old timing keys", () => {
    const modules = buildModules(
      trial({
        testScenario: "destination_unverified",
        turnInstruction: "Walk ahead",
        moduleTimingsMs: {
          step0: 12,
          moduleB: 19.9,
          moduleC: 40,
          moduleD: 2,
          moduleE: 3,
        },
        steps: [step("destination_candidates", { success: false, response: "no match" })],
      }),
    );

    expect(modules.moduleB.status).toBe("na");
    expect(modules.moduleE.status).toBe("pass");
    expect(modules.step0.metrics[1]).toEqual(["Destination verification", "no match"]);
    expect(Object.values(modules).map((m) => m.durationMs)).toEqual([12, 19.9, 40, 2, 3]);
  });

  describe("a Trial that ran the three steps", () => {
    const threeSteps = (fields: Parameters<typeof trial>[0]) =>
      buildModules(trial({ pipelineVersion: "4.0.0-three-steps", currentHeading: 200, ...fields }));
    const statusesOf = (modules: ReturnType<typeof buildModules>) =>
      Object.fromEntries(Object.entries(modules).map(([key, m]) => [key, m.status]));

    it("shows the user's location, the entrance and the turn", () => {
      const modules = threeSteps({
        testScenario: "test_a_visible",
        gpsAccuracyMeters: 7.6,
        turnInstruction: "When you took the photo, the entrance of CVS was behind you.",
        moduleTimingsMs: { currentViewMatch: 4000, destinationMatch: 5000 },
        steps: [
          step("destination_candidates"),
          step("proximity_gate", { response: "NEAR: 30 meters" }),
          step("city_plan", { response: "80 buildings and 95 door numbers" }),
          step("photo_signs", { response: "{}" }),
          step("destination_in_photo", { success: false, response: "{}", error: "Not in it." }),
          step("store_entrance", { success: false, response: "{}", error: "Not here." }),
          step("store_entrance", { response: "{}" }),
          step("entrance_in_photo", { success: false, response: "{}", error: "Another door." }),
          step("user_location", { response: "12 meters from the GPS position." }),
          step("turn", { response: "TURN: 170 degrees" }),
        ],
      });

      expect(statusesOf(modules)).toEqual({
        step0: "pass",
        moduleB: "pass",
        moduleC: "pass",
        moduleD: "pass",
        moduleE: "pass",
      });
      expect(modules.step0.metrics.slice(2)).toEqual([
        ["Approach Gate", "NEAR: 30 meters"],
        ["Building entrances", "Not used (single map pin)"],
        ["City street plan", "80 buildings and 95 door numbers"],
      ]);
      expect(modules.moduleB).toMatchObject({
        durationMs: 4000,
        metrics: [
          ["Destination in the user's photo", "Not in it."],
          ["Same entrance in Street View", "Another door."],
          ["User's location", "12 meters from the GPS position."],
          ["Phone compass", "200°"],
        ],
      });
      expect(modules.moduleB.raw.map((s) => s.name)).toEqual([
        "destination_in_photo",
        "photo_signs",
        "entrance_in_photo",
        "user_location",
      ]);
      expect(modules.moduleC.metrics).toEqual([
        ["Entrance", "Found"],
        ["Entrance listed by Google", "Not asked for"],
      ]);
      expect(modules.moduleC.raw).toHaveLength(2);
      expect(modules.moduleD.metrics).toEqual([
        ["GPS Accuracy", "8 m"],
        ["Direction to the entrance minus the compass", "TURN: 170 degrees"],
      ]);
    });

    it("does not count the ended entrance search against a Trial the photo answered", () => {
      const modules = threeSteps({
        testScenario: "test_a_photo",
        turnInstruction: "When you took the photo, the entrance of CVS was straight ahead.",
        steps: [
          step("proximity_gate"),
          step("store_entrance", { success: false, error: "Not here." }),
          step("destination_in_photo"),
        ],
      });

      expect(statusesOf(modules)).toEqual({
        step0: "pass",
        moduleB: "pass",
        moduleC: "na",
        moduleD: "na",
        moduleE: "pass",
      });
      expect(modules.moduleB.metrics[0]).toEqual(["Destination in the user's photo", "Found"]);
    });

    it("counts the entrance search when the photo shows the store without its door", () => {
      const notFound = [
        step("store_entrance", { success: false, error: "Not here." }),
        // No camera to look with.
        step("google_entrance", { success: false, error: "None listed." }),
        step("google_entrance"),
      ];
      for (const search of notFound) {
        const noDirection = threeSteps({
          testScenario: "direction_unclear",
          steps: [step("proximity_gate"), step("destination_in_photo"), search],
        });
        expect(statusesOf(noDirection)).toEqual({
          step0: "pass",
          moduleB: "pass",
          moduleC: "fail",
          moduleD: "na",
          moduleE: "na",
        });
      }

      const inStreetView = threeSteps({
        testScenario: "test_a_photo",
        turnInstruction: "When you took the photo, the front of CVS was straight ahead.",
        steps: [step("destination_in_photo"), step("store_entrance")],
      });
      expect(inStreetView.moduleC.status).toBe("pass");
    });

    it("counts the entrance search for a Trial that recognized the door in Street View", () => {
      const modules = threeSteps({
        testScenario: "test_a_photo",
        turnInstruction: "When you took the photo, the entrance of CVS was straight ahead.",
        steps: [
          step("proximity_gate"),
          step("destination_in_photo", { success: false, error: "Not in it." }),
          step("store_entrance"),
          step("entrance_in_photo"),
        ],
      });

      expect(statusesOf(modules)).toEqual({
        step0: "pass",
        moduleB: "pass",
        moduleC: "pass",
        moduleD: "na",
        moduleE: "pass",
      });
      expect(modules.moduleB.metrics[1]).toEqual(["Same entrance in Street View", "Found"]);
    });

    it("shows the entrance that Google lists when the address did not show the store", () => {
      const listed = { response: "1 listed, the nearest 20 meters from the address" };
      const moduleC = (...steps: ReturnType<typeof step>[]) =>
        threeSteps({
          steps: [
            step("destination_in_photo", { success: false }),
            step("store_entrance", { success: false, error: "Not here." }),
            ...steps,
          ],
        }).moduleC;

      const seen = moduleC(step("google_entrance", listed), step("store_entrance"));
      expect(seen.status).toBe("pass");
      expect(seen.metrics).toEqual([
        ["Entrance", "Found"],
        ["Entrance listed by Google", "1 listed, the nearest 20 meters from the address"],
      ]);
      expect(seen.raw.map((s) => s.name)).toEqual([
        "store_entrance",
        "google_entrance",
        "store_entrance",
      ]);

      const none = moduleC(
        step("google_entrance", { success: false, response: "", error: "None listed." }),
      );
      expect(none.status).toBe("fail");
      expect(none.metrics).toEqual([
        ["Entrance", "Not here."],
        ["Entrance listed by Google", "None listed."],
      ]);
    });

    it("shows which steps gave no direction", () => {
      const modules = threeSteps({
        testScenario: "direction_unclear",
        steps: [
          step("proximity_gate"),
          step("destination_in_photo", { success: false, error: "Not in it." }),
          step("store_entrance", { success: false, error: "Not here." }),
          step("user_location"),
          step("turn", { success: false, response: "NO_TURN" }),
        ],
      });

      expect(statusesOf(modules)).toEqual({
        step0: "pass",
        moduleB: "pass",
        moduleC: "fail",
        moduleD: "fail",
        moduleE: "na",
      });
    });
  });

  it("fails Modules B, C and D when the headings disagree and no search or fusion succeeded", () => {
    const modules = buildModules(
      trial({
        panoramaMatchedHeading: 90,
        headingComparisonAgrees: false,
        steps: [
          step("target_store_match", { success: false, response: "no storefront" }),
          step("sign_text_match", { success: false, response: undefined, error: "timeout" }),
          step("confidence_fusion", { success: false }),
        ],
      }),
    );

    expect(modules.moduleB.status).toBe("fail");
    expect(modules.moduleC.status).toBe("fail");
    expect(modules.moduleC.metrics.slice(0, 3)).toEqual([
      ["Panorama search", "no storefront"],
      ["Fallback reference search", "-"],
      ["Sign text close-up", "No match: timeout"],
    ]);
    expect(rawOf(modules.moduleC.raw)).toEqual([
      "target_store_match:no storefront",
      "sign_text_match:timeout",
    ]);
    expect(modules.moduleD.status).toBe("fail");
    expect(modules.moduleE.status).toBe("na");
  });
});
