import { formatMeters, MISSING, ranThreeSteps } from "./display";
import type { Trial, TrialStep } from "./schema";

export type ModuleStatus = "pass" | "fail" | "na";

export interface TrialModule {
  status: ModuleStatus;
  /** Missing when the module was skipped or the Trial predates timings. */
  durationMs: number | undefined;
  title: string;
  metrics: [label: string, value: string][];
  /** The AI steps behind the module, with their prompts and responses. */
  raw: TrialStep[];
}

export interface TrialModules {
  step0: TrialModule;
  moduleB: TrialModule;
  moduleC: TrialModule;
  moduleD: TrialModule;
  moduleE: TrialModule;
}

/** The last run of a step, since retried steps log once per attempt. */
function findStep(steps: TrialStep[], name: string): TrialStep | undefined {
  return [...steps].reverse().find((step) => step.name === name);
}

const degrees = (value: number | undefined, missing = MISSING) =>
  value != null ? `${value}°` : missing;

const statusOf = (step: TrialStep | undefined): ModuleStatus =>
  step ? (step.success ? "pass" : "fail") : "na";

/** The modules from pipeline 4.0.0 on: the user's photo, Street View, the compass. */
function threeStepModules(trial: Trial): TrialModules {
  const { steps } = trial;
  const timings = trial.moduleTimingsMs ?? {};
  const [input, candidates, proximity, entrances, cityPlan] = [
    "input_classification",
    "destination_candidates",
    "proximity_gate",
    "building_entrances",
    "city_plan",
  ].map((name) => findStep(steps, name));
  const photoSearch = findStep(steps, "destination_in_photo");
  const comparison = findStep(steps, "entrance_in_photo");
  const userLocation = findStep(steps, "user_location");
  const entranceSearches = steps.filter((step) => step.name === "store_entrance");
  const entrance = entranceSearches.at(-1);
  const googleEntrance = findStep(steps, "google_entrance");
  // The entrance search ends early then, so what it had not found yet is no failure.
  const photoAnswered = photoSearch?.success && trial.turnInstruction;
  const turn = findStep(steps, "turn");
  const answer = (step: TrialStep | undefined) => step?.response || step?.error || MISSING;
  const found = (step: TrialStep | undefined) =>
    step?.success ? "Found" : (step?.error ?? MISSING);

  return {
    step0: {
      status: proximity ? "pass" : "na",
      durationMs: timings.preCheck,
      title: "Step 0 · Destination & Map",
      metrics: [
        ["Input", answer(input)],
        ["Destination verification", answer(candidates)],
        ["Approach Gate", answer(proximity)],
        ["Building entrances", entrances ? answer(entrances) : "Not used (single map pin)"],
        ["City street plan", answer(cityPlan)],
      ],
      raw: [input, candidates, proximity, entrances, cityPlan].filter((s) => s != null),
    },
    moduleB: {
      status: statusOf(userLocation ?? comparison ?? photoSearch),
      durationMs: timings.currentViewMatch,
      title: "Module B · User's Photo & Location",
      metrics: [
        ["Destination in the user's photo", found(photoSearch)],
        ["Same entrance in Street View", found(comparison)],
        ["User's location", answer(userLocation)],
        ["Phone compass", degrees(trial.currentHeading)],
      ],
      raw: [photoSearch, findStep(steps, "photo_signs"), comparison, userLocation].filter(
        (s) => s != null,
      ),
    },
    moduleC: {
      // Where Street View has no camera to look with, only Google was asked.
      status: entrance?.success
        ? "pass"
        : (entrance ?? googleEntrance) && !photoAnswered
          ? "fail"
          : "na",
      durationMs: timings.destinationMatch,
      title: "Module C · Store Entrance in Street View",
      metrics: [
        ["Entrance", found(entrance)],
        ["Entrance listed by Google", googleEntrance ? answer(googleEntrance) : "Not asked for"],
      ],
      raw: steps.filter((step) => step === googleEntrance || entranceSearches.includes(step)),
    },
    moduleD: {
      status: statusOf(turn),
      durationMs: timings.turnDecision,
      title: "Module D · Turn",
      metrics: [
        ["GPS Accuracy", formatMeters(trial.gpsAccuracyMeters)],
        ["Direction to the entrance minus the compass", answer(turn)],
      ],
      raw: turn ? [turn] : [],
    },
    moduleE: {
      status: trial.turnInstruction ? "pass" : "na",
      durationMs: timings.guidance,
      title: "Module E · Guidance",
      metrics: [["Turn from where the photo was taken", trial.turnInstruction || MISSING]],
      raw: [],
    },
  };
}

