import assert from "node:assert/strict";
import test from "node:test";
import { turnedSincePhoto, type LastMetersSensors } from "../utils/lastMetersSensors";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const USER = { lat: 40.7, lng: -74 };

/** The phone facing `captured` degrees for the photo and `latest` degrees now. */
function turned(captured: number | undefined, latest: number, changes: Partial<LastMetersSensors> = {}, accuracy = 14) {
  const sensors: LastMetersSensors = {
    photoCapturedAt: NOW, positionTimestamp: NOW, headingTimestamp: NOW, headingReference: "true",
    latestPosition: { ...USER, accuracy, timestamp: NOW + 5_000 },
    latestHeading: latest, latestHeadingTimestamp: NOW + 5_000, latestHeadingReference: "true",
    ...changes,
  };
  return turnedSincePhoto(sensors, USER, captured, accuracy, NOW + 2_000, NOW + 6_000);
}

test("the turn since the photo is the difference between two readings of one compass", () => {
  assert.equal(turned(90, 164), 74);
  assert.equal(turned(350, 10), 20);
  assert.equal(turned(10, 350), -20);
  assert.equal(turned(230, 304), 74, "a compass wrong by the same amount both times still gives the turn");
});

test("neither uncertain GPS nor a missing true north hides the turn since the photo", () => {
  assert.equal(turned(90, 100, {}, 80), 10);
  assert.equal(turned(90, 100, { headingReference: "magnetic", latestHeadingReference: "magnetic" }), 10);
});

test("the turn since the photo is unknown when the readings cannot tell", () => {
  assert.equal(turnedSincePhoto(undefined, USER, 90, 14, NOW), undefined);
  assert.equal(turned(undefined, 90), undefined, "no compass at the photo");
  assert.equal(turned(90, -1), undefined, "no compass now");
  assert.equal(turned(90, 90, { latestHeadingTimestamp: NOW - 20_000 }), undefined, "an old reading");
  assert.equal(turned(90, 90, { headingTimestamp: NOW - 8_000 }), undefined, "a reading from before the photo");
  assert.equal(turned(90, 90, { photoCapturedAt: NOW - 90_000, headingTimestamp: NOW - 90_000 }), undefined, "an old photo");
  assert.equal(turned(90, 90, { latestHeadingReference: "magnetic" }), undefined, "true north against magnetic north");
  assert.equal(turned(90, 90, { latestPosition: { lat: 40.7005, lng: -74, accuracy: 14, timestamp: NOW + 5_000 } }), undefined, "the user walked on");
});
