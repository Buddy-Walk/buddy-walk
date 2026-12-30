export interface OutdoorPanoramaMetadata {
  status: string;
  pano_id?: string;
  copyright?: string;
  location?: { lat: number; lng: number };
}

// Only use with metadata retrieved with source=outdoor. Copyright alone
// cannot establish whether imagery was captured indoors or outdoors.
export function outdoorPanoramaRejection(metadata: OutdoorPanoramaMetadata): string | null {
  if (metadata.status !== "OK") return metadata.status || "INVALID_METADATA";
  if (!metadata.pano_id?.trim() || !metadata.location ||
      !Number.isFinite(metadata.location.lat) || Math.abs(metadata.location.lat) > 90 ||
      !Number.isFinite(metadata.location.lng) || Math.abs(metadata.location.lng) > 180) {
    return "INVALID_METADATA";
  }
  if (!/\bGoogle\b/i.test(metadata.copyright ?? "")) return "NON_GOOGLE_PANORAMA";
  return null;
}

// Rejections that say the panorama itself is gone or unusable. Any other
// status, such as REQUEST_DENIED or OVER_QUERY_LIMIT, is about the request.
const PANORAMA_GONE = new Set(["ZERO_RESULTS", "NOT_FOUND", "INVALID_METADATA", "NON_GOOGLE_PANORAMA"]);

export function panoramaIsGone(rejection: string): boolean {
  return PANORAMA_GONE.has(rejection);
}

/** Street View dates are "YYYY" or "YYYY-MM". */
export function streetViewImageryAgeYears(
  date: string | undefined,
  now = new Date()
): number | undefined {
  const match = date?.trim().match(/^(\d{4})(?:-(\d{1,2}))?/);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = match[2] ? Number(match[2]) : 6;
  if (!Number.isFinite(year) || month < 1 || month > 12) return undefined;
  const capturedMonths = year * 12 + (month - 1);
  const nowMonths = now.getUTCFullYear() * 12 + now.getUTCMonth();
  return Math.max(0, (nowMonths - capturedMonths) / 12);
}
