import { buildLastMetersTurnInstruction } from "./turnInstruction";

/**
 * Where the entrance is. The server works it out from the photo, and the phone
 * turns it into words when the answer arrives, because only the phone knows how
 * far it has turned since the photo.
 */
export interface EntranceGuidance {
  /** Right of where the photo was pointed, or left when negative. */
  degrees: number;
  /** "The entrance of Target", or "The front of Target" when no picture shows its door. */
  what: string;
  /** "a few steps", when the photo shows that. */
  howFar?: string;
  /** What the answer ends with. */
  notes: string;
}

/** Straight ahead and behind, in the same steps as the turn itself. */
function sideWords(degrees: number): string {
  const rounded = Math.round(Math.abs(degrees) / 5) * 5;
  if (rounded <= 15) return "straight ahead";
  if (rounded >= 165) return "behind you";
  return `${rounded} degrees to your ${degrees < 0 ? "left" : "right"}`;
}

/**
 * The spoken answer. `turnedDegrees` is how far right the phone has turned
 * since the photo. Without it the answer only says where the entrance was then,
 * which stays true whichever way the user has turned.
 */
export function entranceGuidanceText({ degrees, what, howFar, notes }: EntranceGuidance, turnedDegrees?: number): string {
  const where = turnedDegrees === undefined
    ? `When you took the photo, ${what[0].toLowerCase()}${what.slice(1)} was ${sideWords(degrees)}${howFar ? `, ${howFar} away` : ""}.`
    : `${buildLastMetersTurnInstruction(turnedDegrees, degrees)} ${what} is ${howFar ? `${howFar} ` : ""}that way.`;
  return `${where} ${notes}`;
}
