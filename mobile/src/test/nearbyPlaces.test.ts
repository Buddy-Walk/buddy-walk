import assert from "node:assert/strict";
import test from "node:test";
import {
  ambiguousLastMetersBranches, lastMetersNameMatch, rankLastMetersDestinationCandidates,
  splitLastMetersDestinationQuery,
} from "../../server/utils/lastMetersDestinationRanking";
import {
  candidatesAtOtherAddresses,
  describeNearbyPlaceCandidates,
  editDistance,
  extractNearbyPlaceQuery,
  isNearbyPlaceCandidateRelevant,
  looksLikeBareDestinationQuery,
  MAX_LOCAL_PLACE_DISTANCE_METERS,
  mergeNearbyPlaceCandidates,
  nearbyPlaceDistanceMeters,
  normalizeNearbyPlaceQuery,
  selectNearbyPlaceCandidate,
  selectNearbyPlaceCandidates,
  signTextMatchesPlaceName,
  summarizePlaceCandidates,
} from "../../server/utils/nearbyPlaces";

const manhattan = { lat: 40.758, lng: -73.9855 };

test("normalizeNearbyPlaceQuery removes proximity filler", () => {
  assert.equal(normalizeNearbyPlaceQuery("closest FedEx near me"), "FedEx");
  assert.equal(normalizeNearbyPlaceQuery("Nearby pharmacy"), "pharmacy");
});

test("extractNearbyPlaceQuery isolates destinations from local requests", () => {
  assert.equal(
    extractNearbyPlaceQuery("Give me walking directions to FedEx near me."),
    "FedEx"
  );
  assert.equal(extractNearbyPlaceQuery("Where is the nearest Whole Foods?"), "Whole Foods");
  assert.equal(extractNearbyPlaceQuery("Find a pharmacy nearby"), "pharmacy");
  assert.equal(extractNearbyPlaceQuery("What is near me?"), null);
  assert.equal(extractNearbyPlaceQuery("Tell me about package delivery"), null);
});

test("extractNearbyPlaceQuery only accepts bare destinations when explicitly allowed", () => {
  assert.equal(extractNearbyPlaceQuery("FedEx"), null);
  assert.equal(extractNearbyPlaceQuery("FedEx", true), "FedEx");
  assert.equal(extractNearbyPlaceQuery("38 Warren St", true), "38 Warren St");
  assert.equal(extractNearbyPlaceQuery("Hello", true), null);
  assert.equal(extractNearbyPlaceQuery("What is FedEx?", true), null);
});

test("looksLikeBareDestinationQuery detects safe destination-shaped text", () => {
  assert.equal(looksLikeBareDestinationQuery("FedEx"), true);
  assert.equal(looksLikeBareDestinationQuery("Whole Foods"), true);
  assert.equal(looksLikeBareDestinationQuery("38 Warren St"), true);
  assert.equal(looksLikeBareDestinationQuery("Hello"), false);
  assert.equal(looksLikeBareDestinationQuery("What is FedEx?"), false);
});

test("isNearbyPlaceCandidateRelevant rejects fuzzy brand substitutions", () => {
  assert.equal(
    isNearbyPlaceCandidateRelevant(
      { name: "Burger Man", types: ["restaurant"], vicinity: "7th Avenue" },
      "Whataburger"
    ),
    false
  );
  assert.equal(
    isNearbyPlaceCandidateRelevant(
      { name: "FedEx Office Print & Ship Center", types: ["store"] },
      "FedEx"
    ),
    true
  );
  assert.equal(
    isNearbyPlaceCandidateRelevant(
      { name: "CVS", types: ["drugstore", "pharmacy", "store"] },
      "pharmacy"
    ),
    true
  );
});

