# Last Meters finds the direction in three steps: the photo, Street View, the compass

1. **The photo.** A vision model says whether the user's photo shows the Verified destination, and on which side.
   It also reads the signs and door numbers in the photo.
2. **Street View.** A Street View camera in front of the destination shows its entrance.
   When none of them shows the destination, one looks at the entrance that Google Places lists for it.
   A vision model then compares that picture with the user's photo.
   Many doors carry no name that can be read, and this is the only way to tell whose they are.
3. **The compass.** The turn is the direction from the user to the entrance, minus the compass reading at the photo.

When the photo shows the destination, by its name or because Street View shows the same front, its side in the photo is the turn, and the run ends there.
Otherwise the user's location comes from the GPS, the walls on the city's street plan and the door numbers in the photo.

A blind user cannot check a guess.
So an answer is either one plain direction, or "I can't tell which way" with the address.
No answer says "probably" or asks for another photo.
A direction needs a picture of the place it leads to: the destination's door in the photo, or its door or sign in Street View.
A photo that shows only the front or a sign waits for Street View to show the destination too, because a sign can be some way from the door.
When the direction comes from the map, at least 8 of 10 spots where the user may stand must also give the same turn, to within 45 degrees.

The compass is trusted.
Before, Last Meters matched the photo with a panorama around the user and gave no turn when that match and the compass disagreed (`heading_sources_disagree`).
On 33 past Trials whose photo shows which way the phone pointed, the compass was within 22 degrees 31 times, 39 degrees off once and about 130 degrees off once.
In that last Trial the photo shows the destination, so the compass is not needed for it.

The phone's GPS is the weak part.
At 24 checked spots its middle error was 8 meters, and at 7 of them it was more than 20 meters off.
So a run works with every spot where the user may stand.
From the map it only says "within about 50 feet" and "check for a street in between", never an exact distance or a certain street.

The server says where the entrance is from the photo's point of view, and the phone puts that into words when the answer arrives.
Only the phone knows how far it has turned since the photo: in 42 of 119 Trials it had turned more than 30 degrees before the request was even sent.
It takes that turn from two readings of one compass, so an error they share cancels out.
The saved answer, which older app builds speak, says where the entrance was "when you took the photo", and that stays true whichever way the user has turned.

On the 28 past Trials they were built with, the three steps gave 19 correct directions, no wrong one, and 9 times "I can't tell".
On the day, the app gave 1 correct direction, 1 wrong one and 26 times none.
On 22 other Trials, which nobody had used before, they gave 12 correct directions, 1 wrong one, and 9 times "I can't tell".
In 4 of those 9 the photo shows the destination's own door, but no name that can be read.
These numbers are from before the photo was compared with Street View.
With that comparison, the 22 Trials gave one more correct direction and no new wrong one: 13 correct, 1 wrong, and 8 times "I can't tell".
The 28 Trials stayed the same.
The model recognised the destination in 4 of the 8 photos that show it, and it never said yes in the 36 comparisons where the photo showed something else.
The wrong direction came from a photo that shows only the destination's logo, and the run had no Street View picture of that store.
Now such a photo waits for Street View to show the destination too, so that Trial gets no direction. No other direction changed.
This is no proof, because the rule was written after the mistake was known.
All of these Trials have now been used, so the next test needs new ones.

Street View often shows no entrance.
Among the 40 New York City stores in these Trials it shows the door at 26 and only the store or its sign at 9.
At the other 5 nothing in the pictures identifies the store. At 4 of them Google's pictures are from 2024 and show other shops or a building site.
There, only a photo that shows the door gives a direction.
An answer only says "the entrance" when a picture shows the door. Otherwise it says "the front", and that the door was not seen.

The entrance that Google Places lists helps where no picture of the address shows the destination.
It has a preferred one for 39 of the 44 stores in these Trials, which are the 40 in New York City and 4 in New Jersey.
But at 6 of the 35 that could be checked it is the wrong door, so it only says where to look: the destination must be seen there.
9 stores need that look, and at 3 of them, all in New Jersey, the pictures show the door.
At the other 6 Google lists no entrance or the wrong one, or its picture is older than the store.
What the model makes of these pictures has not been tested yet.

Retries from the Team console run the same steps.
A retry with the original's panorama is no longer possible, because no panorama around the user is used.

The street plan comes from New York City's open data, asked for in fixed squares about 2 km wide, so the city never learns where the user is.
Outside New York City a direction needs the destination's door in the photo, or a picture of the destination at the entrance that Google lists.
Without the plan nobody knows whether a street lies in between, so such an answer always tells the user to check for one.

## Considered Options

- **Keep comparing the compass with Street View, with a better model or another limit.**
  Rejected: the camera stands somewhere else than the user, so the two can differ when both are right.
  In 22 lab runs on the photo of one Trial it had stopped, the model found the right building 6 times, and the check still stopped 3 of those.
- **Say "probably" when the evidence is weaker.**
  Rejected: a blind user cannot check it, so it sounds like an instruction.
- **Compare only the signs in the photo and in Street View.**
  Built first and taken out again: it changed no answer in 53 past Trials, and a door without a name has no sign to compare.
- **Compare the photo with whatever stands at the city's point for the door number, when Street View does not show the destination's name.**
  Rejected: that point can be in front of the neighbour's door.
- **Ask for another photo.**
  Rejected: the reason is mostly the GPS or the map, and those stay the same.
- **Use the city's point for the door number when no picture shows the destination.**
  Built first and taken out again: at four stores out of seven it was more than 5 meters from the real door, and none of the 7 past Trials that had nothing better got a direction from it.
- **Use Google's own point for the store when no entrance is found.**
  Rejected: replayed on past Trials, it gave wrong turns.
- **Only give a direction when a picture shows the door itself.**
  Rejected: on the 50 Trials that can be scored it gives 24 correct directions instead of 32, and neither rule gives a wrong one.
- **Take the entrance that Google lists without looking at it.**
  Rejected: in place of the search in Street View it gave 28 correct directions instead of 32 on the 50 Trials that can be scored.
- **Also look at Google's entrance when Street View shows only the destination's sign.**
  Rejected: 16 more stores would need another look, and it adds a picture of the door at one of them, where the door is taped off.
- **Check the photo's answer against the compass or the map.**
  Rejected: in 3 of the 28 Trials the map alone would have given a wrong turn, and the photo had it right.
- **Let the server work out how far the phone has turned.**
  Rejected: it only has the readings sent with the request, and the phone keeps turning while the user waits.
