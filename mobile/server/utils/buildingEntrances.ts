import { nearbyPlaceDistanceMeters } from "./nearbyPlaces";

/**
 * Parses Google Geocoding "building and entrances" data (requested with
 * extra_computations=BUILDING_AND_ENTRANCES) so a large building is reached
 * through the entrance nearest the user instead of its single map pin.
 */
export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface BuildingEntrance {
  location: LatLngPoint;
  tags: string[];
  buildingPlaceId?: string;
}

export interface BuildingGeometry {
  entrances: BuildingEntrance[];
  buildingPlaceIds: string[];
}

/**
 * Venues large enough to have several public doors. For anything else (a
 * coffee shop inside an office tower) the building's entrances may be lobby
 * doors that do not lead to the destination at all.
 */
const MULTI_ENTRANCE_PLACE_TYPES = new Set([
  "airport",
  "city_hall",
  "courthouse",
  "department_store",
  "hospital",
  "library",
  "local_government_office",
  "museum",
  "primary_school",
  "school",
  "secondary_school",
  "shopping_mall",
  "stadium",
  "subway_station",
  "train_station",
  "transit_station",
  "university",
]);

/** True when the place is itself the building (or a venue that spans one). */
export function usesBuildingEntrances(
  placeId: string,
  placeTypes: string[],
  geometry: BuildingGeometry
): boolean {
  return (
    geometry.buildingPlaceIds.includes(placeId) ||
    placeTypes.some((type) => MULTI_ENTRANCE_PLACE_TYPES.has(type))
  );
}

function toPoint(value: any): LatLngPoint | null {
  const lat = value?.lat ?? value?.latitude;
  const lng = value?.lng ?? value?.longitude;
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng)
    ? { lat, lng }
    : null;
}

export function parseBuildingGeometry(geocodeResult: any): BuildingGeometry {
  const entrances: BuildingEntrance[] = (Array.isArray(geocodeResult?.entrances) ? geocodeResult.entrances : [])
    .map((entrance: any) => {
      const location = toPoint(entrance?.location);
      return location
        ? {
            location,
            tags: Array.isArray(entrance?.entrance_tags) ? entrance.entrance_tags.map(String) : [],
            buildingPlaceId:
              typeof entrance?.building_place_id === "string" ? entrance.building_place_id : undefined,
          }
        : null;
    })
    .filter((entrance: BuildingEntrance | null): entrance is BuildingEntrance => entrance !== null);

  const buildingPlaceIds: string[] = [];
  for (const building of Array.isArray(geocodeResult?.buildings) ? geocodeResult.buildings : []) {
    if (typeof building?.place_id === "string") buildingPlaceIds.push(building.place_id);
  }
  return { entrances, buildingPlaceIds };
}

/** Nearest entrance; a "PREFERRED" one wins ties within 10 meters. */
export function selectNearestEntrance(
  user: LatLngPoint,
  entrances: BuildingEntrance[]
): { entrance: BuildingEntrance; distanceMeters: number } | null {
  const ranked = entrances
    .map((entrance) => ({ entrance, distanceMeters: nearbyPlaceDistanceMeters(user, entrance.location) }))
    .sort((a, b) => a.distanceMeters - b.distanceMeters);
  if (ranked.length === 0) return null;
  const preferred = ranked.find(
    (item) => item.entrance.tags.includes("PREFERRED") && item.distanceMeters - ranked[0].distanceMeters <= 10
  );
  return preferred ?? ranked[0];
}
