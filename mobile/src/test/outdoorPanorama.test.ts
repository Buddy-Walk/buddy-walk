import assert from "node:assert/strict";
import test from "node:test";
import { outdoorPanoramaRejection, streetViewImageryAgeYears } from "../../server/utils/outdoorPanorama";

const metadata = {
  status: "OK", pano_id: "outdoor-test-pano", copyright: "Google",
  location: { lat: 40.7, lng: -74 },
};

test("outdoor metadata rejects absent, contributor, and malformed panoramas", () => {
  assert.equal(outdoorPanoramaRejection(metadata), null);
  assert.equal(outdoorPanoramaRejection({ ...metadata, status: "ZERO_RESULTS" }), "ZERO_RESULTS");
  assert.equal(outdoorPanoramaRejection({ ...metadata, copyright: "Business owner" }), "NON_GOOGLE_PANORAMA");
  assert.equal(outdoorPanoramaRejection({ ...metadata, pano_id: "" }), "INVALID_METADATA");
  assert.equal(outdoorPanoramaRejection({ ...metadata, location: { lat: NaN, lng: 0 } }), "INVALID_METADATA");
});

test("streetViewImageryAgeYears reads Street View capture dates", () => {
  const now = new Date("2026-09-30T12:00:00Z");
  assert.equal(streetViewImageryAgeYears("2016-09", now), 10);
  assert.equal(streetViewImageryAgeYears("2026-04", now), 5 / 12);
  assert.equal(streetViewImageryAgeYears("2020", now), 6.25);
  assert.equal(streetViewImageryAgeYears(undefined, now), undefined);
  assert.equal(streetViewImageryAgeYears("unknown", now), undefined);
});