test("isNearbyPlaceCandidateRelevant rejects a name that leaves out the number", () => {
  for (const [query, name] of [
    ["7 World Trade Center", "World Trade Center"],
    ["7 World Trade Center lobby", "World Trade Center"],
    ["75 Chambers Street", "Chambers St"],
    ["38-01 Broadway", "Broadway"],
    ["Terminal 4", "Terminal"],
    ["Studio 54", "Studio"],
    ["7-Eleven 34", "7-Eleven"],
    ["One World Trade Center", "World Trade Center"],
  ]) {
    assert.equal(isNearbyPlaceCandidateRelevant({ name }, query), false, `${query} is not ${name}`);
  }
  for (const number of ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]) {
    assert.equal(isNearbyPlaceCandidateRelevant({ name: "Terminal" }, `Terminal ${number}`), false, number);
  }
  // A number with other words can say where the place is, such as Terminal 4.
  for (const [query, name] of [
    ["Shake Shack Terminal 4", "Shake Shack"],
    ["Terminal 4 Shake Shack", "Shake Shack"],
    ["Shake Shack Terminal Four", "Shake Shack"],
    ["Starbucks Pier 17", "Starbucks"],
    ["Starbucks 34th", "Starbucks"],
    ["24 hour Walgreens", "Walgreens"],
    ["Joe's Pizza 7 Carmine Street", "Joe's Pizza"],
    ["7 World Trade Center Starbucks", "Starbucks"],
    // The first part is "Pier 17", not "Pier 1" and then "7".
    ["Pier 17 Pier 1", "Pier 1"],
  ]) {
    assert.equal(isNearbyPlaceCandidateRelevant({ name }, query), true, `${query} is ${name}`);
  }
  // The name can still have a number that the request leaves out.
  assert.equal(isNearbyPlaceCandidateRelevant({ name: "7 World Trade Center" }, "World Trade Center"), true);
  // "Sixpoint" has no number, so its result doesn't change.
  assert.equal(isNearbyPlaceCandidateRelevant({ name: "Point" }, "Sixpoint"), true);
  // A place can still match by its door number.
  assert.equal(
    isNearbyPlaceCandidateRelevant({ name: "Hudson Yards", vicinity: "30 Hudson Yards" }, "30 Hudson Yards"),
    true
  );
});

test("selectNearbyPlaceCandidate chooses the nearest valid result", () => {
  const selected = selectNearbyPlaceCandidate(
    [
      {
        place_id: "farther",
        name: "FedEx Downtown",
        geometry: { location: { lat: 40.72, lng: -74.0 } },
      },
      {
        place_id: "near",
        name: "FedEx Midtown",
        geometry: { location: { lat: 40.759, lng: -73.984 } },
      },
    ],
    manhattan
  );

  assert.equal(selected?.place_id, "near");
  assert.ok((selected?.distanceMeters ?? Infinity) < 500);
});

test("selectNearbyPlaceCandidate rejects global and malformed results", () => {
  assert.equal(
    selectNearbyPlaceCandidate(
      [
        {
          place_id: "texas",
          name: "FedEx El Paso",
          geometry: { location: { lat: 31.7619, lng: -106.485 } },
        },
      ],
      manhattan
    ),
    null
  );
  assert.equal(
    selectNearbyPlaceCandidate([{ place_id: "missing-location" }], manhattan),
    null
  );
});

test("default place selection rejects results beyond the local boundary", () => {
  const sixKilometersNorth = {
    place_id: "outside-local-area",
    name: "FedEx outside local area",
    geometry: { location: { lat: 40.812, lng: -73.9855 } },
  };

  assert.equal(
    selectNearbyPlaceCandidate([sixKilometersNorth], manhattan),
    null
  );
});

test("chain lookups pick the nearest branch after merging both searches", () => {
  // Nearby Search returned only a far branch; Text Search found the one at the user.
  const nearby = [
    {
      place_id: "far",
      name: "McDonald's",
      geometry: { location: { lat: 40.7175, lng: -74.0105 } },
    },
  ];
  const text = [
    {
      place_id: "far",
      name: "McDonald's",
      geometry: { location: { lat: 40.7175, lng: -74.0105 } },
    },
    {
      place_id: "here",
      name: "McDonald's",
      formatted_address: "West St, New York",
      geometry: { location: { lat: 40.7148, lng: -74.0138 } },
    },
  ];
  const merged = mergeNearbyPlaceCandidates(nearby, text);
  assert.deepEqual(merged.map((c) => c.place_id), ["far", "here"]);

  const ranked = selectNearbyPlaceCandidates(
    merged.filter((c) => isNearbyPlaceCandidateRelevant(c, "McDonald's")),
    { lat: 40.71473, lng: -74.01396 }
  );
  assert.equal(ranked[0].place_id, "here");
  assert.ok(ranked[0].distanceMeters < 30);
  assert.match(describeNearbyPlaceCandidates(ranked), /^1\. McDonald's - West St, New York - \d+ m\n2\. McDonald's/);
});

