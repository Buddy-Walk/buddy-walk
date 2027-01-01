# Last Meters voice flow

A user can take a photo, say or type a destination, request Last Meters, and pause or replay the final answer. The mobile client uses a typed catalog for spoken messages. During a request it can announce module starts streamed by the backend, then give the final answer priority over progress speech.

## Capture, destination and recovery

| Event | Trigger | Spoken text |
| --- | --- | --- |
| `capture_success` | The captured photo is available. | Photo captured. Speak or type the destination, then tap Last Meters for entrance guidance. Or Submit to ask about the photo. |
| `camera_starting` | The preview is still starting. | Camera is still starting. Try again in a moment. |
| `camera_busy` | Native still capture reports a busy camera. | Camera is still getting ready. Try again in a moment. |
| `capture_failed` | Still capture fails or supplies no usable image. | Could not capture image |
| `video_started` | Recording starts (accessibility announcement). | Video recording started |
| `video_ended` | A video is available. | Video recording ended. Ready to describe the video. |
| `video_mic_permission` | Recording permission is missing. | Microphone permission is required to record video. |
| `video_camera_unready` | Video recording reports an unready camera. | Camera not ready. Wait a second, then try again. |
| `video_failed` | Video capture fails. | Could not capture video |
| `missing_destination` | Last Meters is tapped with an empty destination. | Please enter the name of the store or destination first. |
| `missing_photo` | A destination was supplied without a photo. | Please take a photo of your surroundings first. |
| `missing_location` | The phone had no location when the photo was taken and has none now. | Your phone has no location yet. Check that location is on, then tap Last Meters again. |
| `answer_loading` | A transcript arrives while an answer is pending. | Still loading the last answer. Please wait. |
| `mic_while_loading` | The user activates the microphone while an answer is pending. | Still loading your last answer. Wait a moment, then try again. |
| `transcription_busy` | A new recording is requested during transcription. | Still transcribing your last question. Wait a moment. |
| `voice_unavailable` | The speech service token is unavailable. | Voice input is unavailable. Make sure the backend is running and try again. |
| `mic_permission` | Microphone permission is missing. | Microphone permission is required for voice questions. |
| `browser_mic_permission` | The browser returns no recording session. | Could not start microphone. Check browser permissions and try again. |
| `browser_mic_failed` | Starting browser capture throws. | Could not start microphone |
| `native_mic_failed` | Starting native capture throws. | Could not start microphone. Tap again in a moment. |
| `no_speech` | Recording ends before enough audio is available. | I didn't hear anything. Ask again. |
| `no_transcript` | Recognition returns no usable words. | I didn't catch that. Ask again. |
| `speech_service_error` | The speech service fails to transcribe. | Speech service error. Please try again. |
| `recognition_failed` | Recognition throws. | Voice recognition failed. Tap the voice button and speak again. |
| `recording_unreadable` | The native recording has no usable URI. | Could not read the recording. Please try again. |
| `offline` | Connectivity changes to offline. | No internet connection. |
| `new_test` | An explicit reset uses app TTS. | New test started. |
| `new_test_accessible` | An explicit reset uses native VoiceOver or TalkBack. | New test started. Previous question, answer, and AI memory cleared. |
| `destination_confirmed` | Voice supplies a destination with a photo attached. | Destination set to {destination}. Starting Last Meters. |
| `photo_transcript` | Voice supplies another kind of input with a photo attached. | Got {transcript}. Double-tap Last Meters for entrance guidance, or Submit to ask about the photo. |

Typing a destination provides no extra confirmation. Opening the microphone uses the existing haptic cue to keep its own audio out of the recording. Shared video capture cues are listed because the same camera controls produce them. Submitting a general question uses the separate Q&A flow.

## Request events

| Event | Trigger | Spoken text |
| --- | --- | --- |
| `initial_wait` | 1.5 s, still active without a module event. | Checking your photo and location. |
| `continued_wait` | 4.5 s, still active without a module event. | Analyzing your surroundings. Please wait. |
| `still_processing` | 9 s, still active, speech idle and no module announcement in the preceding 4.5 s. | Still checking your surroundings. Tap Last Meters again to cancel. |
| `cancelled` | The user taps Last Meters again during a request. | Last Meters cancelled. |
| `timeout` | The request ends with `ECONNABORTED`. | Last Meters took too long to answer. The server may be busy. Tap Last Meters to try again. |
| `error` | The request fails. | Last Meters error: {message} |
| `error` without detail | No error message is available. | Error calculating last meters navigation. Please try again. |
| `navigation_result` | The answer arrives. | With `entranceGuidance`: put together below for the way the phone points now. Without it: the backend output, verbatim. |