/** The pipeline's modules as the Trial recorded them, with what each step found. */
export function buildModules(trial: Trial): TrialModules {
  if (ranThreeSteps(trial)) return threeStepModules(trial);
  const { steps } = trial;
  const timings = trial.moduleTimingsMs ?? {};

  const input = findStep(steps, "input_classification");
  const candidates = findStep(steps, "destination_candidates");
  const proximity = findStep(steps, "proximity_gate");
  const entrances = findStep(steps, "building_entrances");
  const headingAlignment = findStep(steps, "heading_alignment");

  const currentViewMatch = findStep(steps, "panorama_current_view_match");
  const compassStep = findStep(steps, "compass_current_heading");
  const headingComparison = findStep(steps, "heading_source_comparison");

  const targetMatch = findStep(steps, "target_store_match");
  const referenceMatch = findStep(steps, "destination_reference_match");
  const signMatch = findStep(steps, "sign_text_match");

  const confidence = findStep(steps, "confidence_fusion");
  const guidance = findStep(steps, "accessible_guidance");

  const moduleBStatus: ModuleStatus =
    trial.testScenario === "destination_unverified" || trial.testScenario === "question_routed"
      ? "na"
      : trial.panoramaMatchedHeading != null && trial.headingComparisonAgrees === true
        ? "pass"
        : "fail";

  const moduleCStatus: ModuleStatus = targetMatch
    ? [targetMatch, referenceMatch, signMatch].some((step) => step?.success)
      ? "pass"
      : "fail"
    : "na";

  const moduleEStatus: ModuleStatus = guidance
    ? statusOf(guidance)
    : trial.turnInstruction
      ? "pass"
      : "na";

  return {
    step0: {
      status: proximity ? "pass" : "na",
      durationMs: timings.preCheck ?? timings.step0,
      title: "Step 0 · Geometric Reasoning & Pre-check",
      metrics: [
        ["Input", input ? (input.response ?? "") : MISSING],
        ["Destination verification", candidates ? (candidates.response ?? "") : MISSING],
        ["Approach Gate", proximity ? (proximity.response ?? "") : MISSING],
        [
          "Building entrances",
          entrances ? (entrances.response ?? "") : "Not used (single map pin)",
        ],
        ["Heading Alignment", headingAlignment ? (headingAlignment.response ?? "") : MISSING],
      ],
      raw: [input, candidates, proximity, entrances, headingAlignment].filter((s) => s != null),
    },
    moduleB: {
      status: moduleBStatus,
      durationMs: timings.currentViewMatch ?? timings.moduleB,
      title: "Module B · User Image Localization",
      metrics: [
        ["Panorama matched heading", degrees(trial.panoramaMatchedHeading)],
        ["Phone compass", degrees(trial.compassHeading)],
        ["Comparison difference", headingComparison ? (headingComparison.response ?? "") : MISSING],
        ["Authoritative heading", degrees(trial.currentHeading)],
      ],
      raw: [currentViewMatch, compassStep, headingComparison].filter((s) => s != null),
    },
    moduleC: {
      status: moduleCStatus,
      durationMs: timings.destinationMatch ?? timings.moduleC,
      title: "Module C · Destination Localization",
      metrics: [
        ["Panorama search", targetMatch?.response || MISSING],
        ["Fallback reference search", referenceMatch?.response || MISSING],
        [
          "Sign text close-up",
          signMatch
            ? `${signMatch.success ? "Matched: " : "No match: "}${signMatch.response || signMatch.error || MISSING}`
            : MISSING,
        ],
        ["Camera-origin visual bearing", degrees(trial.panoramaTargetHeading, "Not confirmed")],
        [
          "Phone-origin guidance bearing",
          degrees(trial.targetHeading, "Withheld / not calculated"),
        ],
      ],
      raw: [targetMatch, referenceMatch, signMatch].filter((s) => s != null),
    },
    moduleD: {
      status: statusOf(confidence),
      durationMs: timings.turnDecision ?? timings.moduleD,
      title: "Module D · Confidence Fusion",
      metrics: [
        ["GPS Accuracy", formatMeters(trial.gpsAccuracyMeters)],
        [
          "Heuristic score (not probability)",
          trial.confidenceScore != null ? `${Math.round(trial.confidenceScore * 100)}%` : MISSING,
        ],
        ["Confidence Level", trial.confidenceLevel ? trial.confidenceLevel.toUpperCase() : MISSING],
        ["Reasons", trial.confidenceReasons.join(" ") || "None"],
      ],
      raw: [confidence].filter((s) => s != null),
    },
    moduleE: {
      status: moduleEStatus,
      durationMs: timings.guidance ?? timings.moduleE,
      title: "Module E · Guidance Generation",
      metrics: [
        ["Calculated Turn", trial.turnInstruction || MISSING],
        ["Visual Landmarks", guidance ? guidance.response || MISSING : MISSING],
      ],
      raw: [guidance].filter((s) => s != null),
    },
  };
}