test("permanently closed places are never selected", () => {
  const selected = selectNearbyPlaceCandidate(
    [
      {
        place_id: "closed",
        name: "FedEx Midtown",
        business_status: "CLOSED_PERMANENTLY",
        geometry: { location: { lat: 40.7581, lng: -73.9855 } },
      },
      {
        place_id: "open",
        name: "FedEx Downtown",
        business_status: "OPERATIONAL",
        geometry: { location: { lat: 40.759, lng: -73.984 } },
      },
    ],
    manhattan
  );
  assert.equal(selected?.place_id, "open");
  assert.equal(describeNearbyPlaceCandidates([]), "NO_RELEVANT_CANDIDATES");
});

test("local place ranking filters distant results before returning options", () => {
  const origin = { lat: 40.758, lng: -73.9855 };
  const local = {
    name: "Local store",
    geometry: { location: { lat: 40.759, lng: -73.9855 } },
  };
  const distant = {
    name: "Different-state result",
    geometry: { location: { lat: 41.2, lng: -74.5 } },
  };

  const ranked = selectNearbyPlaceCandidates(
    [distant, local],
    origin,
    MAX_LOCAL_PLACE_DISTANCE_METERS
  );

  assert.deepEqual(ranked.map((place) => place.name), ["Local store"]);
  assert.ok(nearbyPlaceDistanceMeters(origin, origin) < 1);
});

test("editDistance counts insertions, substitutions and adjacent swaps", () => {
  assert.equal(editDistance("fiterman", "fiterman"), 0);
  assert.equal(editDistance("fitterman", "fiterman"), 1);
  assert.equal(editDistance("sweetgreen", "sweetgren"), 1);
  assert.equal(editDistance("acb", "abc"), 1);
});

test("isNearbyPlaceCandidateRelevant tolerates spacing and small misspellings", () => {
  assert.equal(
    isNearbyPlaceCandidateRelevant({ name: "BMCC Fiterman Hall", types: ["university"] }, "Fitter man hall"),
    true
  );
  assert.equal(isNearbyPlaceCandidateRelevant({ name: "sweetgreen", types: ["restaurant"] }, "sweet green"), true);
  // Short queries never fuzzy-match a different brand.
  assert.equal(isNearbyPlaceCandidateRelevant({ name: "UPS", types: ["store"] }, "CVS"), false);
});

test("isNearbyPlaceCandidateRelevant never treats a different number as a misspelling", () => {
  for (const [query, name] of [
    ["Pier 25", "Pier 26"],
    ["25 St Staton", "125 St Station"],
    ["Pier 1 Gate 12", "Pier 11 Gate 2"],
  ]) {
    assert.equal(isNearbyPlaceCandidateRelevant({ name }, query), false, `${query} is not ${name}`);
  }
  // Spelling and spacing can still differ when the numbers are the same.
  assert.equal(isNearbyPlaceCandidateRelevant({ name: "Pier 25 Playground" }, "Pier 25 Playgroud"), true);
  assert.equal(isNearbyPlaceCandidateRelevant({ name: "9/11 Memorial & Museum" }, "911 Memorial"), true);
});

test("isNearbyPlaceCandidateRelevant accepts an acronym of the place name", () => {
  assert.equal(
    isNearbyPlaceCandidateRelevant(
      { name: "Borough of Manhattan Community College", types: ["university"] },
      "bmcc"
    ),
    true
  );
  assert.equal(
    isNearbyPlaceCandidateRelevant({ name: "Brooklyn Museum", types: ["museum"] }, "bmcc"),
    false
  );
});

