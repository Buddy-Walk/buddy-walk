import { createLastMetersModuleTimer } from "../utils/lastMetersTiming";
import type { textRequestBody } from "../types";
import { buildReplayInput, type LastMetersRequestInput, type ReplayInput } from "../utils/lastMetersReplay";
import type { LastMetersTestScenario } from "../utils/lastMetersNavigation";
import type { lastMetersTestStepInterface } from "../database/models/lastMetersTestLog";
import type { LatLng } from "./googleMaps";
import type { DestinationNotVerifiedError, VerifiedNearbyDestination } from "./verifiedDestination";
import { compressUserPhoto, lastMetersTestLogService } from "./lastMetersTestLog";
import type { LastMetersRunOptions, LastMetersRunResult } from "./lastMetersService";

export type TrialStep = lastMetersTestStepInterface;

/** Exits are deferred so the caller can finish timing before the Trial is saved. */
export type StepResult<T> =
  | { kind: "ok"; value: T }
  | { kind: "exit"; respond: () => Promise<LastMetersRunResult> };

/** Google's own point for the Verified destination: the nearest building entrance it lists, or else the map pin. */
export interface MapPoint {
  source: "places_pin" | "geocoding_entrance";
  location: LatLng;
  /** From the user's GPS position. */
  distanceMeters: number;
}

/** What a Last Meters run learned, one object per step's result. */
export interface TrialFacts {
  /** The place name searched, after a question lead-in is removed. */
  destinationQuery: string;
  /** "approach" when the destination is too far for Last Meters. */
  navigationMode?: "approach" | "exact";
  testScenario?: LastMetersTestScenario;
  verifiedDestination?: VerifiedNearbyDestination;
  /** What Google returned when no destination could be verified. */
  destinationNotVerified?: DestinationNotVerifiedError;
  mapPoint?: MapPoint;
}

/** How a run ended, saved alongside the facts. */
interface TrialOutcome {
  finalOutput?: string;
  success: boolean;
  error?: string;
  targetHeading?: number;
  turnInstruction?: string;
}

/** The saved row before the run's kind and outcome are added. */
type TrialRow = Omit<Parameters<typeof lastMetersTestLogService.record>[0], "success">;

/**
 * The Trial one Last Meters run records. Steps note what they learn as whole
 * objects, and the Trial turns them into the flat saved row when the run ends.
 */
export class LastMetersTrial {
  readonly startedAt = Date.now();
  readonly moduleTimer: ReturnType<typeof createLastMetersModuleTimer>;
  private readonly request: LastMetersRequestInput;
  private readonly image: string;
  private readonly options: LastMetersRunOptions;
  private readonly replayInput: ReplayInput;
  private readonly steps: TrialStep[] = [];
  private readonly dataSources = new Set<string>();
  private activeStage = "destination proximity check";
  private facts: TrialFacts;

  constructor(input: {
    request: LastMetersRequestInput;
    image: string;
    options: LastMetersRunOptions;
  }) {
    this.request = input.request;
    this.image = input.image;
    this.options = input.options;
    const { onProgress } = input.options;
    this.moduleTimer = createLastMetersModuleTimer(undefined, onProgress
      ? module => onProgress({ type: "module_started", module })
      : undefined);
    this.replayInput = input.options.retry?.replayInput ?? buildReplayInput(input.request, input.image, this.startedAt);
    this.facts = { destinationQuery: input.request.destination };
  }

  /** Names the stage for the 502 message. */
  stage(name: string): void {
    this.activeStage = name;
  }

  /** Logs one step. */
  step(step: TrialStep): void {
    this.steps.push(step);
  }

  /** Adds a data source. */
  source(name: string): void {
    this.dataSources.add(name);
  }

  /** Records whole objects, e.g. { verifiedDestination }. */
  note(facts: Partial<TrialFacts>): void {
    this.facts = { ...this.facts, ...facts };
  }

