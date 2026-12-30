import assert from "node:assert/strict";
import test from "node:test";
import { entranceGuidanceText, type EntranceGuidance } from "../utils/entranceGuidance";

for (const { name, changes, turned, says } of [
  { name: "a phone still held the same way", changes: {}, turned: 9, says: "No turn needed. Keep facing forward. The entrance of Target is that way." },
  { name: "a door on the photo's left", changes: { degrees: -18 }, turned: 0, says: "Turn slightly to your left, about 20 degrees. The entrance of Target is that way." },
  { name: "a door a few steps away", changes: { degrees: 23, howFar: "a few steps" }, turned: 0, says: "Turn slightly to your right, about 25 degrees. The entrance of Target is a few steps that way." },
  { name: "a front without a door", changes: { what: "The front of Target" }, turned: 0, says: "No turn needed. Keep facing forward. The front of Target is that way." },
  { name: "a door behind the user", changes: { degrees: 110 }, turned: 0, says: "Turn 110 degrees to your right. The entrance of Target is that way." },
  { name: "a phone that turned right after the photo", changes: {}, turned: 74, says: "Turn 75 degrees to your left. The entrance of Target is that way." },
  { name: "a phone that turned right around", changes: {}, turned: -176, says: "Turn around 180 degrees without moving forward. The entrance of Target is that way." },
  { name: "a phone that turned to the door", changes: { degrees: 110 }, turned: 104, says: "No turn needed. Keep facing forward. The entrance of Target is that way." },
  // Without that turn the answer only says where the entrance was, which stays true.
  { name: "a phone that cannot tell how far it turned", changes: {}, turned: undefined, says: "When you took the photo, the entrance of Target was straight ahead." },
  { name: "the same, for a door on the left", changes: { degrees: -110, howFar: "a few steps" }, turned: undefined, says: "When you took the photo, the entrance of Target was 110 degrees to your left, a few steps away." },
  { name: "the same, for a door behind", changes: { degrees: 172 }, turned: undefined, says: "When you took the photo, the entrance of Target was behind you." },
] as { name: string; changes: Partial<EntranceGuidance>; turned: number | undefined; says: string }[]) {
  test(`entrance guidance for ${name}`, () => {
    assert.equal(entranceGuidanceText({ degrees: 0, what: "The entrance of Target", notes: "Source: Google Maps.", ...changes }, turned), `${says} Source: Google Maps.`);
  });
}