test("isNearbyPlaceCandidateRelevant compares whole numbers, including one-digit numbers", () => {
  for (const [query, name] of [
    ["Pier 1", "Pier 17"],
    ["Pier 25", "Pier 2"],
    ["25th Street Station", "125th Street Station"],
    ["Terminal 4", "Terminal 5"],
    ["Terminal 4 Gate 1", "Terminal 4 Gate 12"],
    ["Terminal 4", "Grand Central Terminal"],
    ["7 World Trade Center", "One World Trade Center"],
    ["1", "One World Trade Center"],
  ]) {
    assert.equal(isNearbyPlaceCandidateRelevant({ name }, query), false, `${query} is not ${name}`);
  }
  // A one-digit number in the request can be a word in the name.
  for (const [query, name] of [
    ["5 Guys", "Five Guys"],
    ["1 World Trade Center", "One World Trade Center"],
    ["Terminal 4 JFK", "JFK Airport Terminal 4"],
    ["Pier 25", "Pier 25 Playground"],
    ["Pier 25 Playground", "Pier 25"],
    ["7-Eleven 34th Street", "7-Eleven"],
  ]) {
    assert.equal(isNearbyPlaceCandidateRelevant({ name }, query), true, `${query} is ${name}`);
  }
  // A one-digit number still can't match a door number.
  assert.equal(isNearbyPlaceCandidateRelevant({ name: "Cafe", vicinity: "4 Main St" }, "Terminal 4"), false);
});

test("mergeNearbyPlaceCandidates records every search that returned a place", () => {
  const merged = mergeNearbyPlaceCandidates(
    [{ place_id: "a", name: "Target", searchSources: ["nearby"] }],
    [
      { place_id: "a", name: "Target", searchSources: ["text"] },
      { place_id: "b", name: "Target Express", searchSources: ["text"] },
    ]
  );
  assert.deepEqual(merged.map((c) => c.searchSources), [["nearby", "text"], ["text"]]);
});

test("summarizePlaceCandidates logs kept and rejected results nearest first", () => {
  const summary = summarizePlaceCandidates(
    [
      {
        place_id: "far",
        name: "Shake Shack",
        vicinity: "Herald Square",
        types: ["restaurant", "food", "point_of_interest", "establishment", "extra"],
        searchSources: ["nearby"],
        geometry: { location: { lat: 40.75, lng: -73.988 } },
      },
      {
        place_id: "near",
        name: "Joe's Pizza",
        vicinity: "Broadway",
        searchSources: ["nearby", "text"],
        geometry: { location: { lat: 40.7581, lng: -73.9855 } },
      },
      { place_id: "no-location", name: "Shake Shack" },
    ],
    manhattan,
    "Shake Shack"
  );
  assert.deepEqual(
    summary.map((c) => [c.placeId, c.relevant, c.source]),
    [
      ["near", false, "nearby+text"],
      ["far", true, "nearby"],
    ]
  );
  assert.equal(summary[1].types.length, 4);
  assert.ok(summary[0].distanceMeters < summary[1].distanceMeters);
});

test("signTextMatchesPlaceName never joins numbers or matches part of one", () => {
  for (const [sign, name] of [
    ["PIER 25", "Pier 2"],
    ["PIER 25 OPEN 2PM", "Pier 2"],
    ["STUDIO 54", "Studio 5"],
    ["125TH STREET STATION", "25th Street Station"],
    ["PIER 2 5PM", "Pier 25"],
    ["OPEN 9-5 PIER 2 5:25PM", "Pier 25"],
    ["TERMINAL 4 5", "Terminal 45 JFK"],
    ["GATE 2A 5PM", "Gate 2-5"],
  ]) {
    assert.equal(signTextMatchesPlaceName(sign, name), false, `${sign} is not ${name}`);
  }
  // A right sign is rejected too when only one side joins its numbers.
  assert.equal(signTextMatchesPlaceName("9/11 MEMORIAL", "911 Memorial"), false);
  // Spelling and other spacing can still differ, and other numbers on the sign don't matter.
  for (const [sign, name] of [
    ["PEIR25", "Pier 25"],
    ["7ELEVN", "7-Eleven"],
    ["PIER 25 24 HOURS", "Pier 25"],
    ["9/11 MEMORIAL", "9/11 Memorial"],
    ["SWEET GREEN", "sweetgreen"],
  ]) {
    assert.equal(signTextMatchesPlaceName(sign, name), true, `${sign} names ${name}`);
  }
});

