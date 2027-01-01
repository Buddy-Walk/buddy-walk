# Buddy Walk Last Meters Localization Algorithm

## Purpose

Tell a blind traveler who is close to a verified destination which way its entrance is.
The traveler cannot check a guess, so the answer is one plain direction or "I can't tell which way".
Why it works this way: [ADR 0006](../../docs/adr/0006-last-meters-finds-the-direction-in-three-steps.md).

## Inputs

| Input | Source | Used for |
| --- | --- | --- |
| User photo | Phone camera | Finding the destination itself, or door numbers around it |
| Latitude, longitude and accuracy | Phone GPS | The area where the traveler may stand |
| Compass | Phone heading sensor | Which way the photo looks. It is taken as it is. |
| Destination name | User text | Finding the nearby Google Place |
| Street View pictures | Google | The entrance, and whether the photo shows that same entrance |
| The entrance listed for the destination | Google Places | Where to look when no picture of the address shows the destination |
| Streets, building outlines, door numbers | New York City open data | Walls between things, and which wall to look at for the entrance |

## Before the three steps

The destination is looked up with Google Places. Another branch about as close ends the run with a question for the street address.
Beyond `LAST_METERS_EXACT_RADIUS_METERS` (250 m) the photo is searched first, on its own. If it does not show the destination, the answer says how far away it is and to walk closer first.

## Step 1: the photo

The photo is sent to the vision model whole and in five overlapping parts, because the model cannot measure angles in a picture. The parts something is in give its side.

- **Is the destination in it?** The model is told the place and must copy the name, logo or door number it went by. The server compares that text with the place. If it fits, the side in the photo is the turn. When the photo shows the door, the run ends. When it shows only the front or a sign, Street View has to show the destination too, because a sign can be some way from the door.
- **Which signs does it show?** The model reads all signs without being told the place, so it cannot be led.

## Step 2: Street View and the city's street plan

- **The entrance.** Cameras are looked for in front of the wall that carries the destination's door number, not around the traveler. Each camera gives three pictures side by side, and the model says in which third of which picture the door or the sign is. The line from the camera through that third meets the wall at the entrance.
- **The entrance that Google lists.** When none of these pictures shows the destination's door or sign, Google Places is asked for the entrance it prefers, and the nearest camera takes three pictures of it. That entrance only counts when they show the destination, because Google's point can be another door.
- **No picture, no direction.** When none of these pictures shows the destination, the answer is "I can't tell which way". A point on a map is not enough: the city's point for the door number was more than 5 m from the real door at four stores out of seven.
- **Is that entrance in the photo?** Many doors carry no name that can be read. So the camera that found the door or the sign looks at it once more, with one picture of the whole front and one from closer, and the model compares both with the photo. Only a clear yes counts. Then the side in the photo is the turn, and the run ends.
- **The traveler's location.** Every spot around the GPS position gets a weight. Spots inside buildings and on the road get little. A door number in the photo that is on the plan raises the spots from which it would lie on that side of the photo.

## Step 3: the compass

For every spot, the turn is the direction to the entrance minus the compass. When at least 8 of 10 spots give the same turn, to within 45 degrees, that turn is said. Otherwise the answer is "I can't tell which way".

The answer adds a limit for the distance ("within about 50 feet") and "Check for a street in between" when at least 2 of 10 spots have one. It does not give an exact distance, because the GPS is often wrong by more than that.

## When there is no turn

| What is missing | Answer |
| --- | --- |
| No nearby place has that name | Asks for a more specific name or the street address |
| Another branch is about as close | Asks for the street address |
| Too far away, and not in the photo | The distance, and to use the primary navigation first |
| No compass reading, and not in the photo | "I can't tell which way", because the phone gave no compass reading |
| No door in the photo, and no picture in Street View that shows the destination | "I can't tell which way", because its door was not found, with the address |
| The spots give different turns | "I can't tell which way", with the limit for the distance and the address |

No answer asks for another photo. The city's street plan covers New York City only. Elsewhere, and when the city's server does not answer, a direction needs the destination's door in the photo, or a picture of the destination at the entrance that Google lists. Streets are then unknown, so the answer always says "Check for a street in between".

## Evaluation data

Every Trial saves the user photo, the place, the sensor readings, each step with its prompt and reply, and the answer. The steps that find the direction are `city_plan`, `destination_in_photo`, `photo_signs`, `store_entrance`, `google_entrance`, `entrance_in_photo`, `user_location` and `turn`. Street View pictures are not saved: the step keeps the camera's ID and a link that opens the same view in Google Maps.

The model can still read a picture wrongly, and Street View and the city's data can be out of date. No answer says that a path is clear or that a street is safe to cross.
