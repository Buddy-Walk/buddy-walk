# Last Meters

Guidance that takes a user standing near a Verified destination the final stretch to its door, using their photo, Street View and the compass to give one turn.

The pipeline is `LastMetersService.runLastMeters` in `mobile/server/services/lastMetersService.ts`, the same for app requests and retries.
Steps take inputs and return a result. `LastMetersTrial` owns the Trial being recorded (ADR 0002).
Every place a run can end is visible in `runLastMeters`.

## Steps

1. **Question or place** — whether this input is Last Meters or a Question (`lastMetersInputClassification.ts`).
2. **Verified destination** — `verifyDestination` and `findMapPoint` in `lastMetersDestination.ts`, including the nearby-branch check.
3. **The photo** — is the destination in it, and on which side (`lastMetersPhotoSearch.ts`)? Which signs does it show (`lastMetersSigns.ts`)? When it shows the destination's door, the run ends here with a direction.
4. **Street View** — the destination's entrance (`lastMetersEntranceView.ts`), first in front of the address and then where Google Places lists it. When no picture shows its door or sign, the run ends here without a direction. Then whether the photo shows that same entrance (`lastMetersPhotoComparison.ts`). When it does, or when the photo showed the destination without its door, the run ends here with a direction. Otherwise the spots where the user may stand (`lastMetersUserPosition.ts`): from GPS, the walls on the city's street plan (`cityPlan.ts`), and the door numbers in the photo.
5. **The compass** — the turn, when at least 8 of 10 spots give the same one (`lastMetersTurn.ts`).
6. **The words** — `lastMetersGuidance.ts`: one plain direction, or "I can't tell which way" with the address.

Steps 3 to 5 are the three steps of [ADR 0006](../adr/0006-last-meters-finds-the-direction-in-three-steps.md), which says why.

An answer never says "probably", because a blind user cannot check a guess.
It never asks for another photo.
From the map it never says an exact distance or a certain street, because the GPS is often wrong by more than that.

If classification says this is a Question, the Last Meters handler hands it to `OpenAIQuestionService.textRequest`. The two pipelines share Verified destination lookup and no other new module.

## Street View

Only Google's own outdoor cameras in front of the destination are used, never contributor photos (`outdoorPanorama.ts`).
The pictures are not saved. A Trial keeps the camera's ID, which way it looked at the entrance, and a link that opens the same view in Google Maps.
The Team console shows that view live beside the user's photo, so the team can check the entrance (`entrance.ts` in `team-console/src/lib/trials/`).

## Nearby branch

Another candidate with an equally good name within destination distance + max(20, gpsAccuracy) ends the run as `destination_branch_ambiguous`, and the answer asks for the street address.
Listings at the Verified destination's own street address are the same building and do not count (`candidatesAtOtherAddresses` in `nearbyPlaces.ts`).

## On the phone

The server sends where the entrance is from the photo's point of view (`entranceGuidance`).
The phone puts it into words when the answer arrives (`entranceGuidance.ts`), because only the phone knows how far it has turned since the photo (`turnedSincePhoto` in `lastMetersSensors.ts`).
Older app builds speak `output`, which says where the entrance was "when you took the photo".

## Dashboard and retries

Each run is a **Trial**. The team reviews and retries Trials on the Team console, at `/trials`.
A retry runs the saved photo and sensor readings through the current steps.
Retries replay the saved row; they must not write a new "live" Mongo retry path from a laptop.

Characterization of every exit: `mobile/src/test/lastMetersExits.test.ts` plus its snapshot.
Do not edit the snapshot to land a behavior change.

## More detail

- `mobile/docs/last-meters-localization-algorithm.md`
- `docs/last-meters-voice-flow.md`