### Which way the entrance is

The server says where the entrance is from the photo's point of view, and `entranceGuidanceText` puts it into words on the phone, using the compass to tell how far the phone has turned since the photo. App builds that do not read `entranceGuidance` speak the backend output, which is the line for an unknown turn. The saved Trial has that line too. See [ADR 0006](adr/0006-last-meters-finds-the-direction-in-three-steps.md).

| The phone since the photo | Spoken text |
| --- | --- |
| Turn known | {turn} The entrance of {name} is {distance} that way. |
| Turn unknown | When you took the photo, the entrance of {name} was {where}. |

- `{turn}` is "No turn needed. Keep facing forward.", "Turn slightly to your left, about 25 degrees.", "Turn 90 degrees to your right." or "Turn around 180 degrees without moving forward."
- `{where}` is "straight ahead", "behind you", or "90 degrees to your right".
- `{distance}` is "a few steps" when the photo shows that, and is left out otherwise.
- When the photo shows only the storefront or sign: "The front of {name}" instead, and "I can't see its door in the photo."
- When the turn comes from the map and Street View does not show the door: "The front of {name}" too, and "I can't see its door in Street View."

Then the answer adds, as they apply:

- "It is within about {limit}." for a turn worked out from the map
- "There is a street in between." when the photo shows one, or "Check for a street in between." when there may be one
- the closed notice, "Entrance accessibility has not been verified." and the source

### No direction

The backend output is spoken as it is:

> I can't tell which way {name} is from here. It is within about {limit}. Its address is {address}. Source: Google Maps.

Instead of the limit it can give the reason: "Your phone gave no compass reading." or, when neither the photo nor Street View shows where it is, "I could not find its door."
When another branch is about as close, the answer asks for the street address. Beyond 250 meters it says how far away the destination is.
No answer says "probably" or asks for another photo.

### Confirmed module starts

Only a request-scoped `{ type: "module_started", module }` event can select these lines. B and C can overlap. Two nearby start events can share a single utterance.

| Module | Meaning | Spoken text |
| --- | --- | --- |
| `preCheck` | Input and preliminary location/destination checks. | Checking your location and destination. |
| `currentViewMatch` | Looking for the destination and for signs in the user’s photo. | Looking at your photo. |
| `destinationMatch` | Looking for the destination’s entrance in Street View. | Locating your destination in the surrounding area. |
| `turnDecision` | Working out the turn. | Checking the reliability of your navigation directions. |
| `guidance` | Generating guidance. | Preparing your navigation instructions. |

## Priority, cancellation and replay

1. An answer takes ownership of playback immediately. Only one terminal response is presented per request.
2. Cancellation, timeout and terminal errors stop pending and active progress. The Cancel button aborts the request and announces cancellation once. Leaving the main screen, unmounting, resetting or replacing the capture silently cancels the active request.
3. A genuine module start can replace this request’s generic waiting speech. Each module is considered once per request. A 120 ms window combines concurrent B/C starts or replaces a superseded pending start. Busy content or module speech wins over a new module announcement.
4. The three generic hints use the existing waiting timer. Busy speech or a pending module suppresses the hint. The long reminder also yields to recently spoken module feedback.

Input and reset events use the existing accessibility status routing. A native screen reader gets the longer New Test confirmation once. App TTS supplies the short version otherwise. Optional request progress uses idle device TTS. Answers use app TTS so Stop, Replay and VoiceOver’s Magic Tap control the selected response. Replay reads the saved final speech (including a terminal error shown as the response). It never reads a waiting or module event. A cancelled run cannot replace the replay target.

## Progress transport and deployment

This PR adds progress streaming to the Last Meters endpoint and its mobile client. When the client requests `application/x-ndjson`, the backend streams a `module_started` event for each module it enters, followed by a `result` event carrying the final status and body. B and C can start concurrently. Skipped modules produce no events.

Live module prompts require deploying the streaming backend and using a client that reads the stream. With a JSON-only backend, the client can still speak its timed waiting hints and the final response. Only a module-start event triggers a module prompt.