test("signTextMatchesPlaceName confirms only signs that name the destination", () => {
  assert.equal(signTextMatchesPlaceName("DUNKIN'\nOPEN 24 HOURS", "Dunkin'"), true);
  assert.equal(signTextMatchesPlaceName("AUNTIE ANNE'S | PRETZELS", "Auntie Anne's"), true);
  assert.equal(signTextMatchesPlaceName("citi\nATM", "Citi"), true);
  // Short names must be whole words, and a generic word cannot stand in.
  assert.equal(signTextMatchesPlaceName("CITIZENS BANK", "Citi"), false);
  assert.equal(signTextMatchesPlaceName("PIZZA", "Frank's Pizza"), false);
  assert.equal(signTextMatchesPlaceName("NO_TEXT", "Subway"), false);
});

test("signTextMatchesPlaceName never treats a different number as a misspelling", () => {
  for (const [sign, name] of [["PIER 26", "Pier 25"], ["STUDIO 55", "Studio 54"], ["PIER 2", "Pier 25"]]) {
    assert.equal(signTextMatchesPlaceName(sign, name), false, `${sign} is not ${name}`);
  }
  // Spelling can still differ, and other numbers on the sign don't matter.
  for (const [sign, name] of [
    ["FITTER MAN HALL", "Fiterman Hall"],
    ["PIER 25 PLAYGROUD", "Pier 25 Playground"],
    ["PEIR 25 24 HOURS", "Pier 25"],
    ["DUNKIN' OPEN 24 HOURS", "Dunkin'"],
    ["DUNKN' OPEN 24 HOURS", "Dunkin'"],
    ["DUNKN'\nOPEN 24 HOURS", "Dunkin'"],
  ]) {
    assert.equal(signTextMatchesPlaceName(sign, name), true, `${sign} names ${name}`);
  }
});

test("candidatesAtOtherAddresses drops listings at the same street address, ignoring case and punctuation", () => {
  const candidate = (placeId: string, address: string) =>
    ({ placeId, name: "Target", address, distanceMeters: 60, types: [], relevant: true, source: "nearby" });
  const candidates = [candidate("grocery", "255 greenwich st., New York"), candidate("soho", "600 Broadway, New York")];
  assert.deepEqual(candidatesAtOtherAddresses(candidates, "255 Greenwich St, New York").map((c) => c.placeId), ["soho"]);
  // Without an address to compare, every candidate may be another branch.
  assert.deepEqual(candidatesAtOtherAddresses(candidates, "").map((c) => c.placeId), ["grocery", "soho"]);
});

const hybridOrigin = { lat: 40.7, lng: -74 };
function hybridPlace(place_id: string, name: string, meters: number, vicinity = "255 Greenwich St", extra: object = {}) {
  return { place_id, name, vicinity, types: ["store"], geometry: { location: { lat: hybridOrigin.lat + meters / 6_371_000 * 180 / Math.PI, lng: hybridOrigin.lng } }, ...extra };
}

