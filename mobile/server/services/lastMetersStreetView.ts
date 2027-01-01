import axios from "axios";
import type OpenAI from "openai";
import { look, step, toLatLng, toPoint, type CityPlan, type Point } from "../utils/cityPlan";
import { outdoorPanoramaRejection, streetViewImageryAgeYears, type OutdoorPanoramaMetadata } from "../utils/outdoorPanorama";
import { getGoogleMapsApiKey } from "./googleMaps";

// Google's Street View cameras on the city plan. One look is three pictures
// side by side. A picture and the third of it something is in give a line from
// the camera, and the wall it meets is where that thing is. The pictures are
// never saved: a Trial keeps the camera's ID and a link to what it showed.

/** A Street View camera on the plan. */
export interface StreetCamera { panoId: string; point: Point; ageYears: number }
/** Where a camera looks. */
export interface StreetView { camera: StreetCamera; heading: number }

const PICTURE_DEGREES = 40;
/**
 * What the two pictures of an entrance show at least: the whole front, then
 * closer. The model only says in which third of a picture an entrance is, so
 * from far away the pictures must not be narrower than that third.
 */
const ENTRANCE_PICTURES = [{ meters: 10, degrees: PICTURE_DEGREES }, { meters: 5, degrees: PICTURE_DEGREES / 2 }];
export const PICTURES = ["A", "B", "C"] as const;
export const THIRDS = ["left", "middle", "right"] as const;
/** A camera farther from the point than this can stand on another street. */
const CAMERA_RADIUS_METERS = 12;
const USUAL_AGE_YEARS = 5;
/** Lines across a third of a picture, because the model does not say where in it something is. The middle comes first. */
const ACROSS_A_THIRD = [0, -2, 2, -4, 4, -6, 6];

/** Google's own outdoor camera nearest to each point, every camera once. */
export async function findCameras(plan: CityPlan, points: readonly Point[]): Promise<StreetCamera[]> {
  const found = await Promise.all(points.map(async point => {
    const { lat, lng } = toLatLng(plan.middle, point);
    try {
      const { data } = await axios.get<OutdoorPanoramaMetadata & { date?: string }>("https://maps.googleapis.com/maps/api/streetview/metadata", {
        params: { location: `${lat.toFixed(5)},${lng.toFixed(5)}`, radius: CAMERA_RADIUS_METERS, source: "outdoor", key: getGoogleMapsApiKey() },
        timeout: 10_000,
      });
      return outdoorPanoramaRejection(data) ? [] : [{
        panoId: data.pano_id!, point: toPoint(plan.middle, data.location!), ageYears: streetViewImageryAgeYears(data.date) ?? USUAL_AGE_YEARS,
      }];
    } catch {
      return [];
    }
  }));
  return [...new Map(found.flat().map(camera => [camera.panoId, camera])).values()];
}

/** One picture, that many degrees wide, as a data URL. */
async function takePicture({ camera, heading }: StreetView, degrees: number): Promise<string> {
  const { data } = await axios.get<ArrayBuffer>("https://maps.googleapis.com/maps/api/streetview", {
    params: {
      pano: camera.panoId, heading: Math.round(heading + 720) % 360, fov: degrees, pitch: 0, size: "640x640",
      return_error_code: true, key: getGoogleMapsApiKey(),
    },
    responseType: "arraybuffer", timeout: 10_000,
  });
  return `data:image/jpeg;base64,${Buffer.from(data).toString("base64")}`;
}

/** Three pictures from left to right that join edge to edge. */
export function takePictures({ camera, heading }: StreetView): Promise<string[]> {
  return Promise.all([-PICTURE_DEGREES, 0, PICTURE_DEGREES].map(turn => takePicture({ camera, heading: heading + turn }, PICTURE_DEGREES)));
}

/** Two pictures of the entrance the camera looks at, which is this far away. */
export function takeEntrancePictures(view: StreetView, metersAway: number): Promise<string[]> {
  return Promise.all(ENTRANCE_PICTURES.map(({ meters, degrees }) =>
    takePicture(view, Math.max(degrees, Math.round((2 * Math.atan(meters / 2 / metersAway) * 180) / Math.PI)))));
}

/** What takePictures returns, as the model gets it. */
export function streetContent(pictures: readonly string[]): OpenAI.Chat.ChatCompletionContentPart[] {
  return pictures.flatMap((url, i): OpenAI.Chat.ChatCompletionContentPart[] => [
    { type: "text", text: `--- PICTURE ${PICTURES[i]} ---` },
    { type: "image_url", image_url: { url, detail: "high" } },
  ]);
}

/** The camera and a link that opens it in Google Maps, for the Team console. */
export function viewOf({ camera, heading }: StreetView): { panoId: string; link: string } {
  return {
    panoId: camera.panoId,
    link: `https://www.google.com/maps/@?api=1&map_action=pano&pano=${encodeURIComponent(camera.panoId)}&heading=${Math.round(heading + 360) % 360}`,
  };
}

/** Degrees right of where the camera looks for a third of a picture, or undefined for an answer like "none". */
export function degreesInView(picture: unknown, third: unknown): number | undefined {
  const [i, k] = [PICTURES.findIndex(name => name === picture), THIRDS.findIndex(name => name === third)];
  if (i < 0 || k < 0) return undefined;
  const half = (PICTURE_DEGREES * Math.PI) / 360;
  return (i - 1) * PICTURE_DEGREES + (Math.atan(((k - 1) * 2 * Math.tan(half)) / 3) * 180) / Math.PI;
}

/** Where the lines across that third first meet a wall: a point just outside it and one just inside. */
export function wallsAt(plan: CityPlan, { camera, heading }: StreetView, degrees: number, reach: number): { outside: Point; inside: Point }[] {
  return ACROSS_A_THIRD.flatMap(off => {
    const { wall } = look(plan, camera.point, heading + degrees + off, reach);
    return wall === null ? []
      : [{ outside: step(camera.point, heading + degrees + off, wall - 1), inside: step(camera.point, heading + degrees + off, wall + 1) }];
  });
}
