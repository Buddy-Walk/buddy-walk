import { textRequestBody, AppContext } from "../types";
import dotenv from "dotenv";
import type { LastMetersProgressEvent } from "../../src/utils/lastMetersProgress";
import { LAST_METERS_EXACT_RADIUS_METERS } from "../utils/lastMetersNavigation";
import { emptyCityPlan, loadCityPlan, toPoint, type CityPlan } from "../utils/cityPlan";
import type { LastMetersRequestInput, ReplayInput } from "../utils/lastMetersReplay";
import type { RetryPanoramaMode } from "../database/models/lastMetersTestLog";
import type { LastMetersPath } from "../config/lastMetersPaths";
import type { LatLng } from "./googleMaps";
import { OpenAIQuestionService } from "./openAIQuestionService";
import { LastMetersTrial } from "./lastMetersTrial";
import { classifyInput } from "./lastMetersInputClassification";
import { findMapPoint, verifyDestination } from "./lastMetersDestination";
import { findStoreEntrance } from "./lastMetersEntranceView";
import { answerFromPhoto, answerTooFar, answerTurn, answerUnclear } from "./lastMetersGuidance";
import { comparePhoto } from "./lastMetersPhotoComparison";
import { cutPhoto } from "./lastMetersPhotoParts";
import { searchPhoto } from "./lastMetersPhotoSearch";
import { doorNumberLandmarks, readSigns } from "./lastMetersSigns";
import { decideTurn, logTurn } from "./lastMetersTurn";
import { locateUser, logUserLocation } from "./lastMetersUserPosition";
dotenv.config();

/** For a phone that does not say how accurate its GPS is. */
const USUAL_GPS_ACCURACY_METERS = 20;

export class LastMetersService {
  /** Answers Last Meters inputs that turn out to be Questions. */
  constructor(
    private readonly questionService: Pick<OpenAIQuestionService, "textRequest"> = new OpenAIQuestionService(),
  ) {}

  /** Runs Last Meters for an app request and sends the answer. */
  async lastMetersRequest(
    ctx: AppContext,
    request: LastMetersRequestInput,
    image: string,
    requestPath: LastMetersPath,
    progress?: {
      onProgress: (event: LastMetersProgressEvent) => void;
      respond: (status: number, body: Record<string, unknown>) => void;
    },
  ) {
    const result = await this.runLastMeters(request, image, { requestPath, onProgress: progress?.onProgress });
    if (result.kind === "question") {
      return this.questionService.textRequest(ctx, result.textRequest, progress?.respond);
    }
    if (progress) progress.respond(result.status, result.body);
    else ctx.res.status(result.status).json(result.body);
  }