test("Last Meters rejects a name that leaves out the number", () => {
  for (const [query, name] of [
    ["7 World Trade Center", "World Trade Center"], ["7 World Trade Center lobby", "World Trade Center"],
    ["310 Bowery", "Bowery"], ["38-01 Broadway", "Broadway"], ["Terminal 4", "Terminal"], ["Studio 54", "Studio"],
    ["7-Eleven 34", "7-Eleven"], ["One World Trade Center", "World Trade Center"],
  ]) assert.deepEqual(lastMetersNameMatch({ name }, query), { category: "weak", relevant: false }, `${query} is not ${name}`);
  for (const number of ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]) {
    assert.equal(lastMetersNameMatch({ name: "Terminal" }, `Terminal ${number}`).relevant, false, number);
  }
  // A number with other words can say where the place is, such as Terminal 4.
  for (const [query, name] of [
    ["Shake Shack Terminal 4", "Shake Shack"], ["Terminal 4 Shake Shack", "Shake Shack"],
    ["Shake Shack Terminal Four", "Shake Shack"], ["Starbucks Pier 17", "Starbucks"], ["Starbucks 34th", "Starbucks"],
    ["24 hour Walgreens", "Walgreens"], ["7 World Trade Center Starbucks", "Starbucks"],
    // The first part is "Pier 17", not "Pier 1" and then "7".
    ["Pier 17 Pier 1", "Pier 1"],
  ]) assert.deepEqual(lastMetersNameMatch({ name }, query), { category: "partial", relevant: true }, `${query} is ${name}`);
  // The name can still have a number that the request leaves out.
  assert.deepEqual(lastMetersNameMatch({ name: "7 World Trade Center" }, "World Trade Center"), { category: "partial", relevant: true });
  // If Google returns only World Trade Center, nothing matches.
  assert.deepEqual(rankLastMetersDestinationCandidates([
    hybridPlace("no-number", "World Trade Center", 50),
  ], hybridOrigin, "7 World Trade Center"), []);
});

test("Last Meters name grades distinguish exact, strong, subsidiary and irrelevant evidence", () => {
  for (const [query, name, category] of [
    ["Target", "Target", "exact"], ["Natura Bissé", "Natura Bisse", "exact"],
    ["Sweet Green", "Sweetgreen", "strong"], ["Target", "Target Inc.", "strong"],
    ["BMCC", "Borough of Manhattan Community College", "strong"],
    ["Barnes and Noble", "Barnes & Noble", "exact"], ["Ben & Jerry's", "Ben and Jerry's", "exact"], ["H and M", "H&M Kids", "partial"],
    ["Target", "Target Mobile", "partial"], ["Fitter man hall", "BMCC Fiterman Hall", "partial"],
  ] as const) assert.deepEqual(lastMetersNameMatch({ name }, query), { category, relevant: true });
  for (const [query, name] of [["Citi", "Citizens Bank"], ["CVS", "UPS"], ["Target", "Other Store"]]) {
    assert.deepEqual(lastMetersNameMatch({ name }, query), { category: "weak", relevant: false });
  }
  assert.deepEqual(lastMetersNameMatch({ name: "CVS", types: ["pharmacy"] }, "pharmacy"), { category: "weak", relevant: true });
});

test("Last Meters never treats a different number in a name as a typo", () => {
  for (const [query, name] of [["Pier 25", "Pier 26"], ["PS 234", "PS 284"], ["Terminal 4 Entrance", "Terminal 5 Entrance"]]) {
    assert.deepEqual(lastMetersNameMatch({ name }, query), { category: "weak", relevant: false }, `${query} is not ${name}`);
  }
  // Spelling can still differ when the number is the same.
  assert.deepEqual(lastMetersNameMatch({ name: "Pier 25 Playground" }, "Pier 25 Playgroud"), { category: "strong", relevant: true });
});

test("Last Meters exact business wins over nearer subsidiaries without merging their IDs", () => {
  const ranked = rankLastMetersDestinationCandidates([
    hybridPlace("mobile", "Target Mobile", 15), hybridPlace("grocery", "Target Grocery", 18), hybridPlace("main", "Target", 25),
  ], hybridOrigin, "Target");
  assert.deepEqual(ranked.map(candidate => candidate.place_id), ["main", "mobile", "grocery"]);
  assert.equal(rankLastMetersDestinationCandidates(ranked, hybridOrigin, "Target Mobile")[0].place_id, "mobile");
});