  /** Ends the run with an answer; mode and scenario come from the noted facts. */
  async answer(body: Record<string, unknown>, outcome: TrialOutcome): Promise<LastMetersRunResult> {
    const testLogId = await this.record(outcome);
    return {
      kind: "response", status: 200, testLogId,
      body: {
        output: outcome.finalOutput,
        testLogId,
        mode: this.facts.navigationMode,
        testScenario: this.facts.testScenario,
        // Earlier iOS builds check their sensors before a turn and then ask for a new photo. These two fields
        // make them read the output as it is.
        guidanceKind: "withheld",
        targetHeading: null,
        ...body,
      },
    };
  }

  /** Ends the run with a 502 naming the stage that failed. */
  async fail(caught: unknown): Promise<LastMetersRunResult> {
    const error = caught as { status?: unknown; response?: { status?: unknown }; code?: unknown; message?: string } | undefined;
    const upstreamStatus = error?.status ?? error?.response?.status;
    const failureReason =
      typeof upstreamStatus === "number"
        ? `upstream returned HTTP ${upstreamStatus}`
        : typeof error?.code === "string"
          ? error.code
          : "unexpected backend error";
    const clientError = `Last Meters failed during ${this.activeStage}: ${failureReason}.`;
    console.error("❌ Last Meters request failed:", {
      stage: this.activeStage,
      status: upstreamStatus,
      code: error?.code,
      message: error?.message,
    });
    const testLogId = await this.record({
      success: false,
      error: error?.message ?? "Last meters calculation failed.",
    });
    return { kind: "response", status: 502, body: { error: clientError }, testLogId };
  }

  /** Ends the run by handing a question to the Question service. */
  async question(textRequest: textRequestBody): Promise<LastMetersRunResult> {
    const testLogId = await this.record({
      finalOutput: "Answered by the question answering flow.",
      success: true,
    });
    return { kind: "question", testLogId, textRequest };
  }

  private async record(outcome: TrialOutcome): Promise<string | undefined> {
    // Freeze before photo compression/storage; late parallel work must not change the saved times.
    const moduleTimingsMs = this.moduleTimer.finish();
    const { retry, requestPath } = this.options;
    return lastMetersTestLogService.record({
      ...this.row(),
      moduleTimingsMs,
      // A retry links to the original and reuses its stored photo.
      ...(retry
        ? {
            runKind: "replay" as const,
            retryOf: retry.retryOf,
            retryPanoramaMode: retry.panoramaMode,
            retryDefaultsApplied: retry.defaultsApplied,
          }
        : {
            runKind: "field" as const,
            requestPath,
            userPhoto: await compressUserPhoto(this.image),
          }),
      ...outcome,
    });
  }

  /** The flat saved row, built from the noted facts. */
  private row(): TrialRow {
    const { request, facts } = this;
    const place = facts.verifiedDestination;
    const { source, location, distanceMeters } = facts.mapPoint ?? {};
    return {
      replayInput: this.replayInput,
      destination: request.destination,
      destinationQuery: facts.destinationQuery,
      lat: request.lat,
      lng: request.lng,
      panoramaHeadings: [],
      placeCandidates: place?.placeCandidates ?? facts.destinationNotVerified?.placeCandidates,
      placesSearches: place?.placesSearches ?? facts.destinationNotVerified?.placesSearches,
      entranceSource: source,
      ...(source === "geocoding_entrance" && { entranceLat: location?.lat, entranceLng: location?.lng }),
      destinationOpenNow: place?.openNow,
      destinationBusinessStatus: place?.businessStatus,
      dataSources: [...this.dataSources],
      destinationPlaceName: place?.placeName,
      destinationPlaceAddress: place?.placeAddress,
      destinationTypes: place?.types ?? [],
      destinationDistanceMeters: distanceMeters ?? place?.distanceMeters,
      gpsAccuracyMeters: request.gpsAccuracyMeters,
      compassAccuracyLevel: request.compassAccuracyLevel,
      deviceHeading: request.deviceHeading,
      currentHeading: request.deviceHeading,
      navigationMode: facts.navigationMode,
      testScenario: facts.testScenario,
      steps: [...this.steps],
      latencyMs: Date.now() - this.startedAt,
    };
  }
}
