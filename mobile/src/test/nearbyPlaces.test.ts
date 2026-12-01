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

test("signTextMatchesPlaceName confirms only signs that name the destination", () => {
  assert.equal(signTextMatchesPlaceName("DUNKIN'\nOPEN 24 HOURS", "Dunkin'"), true);
  assert.equal(signTextMatchesPlaceName("AUNTIE ANNE'S | PRETZELS", "Auntie Anne's"), true);
  assert.equal(signTextMatchesPlaceName("citi\nATM", "Citi"), true);
  // Short names must be whole words, and a generic word cannot stand in.
  assert.equal(signTextMatchesPlaceName("CITIZENS BANK", "Citi"), false);
  assert.equal(signTextMatchesPlaceName("PIZZA", "Frank's Pizza"), false);
  assert.equal(signTextMatchesPlaceName("NO_TEXT", "Subway"), false);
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

test("Last Meters name grades distinguish exact, strong, subsidiary and irrelevant evidence", () => {
  for (const [query, name, category] of [
    ["Target", "Target", "exact"], ["Natura Bissé", "Natura Bisse", "exact"],
    ["Sweet Green", "Sweetgreen", "strong"], ["Target", "Target Inc.", "strong"],
    ["BMCC", "Borough of Manhattan Community College", "strong"],
    ["Target", "Target Mobile", "partial"], ["Fitter man hall", "BMCC Fiterman Hall", "partial"],
  ] as const) assert.deepEqual(lastMetersNameMatch({ name }, query), { category, relevant: true });
  for (const [query, name] of [["Citi", "Citizens Bank"], ["CVS", "UPS"], ["Target", "Other Store"]]) {
    assert.deepEqual(lastMetersNameMatch({ name }, query), { category: "weak", relevant: false });
  }
  assert.deepEqual(lastMetersNameMatch({ name: "CVS", types: ["pharmacy"] }, "pharmacy"), { category: "weak", relevant: true });
});

test("Last Meters exact business wins over nearer subsidiaries without merging their IDs", () => {
  const ranked = rankLastMetersDestinationCandidates([
    hybridPlace("mobile", "Target Mobile", 15), hybridPlace("grocery", "Target Grocery", 18), hybridPlace("main", "Target", 25),
  ], hybridOrigin, "Target");
  assert.deepEqual(ranked.map(candidate => candidate.place_id), ["main", "mobile", "grocery"]);
  assert.equal(rankLastMetersDestinationCandidates(ranked, hybridOrigin, "Target Mobile")[0].place_id, "mobile");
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

/** Ranks listed places, nearest first, and returns the eligible ones as "name: address". */
function rankListed(query: string, ...places: (readonly [name: string, address: string])[]) {
  return rankLastMetersDestinationCandidates(
    places.map(([name, address], index) => hybridPlace(`${name}: ${address}`, name, 30 + index, address)), hybridOrigin, query,
  ).map(candidate => candidate.place_id);
}

test("Last Meters checks an address or street before the comma when an area follows it", () => {
  for (const [query, name, wrong, right] of [
    ["Target at 255 Greenwich St, New York", "Target", "600 Broadway, New York", "255 Greenwich St, New York"],
    ["Target 255 Greenwich Street, New York", "Target", "257 Greenwich St, New York", "255 Greenwich St, New York"],
    ["Starbucks at 125 Chambers St, New York", "Starbucks Coffee Company", "195 Broadway, New York", "125 Chambers St, New York"],
    ["Target at 10 Union Square E, New York", "Target", "600 Broadway, New York", "10 Union Square E, New York"],
    ["Target at 255 Greenwich St, Suite 2", "Target", "255 Greenwich St Suite 1", "255 Greenwich St #2"],
    ["Starbucks 8th Avenue, New York", "Starbucks", "200 7th Ave, New York", "250 8th Ave, New York"],
    ["Starbucks on 8th Avenue, New York", "Starbucks", "200 7th Ave, New York", "250 8th Ave, New York"],
    ["Starbucks on Nassau Street, New York", "Starbucks", "195 Broadway, New York", "80 Nassau St, New York"],
    ["Starbucks Nassau Street, New York", "Starbucks", "195 Broadway, New York", "80 Nassau St, New York"],
    ["Starbucks near Broadway on 8th Avenue, New York", "Starbucks", "200 7th Ave, New York", "250 8th Ave, New York"],
    ["Pod 51 Hotel at 230 E 51st St, New York", "Pod 51 Hotel", "51 Hotel St, New York", "230 E 51st St, New York"],
  ] as const) {
    assert.deepEqual(rankListed(query, [name, wrong], [name, right]), [`${name}: ${right}`], query);
    assert.deepEqual(rankListed(query, [name, wrong]), [], `${query} never selects a place somewhere else`);
  }
  // If the listed address doesn't have the whole address, Last Meters can't verify it. A street's own station isn't the store.
  for (const [query, ...places] of [
    ["Target at 255 Greenwich St, Tribeca", ["Target", "600 Broadway"], ["Target", "255 Greenwich St, New York"]],
    ["Target 255 Greenwich Street, NY", ["Target", "600 Broadway"], ["Target", "255 Greenwich St, New York"]],
    ["Starbucks on 8th Avenue, Brooklyn", ["Starbucks", "250 8th Ave, New York"]],
    ["Starbucks on Nassau, New York", ["Starbucks", "195 Broadway"]], ["310 Bowery, NoHo", ["Bowery", "Bowery"]],
    ["Starbucks on Chambers Street, New York", ["Chambers Street", "Chambers St"], ["Starbucks", "195 Broadway"]],
    ["Broadway Starbucks, New York", ["Broadway", "Broadway"], ["Starbucks", "80 Nassau St"]], ["Broadway Starbucks, New York", ["Broadway", "Broadway"]],
    ["Nassau Street Starbucks, New York", ["Nassau", "Nassau St"]],
  ] as const) assert.deepEqual(rankListed(query, ...places), [], query);
  // Numbers and street words in the listed name aren't an address. Neither is an area, a floor or a place it's near.
  for (const [query, name] of [
    ["Pod 51 Hotel, Midtown", "Pod 51 Hotel"], ["Pod 51 Hotel near Broadway, Midtown", "Pod 51 Hotel"], ["AMC 34th Street 14, Midtown", "AMC 34th Street 14"],
    ["Saks Fifth Avenue, Midtown", "Saks Fifth Avenue"], ["Museum at Eldridge Street, Chinatown", "Museum at Eldridge Street"],
    ["Studio 54 Lobby, Midtown", "Studio 54"], ["Bowery Hotel at Grand Central, Midtown", "Bowery Hotel"], ["Broadway Station, Astoria", "Broadway"],
    ["Target Tribeca, New York", "Target"], ["Shake Shack Terminal 4, Queens", "Shake Shack"],
    ["Fiterman Hall 2nd Floor, Tribeca", "Fiterman Hall"], ["Starbucks on Roosevelt Island, New York", "Starbucks"],
    ["Starbucks near Nassau Street, New York", "Starbucks"],
  ] as const) assert.deepEqual(rankListed(query, [name, "1 Test St"]), [`${name}: 1 Test St`], query);
  // An address after the comma still decides.
  assert.deepEqual(rankListed("Target on Broadway, 255 Greenwich St", ["Target", "600 Broadway"], ["Target", "255 Greenwich St"]), ["Target: 255 Greenwich St"]);
  assert.deepEqual(rankListed("Hotel 50 Bowery, 50 Bowery", ["Hotel 50 Bowery", "50 Bowery"]), ["Hotel 50 Bowery: 50 Bowery"]);
});

test("Last Meters doesn't mistake a street or address for an area", () => {
  for (const [query, name, wrong, right] of [
    ["Target, Monroe Court", "Target", "10 Main St", "12 Monroe Ct"], ["Starbucks Monroe Court, New York", "Starbucks", "10 Main St", "12 Monroe Ct, New York"],
    ["Starbucks, Park Row", "Starbucks", "195 Broadway", "38 Park Row"], ["Starbucks, Grand Concourse", "Starbucks", "200 E 161st St", "900 Grand Concourse"],
    ["Starbucks, River Terrace", "Starbucks", "225 Liberty St", "1 River Terrace"], ["Starbucks, Union Square West", "Starbucks", "10 Union Square E", "29 Union Square West"],
    ["Target, at 10 Union Square E", "Target", "600 Broadway", "10 Union Square E"], ["Target, 10 Union Square E, New York", "Target", "600 Broadway", "10 Union Square E, New York"],
    ["Starbucks, on Nassau", "Starbucks", "195 Broadway", "80 Nassau St"], ["Starbucks, on 8th Avenue", "Starbucks", "200 7th Ave", "250 8th Avenue"],
  ] as const) {
    assert.deepEqual(rankListed(query, [name, wrong], [name, right]), [`${name}: ${right}`], query);
    assert.deepEqual(rankListed(query, [name, wrong]), [], `${query} never selects a place somewhere else`);
  }
  for (const query of ["Target, Union Square, 10 Union Square E", "Target, 34th", "Target, W 34th", "Target, One Penn Plaza", "Target at One Penn Plaza, New York",
    "Target, Chambers and Greenwich", "Target, Chambers & Greenwich", "Target, Kings Highway", "Target, Theatre Alley", "Target, Peck Slip"]) {
    assert.deepEqual(rankListed(query, ["Target", "600 Broadway"]), [], query);
  }
  assert.deepEqual(rankListed("Union Square East Starbucks, New York", ["Union Square", "1 Union Square East"]), []);
  // These are areas or places in a building, even with a number, or a word that can be part of a street name.
  for (const area of ["Court Square", "Long Island City, Court Square", "Windsor Terrace", "Prospect Park South", "Food Court", "Dining Concourse, Grand Central",
    "Midtown East", "Pier 17", "Terminal 4, JFK Airport", "2nd Floor", "Room 305", "New York, NY 10007", "Two Bridges", "Roosevelt Island"]) {
    assert.deepEqual(rankListed(`Target, ${area}`, ["Target", "1 Test St"]), ["Target: 1 Test St"], area);
  }
});

test("Last Meters matches only a whole street name", () => {
  for (const [query, wrong, right] of [
    ["Deli, Broadway", "125 W Broadway, New York", "195 Broadway, New York"], ["Deli, Broadway, New York", "50 East Broadway, New York", "195 Broadway, New York"],
    ["Deli on Broadway, New York", "125 West Broadway, New York", "195 Broadway, New York"], ["Deli, Park Avenue", "400 Park Ave S, New York", "3 Park Ave, New York"],
    ["Deli, 7th Avenue", "69 7th Ave South, New York", "200 7th Ave, New York"],
    ["Deli, Park Avenue South", "3 Park Ave, New York", "400 Park Ave South, New York"], ["Deli, West Street", "20 Little West St, New York", "200 West St, New York"],
    ["Deli, William Street", "10 S William St, New York", "84 William St, New York"], ["Deli, 12th Street", "10 Little W 12th St, New York", "300 W 12th St, New York"],
    // The direction before a numbered street belongs to the address.
    ["Deli West 34th Street", "20 East 34th St, New York", "100 West 34th St, New York"], ["Deli on E 3rd Street, New York", "200 W 3rd St, New York", "150 E 3rd St, New York"],
  ] as const) {
    assert.deepEqual(rankListed(query, ["Deli", wrong], ["Deli", right]), [`Deli: ${right}`], query);
    assert.deepEqual(rankListed(query, ["Deli", wrong]), [], `${query} never selects a place on another street`);
  }
  // People often leave out East or West on numbered streets and Houston Street. Other words can come before the door number or after the street.
  for (const [query, address] of [
    ["Deli, 34th Street", "100 W 34th St, New York"], ["Deli, Houston Street", "10 East Houston St, New York"], ["Deli, West Broadway", "125 West Broadway, New York"],
    ["Deli, Astoria Boulevard", "100-01 Astoria Blvd, East Elmhurst"], ["Deli, 9th Avenue", "Chelsea Market, 75 9th Ave, New York"],
    ["Deli, 8th Avenue", "8th Avenue, New York"], ["Deli, Carmine Street", "7A Carmine St #2, New York"], ["Deli 8th Avenue New York", "250 8th Avenue, New York"],
  ] as const) assert.deepEqual(rankListed(query, ["Deli", address]), [`Deli: ${address}`], query);
  // A door number must match from its first digit.
  assert.deepEqual(rankListed("Deli, 5 Greenwich St", ["Deli", "255 Greenwich St"]), []);
  assert.deepEqual(splitLastMetersDestinationQuery("Deli at 100 West 34th Street"), { name: "Deli", address: "100 West 34th Street" });
});

test("Last Meters does not discard an explicit unit number", () => {
  const ranked = rankLastMetersDestinationCandidates([
    hybridPlace("unit1", "Target", 10, "255 Greenwich St Suite 1"),
    hybridPlace("unit2", "Target", 60, "255 Greenwich St #2"),
  ], hybridOrigin, "Target, 255 Greenwich Street Unit 2");
  assert.deepEqual(ranked.map(candidate => candidate.place_id), ["unit2"]);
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