test("Last Meters matches a one-digit number in the request with the same number as a word in the name", () => {
  for (const [query, name, category] of [
    ["5 Guys", "Five Guys", "strong"], ["1 World Trade Center", "One World Trade Center", "strong"],
    ["1 World Observatory", "One World Observatory", "strong"], ["2 Bros Pizza", "Two Bros Pizza", "strong"],
    ["4 Seasons Hotel", "Four Seasons Hotel New York Downtown", "partial"],
    ["5 Guys Terminal 4", "Five Guys Terminal 4", "strong"], ["5 Guys Terminal Four", "Five Guys Terminal Four", "strong"],
  ] as const) assert.deepEqual(lastMetersNameMatch({ name }, query), { category, relevant: true }, `${query} is ${name}`);
  const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
  words.forEach((word, number) => words.forEach((_, digit) => {
    assert.equal(lastMetersNameMatch({ name: `Pier ${word}` }, `Pier ${digit}`).relevant, digit === number, `Pier ${digit} and Pier ${word}`);
  }));
  // The rest must be the same words in the same order, with nothing left out. A number alone is not enough.
  for (const [query, name] of [
    ["7 World Trade Center", "One World Trade Center"], ["2 Boots Pizza", "Two Bros Pizza"], ["1 World", "One Worldwide Plaza"],
    ["Cafe 1", "Capital One Café"], ["1 World Trade Center", "One World"], ["1", "One World Trade Center"],
  ]) assert.deepEqual(lastMetersNameMatch({ name }, query), { category: "weak", relevant: false }, `${query} is not ${name}`);
  // A nearer place without the number doesn't match.
  const ranked = rankLastMetersDestinationCandidates([
    hybridPlace("no-number", "World Trade Center", 50), hybridPlace("right", "One World Trade Center", 120),
  ], hybridOrigin, "1 World Trade Center");
  assert.deepEqual(ranked.map(candidate => candidate.place_id), ["right"]);
});

test("Last Meters orders comparable names by distance and keeps separate same-address identities", () => {
  const ranked = rankLastMetersDestinationCandidates([hybridPlace("far", "Target", 50), hybridPlace("near", "Target", 25)], hybridOrigin, "Target");
  assert.deepEqual(ranked.map(candidate => candidate.place_id), ["near", "far"]);
});

test("Last Meters parses business addresses and preserves numeric business names", () => {
  assert.deepEqual(splitLastMetersDestinationQuery("Target at 255 Greenwich St"), { name: "Target", address: "255 Greenwich St" });
  assert.deepEqual(splitLastMetersDestinationQuery("Target, 255 Greenwich St"), { name: "Target", address: "255 Greenwich St" });
  assert.deepEqual(splitLastMetersDestinationQuery("38 Warren St"), { name: "", address: "38 Warren St" });
  assert.deepEqual(splitLastMetersDestinationQuery("7-Eleven"), { name: "7-Eleven", address: "" });
  assert.deepEqual(splitLastMetersDestinationQuery("Studio 54"), { name: "Studio 54", address: "" });
});

test("Last Meters explicit address rejects a nearer wrong branch and an unrelated business at the right address", () => {
  const ranked = rankLastMetersDestinationCandidates([
    hybridPlace("wrong", "Target", 10, "600 Broadway"), hybridPlace("unrelated", "Other Store", 5),
    hybridPlace("right", "Target", 60),
  ], hybridOrigin, "Target, 255 Greenwich Street");
  assert.deepEqual(ranked.map(candidate => candidate.place_id), ["right"]);
});

test("Last Meters matches a named street anywhere in the address, and an area never rules a place out", () => {
  const rank = (query: string, ...places: ReturnType<typeof hybridPlace>[]) =>
    rankLastMetersDestinationCandidates(places, hybridOrigin, query).map(candidate => candidate.place_id);
  const seventh = hybridPlace("seventh", "Starbucks", 20, "200 7th Ave, New York");
  const eighth = hybridPlace("eighth", "Starbucks", 60, "250 8th Avenue, New York");
  for (const query of ["Starbucks 8th Avenue", "Starbucks on 8th Ave", "Starbucks, 8th Avenue"]) {
    assert.deepEqual(rank(query, seventh, eighth), ["eighth"], query);
    assert.deepEqual(rank(query, seventh), [], `${query} never selects a branch on another street`);
  }
  for (const query of ["Target, Tribeca", "Target, New York, NY"]) {
    assert.deepEqual(rank(query, hybridPlace("main", "Target", 25)), ["main"], query);
  }
  // Without a business name, only a full address can pick a place.
  for (const query of ["14th Street", ", Tribeca"]) assert.deepEqual(rank(query, hybridPlace("any", "Target", 25, "10 14th St")), [], query);
});