  /**
   * The Last Meters pipeline, in three steps: the user's photo, Street View,
   * the compass. See docs/adr/0006-last-meters-finds-the-direction-in-three-steps.md.
   * Records the Trial and returns the answer instead of sending it, so retries
   * from the Team console can replay a past Trial.
   */
  async runLastMeters(
    request: LastMetersRequestInput,
    image: string,
    options: LastMetersRunOptions = {},
  ): Promise<LastMetersRunResult> {
    const { deviceHeading: heading } = request;
    const trial = new LastMetersTrial({ request, image, options });
    const preCheck = <T>(work: () => Promise<T>) => trial.moduleTimer.time("preCheck", work);
    // Ends the entrance search when the run is over before it.
    const over = new AbortController();

    // Outside the failure handler: an error here is not saved as a Trial.
    const input = await preCheck(() => {
      logRequest(request, image);
      return classifyInput(trial, request, image);
    });
    if (input.kind === "exit") return input.respond();

    try {
      // The longest download, so it starts first.
      const planLoading = loadPlan(trial, request);
      const destination = await preCheck(() => verifyDestination(trial, request, input.value));
      if (destination.kind === "exit") return await destination.respond();
      const place = destination.value;
      const { mapPoint, closedNotice } = await preCheck(() => findMapPoint(trial, request, place));
      const isNear = mapPoint.distanceMeters <= LAST_METERS_EXACT_RADIUS_METERS;
      trial.stage("photo and entrance search");

      // Step 1, the photo: is the store in it, and which signs? The first half of step 2, the store's entrance,
      // does not need the photo, so both run at once.
      const searchEntrance = () => trial.moduleTimer.time("destinationMatch", async () =>
        findStoreEntrance(trial, await planLoading, place, mapPoint.location, over.signal));
      const entranceSearch = isNear ? searchEntrance() : undefined;
      entranceSearch?.catch(() => {}); // Nobody waits for it when the photo already shows the door.
      const { images, sighting, signs } = await trial.moduleTimer.time("currentViewMatch", async () => {
        const images = await cutPhoto(image);
        const [sighting, signs] = await Promise.all([searchPhoto(trial, images, place), readSigns(trial, images)]);
        return { images, sighting, signs };
      });
      if (sighting?.doorSeen) return await answerFromPhoto(trial, place, sighting, closedNotice, heading);
      if (!sighting && !isNear) return await answerTooFar(trial, place, mapPoint.distanceMeters, closedNotice);

      // Step 2, Street View: the entrance. When it does not show the store either, any direction would be a guess.
      const [plan, entrance] = await Promise.all([planLoading, entranceSearch ?? searchEntrance()]);
      if (!entrance) return await answerUnclear(trial, place, "no_entrance", closedNotice);
      trial.source("street_view_panorama");
      // A photo that does not name the store can still show the same front as Street View.
      const seen = sighting ?? await trial.moduleTimer.time("currentViewMatch", () =>
        comparePhoto(trial, images, place, entrance.camera, entrance.point));
      if (seen) return await answerFromPhoto(trial, place, seen, closedNotice, heading);

      // The photo shows something else, so the user's location comes from the GPS, the walls and the door numbers in the photo.
      if (heading === undefined) return await answerUnclear(trial, place, "no_compass", closedNotice);
      const phone = { point: toPoint(plan.middle, request), accuracyMeters: request.gpsAccuracyMeters ?? USUAL_GPS_ACCURACY_METERS, heading };
      trial.source("phone_gps");
      trial.source("phone_compass");
      const spots = await trial.moduleTimer.time("currentViewMatch", async () => {
        const landmarks = doorNumberLandmarks(plan, phone.point, signs);
        const spots = locateUser(plan, phone, landmarks);
        logUserLocation(trial, plan, phone, landmarks, spots);
        return spots;
      });

      // Step 3, the compass: the turn from where the phone points to the entrance.
      const turn = await trial.moduleTimer.time("turnDecision", async () => {
        const turn = decideTurn(plan, spots, entrance, heading);
        logTurn(trial, turn, entrance);
        return turn;
      });
      return turn.degrees === null
        ? await answerUnclear(trial, place, turn, closedNotice)
        : await answerTurn(trial, place, { ...turn, degrees: turn.degrees }, entrance.source === "street_view_door", closedNotice, heading);
    } catch (error) {
      return trial.fail(error);
    } finally {
      over.abort();
    }
  }
}

/** The city's street plan around the user. Without it a direction needs the store's door in the photo, or a picture of the store at the entrance that Google lists. */
async function loadPlan(trial: LastMetersTrial, position: LatLng): Promise<CityPlan> {
  const startedAt = Date.now();
  let plan = emptyCityPlan(position);
  let error: string | undefined;
  try {
    plan = await loadCityPlan(position);
    if (!plan.doors.length) error = "The city's street plan has no door numbers here.";
    else trial.source("nyc_street_plan");
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "The city's street plan could not be loaded.";
  }
  trial.step({
    name: "city_plan",
    prompt: "New York City's street plan around the user: streets, building outlines and door numbers.",
    response: `${plan.outlines.length} buildings and ${plan.doors.length} door numbers`,
    model: "nyc-open-data",
    success: error === undefined,
    error,
    durationMs: Date.now() - startedAt,
  });
  return plan;
}

function logRequest(request: LastMetersRequestInput, image: string): void {
  console.log("\n==================================================");
  console.log("📥 [BACKEND] HIT RECEIVED ON THE LAST METERS ROUTE!");
  console.log(`[BACKEND] Destination requested: "${request.destination}"`);
  console.log(`[BACKEND] Coordinates: lat=${request.lat}, lng=${request.lng}`);
  console.log(
    `[BACKEND] Image payload received (Base64 length): ${image?.length}`,
  );
  console.log("==================================================");
}

export interface LastMetersRunOptions {
  /** Optional request-scoped observer, used only by the streaming HTTP response. */
  onProgress?: (event: LastMetersProgressEvent) => void;
  /** Set for dashboard retries: link the log to the original, reuse its photo. */
  retry?: {
    retryOf: string;
    panoramaMode: RetryPanoramaMode;
    defaultsApplied: string[];
    /** The original's snapshot, upgraded to the current version. */
    replayInput: ReplayInput;
  };
  /** Set for app requests: the path the request arrived on. */
  requestPath?: LastMetersPath;
}

export type LastMetersRunResult =
  | {
      kind: "response";
      status: number;
      body: Record<string, unknown>;
      testLogId?: string;
    }
  | {
      /** The input was a question; the caller answers it with textRequest. */
      kind: "question";
      testLogId?: string;
      textRequest: textRequestBody;
    };
