# #70 Investigation — `moved_since_capture`

**Status:** Opt-in diagnostics with automated tests. No Field tests yet.

GPS positions can change by several meters while the user stands still.
Real movement can also be hidden by GPS error, and comparing two positions misses a walk out and back.
These diagnostics collect evidence to help tell these cases apart.
They never change an answer, and the Safety Gate doesn't use them.

## Current gate (unchanged)

| Policy | Movement check |
| --- | --- |
| Strict | Adds `moved_since_capture` when the latest position is more than 5 m from the photo's position. |
| Mobile | Removes only that reason when the distance is within `max(5, hypot(photo accuracy, latest accuracy))`. |

## What is collected

Each photo gets its own history, taken from the app's existing location watch.
It keeps up to 96 GPS fixes, including the photo's. Totals and the largest distance from the photo include older fixes too.

- **Fix checks:** Coordinates, accuracy, age, time order, reused timestamps and jumps faster than 8 m/s. A rejected fix is counted, but later fixes aren't compared with it.
- **Speed:** Distance divided by time, kept separate from the speed the phone reports. A missing speed is never treated as 0.
- **Coverage:** Gaps before the first fix, between fixes and after the last one.

A history ends after 90 seconds, or earlier if:

- the request finishes or is cancelled
- the photo is replaced or removed, or can't be saved
- the app goes to the background or the screen closes

A system prompt doesn't end it.
If the same photo is used again, the history stays closed and doesn't claim to cover the new request.

## Result

`assessMovement` returns one of these results:

| Result | Meaning |
| --- | --- |
| `movement_detected` | Accepted fixes show movement beyond the larger of 5 m and the combined reported accuracy, or at least 5 m of movement that other evidence supports. An earlier walk out and back still counts. |
| `movement_not_detected` | GPS coverage is good, GPS and reported speeds stay low, and motion activity shows the user standing still. It doesn't prove that nobody moved between fixes. |
| `movement_uncertain` | Anything else, including missing, rejected or conflicting evidence. |

If the latest fix was rejected, the result is always `movement_uncertain`.
This includes a fix that reuses the last accepted timestamp with another position or accuracy.

## Motion activity

On iOS and Android, each photo also keeps a summary of the phone's motion activity: moving, standing still, unknown or conflicting.

- When diagnostics are on, the app asks for access when the screen opens. Taking a photo only checks access, so a prompt can't interrupt that photo's diagnostics.
- If access is denied or motion activity isn't supported, GPS diagnostics continue. The result can't be `movement_not_detected`.
- iOS reports when an activity started. Only confident movement that started at or after the photo supports GPS movement of at least 5 m. Android only reports when an event arrives, so it can't show when movement started.
- No events don't mean the user stood still.

This uses the current version of `expo-location`.
`app.json` adds the iOS permission text and Android's activity recognition permission, so both need a new build.
Every Android build includes the permission, but the app only asks for it when diagnostics are on.

## What is sent

When diagnostics are on, the app sends `last_meters_movement_shadow` at two points in each request: `submission` and `response`.
A request that fails or is cancelled has no `response` event.
The existing analytics opt-out applies.

Each event includes:

- the result and the evidence for it
- which movement checks would apply under the strict and mobile policies, and the reasons the app actually used
- `captureId`, `requestId` and, in `response`, the Trial ID (`testLogId`)

It never includes coordinates, the GPS or motion history, the photo or the destination.

## Turn it on

Set `EXPO_PUBLIC_LAST_METERS_MOVEMENT_SHADOW=true` when building the app.
Development builds also need `EXPO_PUBLIC_TELEMETRY=1` to send events.

## Limits

- The Safety Gate's limits are shared. The other values in `movementDiagnosticsConfig.ts` are starting points to adjust after Field tests.
- Reported accuracy isn't a guaranteed limit on GPS error, and the phone's speed may come from the same GPS data.
- Events can be lost, so a missing event doesn't mean the user stood still.
- Automated tests use simulated data. Nothing has been tested on a phone or in a Field test.

## Before changing the Safety Gate

Run Field tests that measure real movement separately from GPS.
Cover standing still, slow and normal walking, walking then stopping, walking out and back, turning the phone, and moving while the server works, both in the open and near tall buildings.
Report uncertain results and movement that was missed, not only agreement.

Any change to the Safety Gate needs its own review.
It must not allow a precise turn after real movement.