test("Last Meters does not discard an explicit unit number", () => {
  const ranked = rankLastMetersDestinationCandidates([
    hybridPlace("unit1", "Target", 10, "255 Greenwich St Suite 1"),
    hybridPlace("unit2", "Target", 60, "255 Greenwich St #2"),
  ], hybridOrigin, "Target, 255 Greenwich Street Unit 2");
  assert.deepEqual(ranked.map(candidate => candidate.place_id), ["unit2"]);
});

test("Last Meters matches spoken street words to Google's short forms", () => {
  for (const [query, vicinity] of [
    ["Macy's, 151 West 34th Street", "151 W 34th St, New York"],
    ["Macy's, 767 Fifth Avenue", "767 5th Ave, New York"],
    ["20 East Second Street", "20 E 2nd St, New York"],
    ["Macy's, 40 Saint Marks Place", "40 St. Marks Pl, New York"],
  ]) {
    const ranked = rankLastMetersDestinationCandidates([hybridPlace("right", "Macy's", 30, vicinity)], hybridOrigin, query);
    assert.deepEqual(ranked.map(candidate => candidate.place_id), ["right"], query);
  }
});

test("Last Meters keeps the 500 m filter local and rejects closed, invalid and missing-ID candidates", () => {
  const outside = hybridPlace("outside", "Target", 501);
  const candidates = [outside, hybridPlace("closed", "Target", 5, undefined, { business_status: "CLOSED_PERMANENTLY" }),
    hybridPlace("invalid", "Target", 1, undefined, { geometry: { location: { lat: 120, lng: -74 } } }),
    hybridPlace("missing", "Target", 2, undefined, { place_id: undefined }),
    hybridPlace("inside", "Target", 499.9)];
  assert.deepEqual(rankLastMetersDestinationCandidates(candidates, hybridOrigin, "Target").map(candidate => candidate.place_id), ["inside"]);
  assert.equal(rankLastMetersDestinationCandidates([outside], hybridOrigin, "Target").length, 0);
  assert.equal(selectNearbyPlaceCandidates([outside], hybridOrigin)[0].place_id, "outside", "public distance selection retains 5 km behavior");
  assert.equal(MAX_LOCAL_PLACE_DISTANCE_METERS, 5000);
});

test("Last Meters ambiguity uses comparable names, explicit address and the existing GPS band", () => {
  const selected = { placeId: "main", placeName: "Target", placeAddress: "255 Greenwich St", distanceMeters: 50, types: ["store"] };
  const log = (placeId: string, name: string, address: string, distanceMeters: number) => ({ placeId, name, address, distanceMeters, types: ["store"], relevant: true, source: "nearby" });
  const candidates = [log("same", "Target", "255 Greenwich Street", 51), log("mobile", "Target Mobile", "600 Broadway", 15), log("other", "Target", "600 Broadway", 80)];
  assert.deepEqual(ambiguousLastMetersBranches(candidates, selected, "Target", 5), []);
  assert.deepEqual(ambiguousLastMetersBranches(candidates, selected, "Target", 40).map(candidate => candidate.placeId), ["other"]);
  assert.deepEqual(ambiguousLastMetersBranches(candidates, selected, "Target, 255 Greenwich St", 40), []);
  assert.deepEqual(ambiguousLastMetersBranches([log("unknown-address", "Target", "", 51)], selected, "Target").map(candidate => candidate.placeId), ["unknown-address"]);
  assert.deepEqual(ambiguousLastMetersBranches([log("outside", "Target", "800 Broadway", 501)], selected, "Target", 1000), []);
});
