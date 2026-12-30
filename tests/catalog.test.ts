import assert from "node:assert/strict";
import test from "node:test";
import { readCatalog } from "../scripts/catalog.ts";
import { playlist, playlistTitle, presets, publicURL, published, stationSchema } from "../src/lib/catalog.ts";
import { countryFlag } from "../src/lib/flag.ts";
import { fold } from "../src/lib/text.ts";

const [{ station, stream }] = readCatalog();
test("only public addresses and clean metadata", () => {
  for (const bad of [
    "file:///tmp/x",
    "http://localhost/",
    "https://127.1/",
    "http://100.64.0.1",
    "https://[::1]",
    "http://[::ffff:127.0.0.1]",
    "https://[fd00::1]",
    "https://169.254.169.254",
    "http://10.2.3.4",
    "https://a:b@radio.fm",
    "https://example.org/a\n#EXTINF:",
    "http://radio.fm/\u0000",
  ]) {
    assert.equal(publicURL(bad), false, bad);
  }
  for (const change of [
    { name: "Bad\nname" },
    { genres: ["Jazz", "Jazz"] },
    { genres: ["Pop|Rock"] },
    { streams: [{ ...stream, sampleRate: 44.1 }] },
    { streams: [{ ...stream, bitrate: { mode: "measured", kbps: 400 } }] },
    { streams: [{ ...stream, status: "archived" }] },
  ]) {
    assert.equal(stationSchema.safeParse({ ...station, ...change }).success, false);
  }
});
test("reject unknown containers, contradictory redirects and future dates", () => {
  const valid = (change: object) =>
    stationSchema.safeParse({ ...station, streams: [{ ...stream, redirectsToHttp: undefined, ...change }] })
      .success;
  const verified = (days: number) => ({
    ...stream.source,
    verified: new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10),
  });
  assert(valid({ container: "Ogg" }));
  assert(!valid({ container: "OGG" }));
  assert(valid({ url: "https://radio.example.org/live", redirectsToHttp: true }));
  assert(!valid({ url: "http://radio.example.org/live", redirectsToHttp: true }));
  assert(valid({ source: verified(0) }));
  assert(!valid({ source: verified(30) }));
});
test("bits in use only belong to streams of more than 16 bits and never exceed their format", () => {
  const { bitsUsed: _, ...plain } = stream;
  const valid = (bitDepth: number, bits: number, date = "2026-12-30") =>
    stationSchema.safeParse({ ...station, streams: [{ ...plain, bitDepth, bitsUsed: { bits, date } }] })
      .success;
  assert(valid(24, 24));
  assert(valid(24, 10));
  assert(valid(32, 24));
  assert(!valid(24, 25));
  assert(!valid(24, 0));
  assert(!valid(24, 16, "2999-01-01"));
  assert(!valid(16, 16));
});
test("reject duplicates and hide archived variants", () => {
  assert.throws(() => published([station, station]), /Duplicate stream ID/);
  assert.throws(
    () => published([station, { ...station, streams: [{ ...stream, id: "other" }] }]),
    /Duplicate stream URL/,
  );
  const other = { ...stream, id: "other", url: "https://radio.example.org/other" };
  assert.throws(
    () => published([station, { ...station, streams: [other] }]),
    /Two stations are called .+ Add a city/,
  );
  assert.equal(published([{ ...station, streams: [stream, other] }]).length, 2);
  const archived = stationSchema.parse({
    ...station,
    streams: [{ ...stream, status: "archived", archive: { date: "2026-12-01", reason: "gone" } }],
  });
  assert.deepEqual(published([archived]), []);
});
test("one genre, language or network cannot appear under two spellings", () => {
  const other = { ...stream, id: "other", url: "https://radio.example.org/other" };
  const both = (first: object, second: object) => () =>
    published([
      { ...station, genres: [], languages: [], network: undefined, streams: [stream], ...first },
      {
        ...station,
        genres: [],
        languages: [],
        network: undefined,
        name: "Other",
        streams: [other],
        ...second,
      },
    ]);
  assert.throws(both({ genres: ["Hip-Hop"] }, { genres: ["hip hop"] }), /genres: Hip-Hop or hip hop/);
  assert.throws(both({ genres: ["Drum & Bass"] }, { genres: ["Drum and Bass"] }), /one spelling/);
  assert.throws(
    both({ network: "RadioTEDU" }, { network: "Radio Tedu" }),
    /network: RadioTEDU or Radio Tedu/,
  );
  assert.equal(both({ genres: ["Rock"], network: "Jazz" }, { genres: ["Hard Rock", "JAZZ"] })().length, 2);
});
test("import distribution and exact preset boundaries", () => {
  const sample = (
    [
      [16, 44100, 17],
      [16, 48000, 7],
      [16, 192000, 1],
      [24, 48000, 11],
      [24, 96000, 4],
      [24, 192000, 4],
    ] as const
  ).flatMap(([bitDepth, sampleRate, n]) =>
    Array.from({ length: n }, () => ({ ...stream, bitDepth, sampleRate })),
  );
  assert.deepEqual(
    presets.map((p) => sample.filter(p.matches).length),
    [44, 19, 8],
  );
  assert(!presets[2].matches({ ...stream, bitDepth: 24, sampleRate: 176400 }));
  assert.match(
    playlist([
      { station: { ...station, name: "München" }, stream: { ...stream, restriction: "Germany only" } },
    ]),
    /^#EXTM3U\r\n#EXTINF:-1,München \(Germany only\)/,
  );
  // Players must not take part of the name for an artist.
  assert.match(
    playlist([
      {
        station: { ...station, name: "GGRN - Global Radio" },
        stream: { ...stream, restriction: "Germany, Austria" },
      },
    ]),
    /#EXTINF:-1,GGRN: Global Radio \(Germany; Austria\) \[/,
  );
});

test("playlist titles name the country and genres in a form that players keep whole", () => {
  const title = (change: object) =>
    playlistTitle({
      station: { ...station, name: "Radio", ...change },
      stream: { ...stream, codec: "FLAC", bitDepth: 24, sampleRate: 44100 },
    });
  assert.equal(
    title({ country: "GR", genres: ["Folk", "Drum & Bass"] }),
    "Radio [Greece | Folk/Drum & Bass | FLAC 24-bit / 44.1 kHz]",
  );
  assert.equal(title({ country: null, genres: ["Folk"] }), "Radio [Folk | FLAC 24-bit / 44.1 kHz]");
  assert.equal(title({ country: null, genres: [] }), "Radio [FLAC 24-bit / 44.1 kHz]");
  // Intl calls this country "Congo - Kinshasa".
  assert.equal(
    title({ country: "CD", genres: ["Soul, Funk"] }),
    "Radio [Congo: Kinshasa | Soul; Funk | FLAC 24-bit / 44.1 kHz]",
  );
  for (const entry of readCatalog()) assert.doesNotMatch(playlistTitle(entry), /,| - /);
});

test("publication links reject credential parameters without disclosing their values", () => {
  for (const key of [
    ...["ToKeN", "X-Amz-Signature", "X-Amz-Credential", "api_Key", "access_key", "access%5Ftoken"],
    ...["password", "pwd", "auth", "wmsAuthSign", "sig", "session_id"],
  ]) {
    const url = `https://radio.example.org/live?station=2&${key}=synthetic-value`;
    assert(publicURL(url), "temporary redirect URLs remain eligible for destination checks");
    const result = stationSchema.safeParse({
      ...station,
      website: url,
      streams: [{ ...stream, url, bitrate: { mode: "typical", kbps: 900, source: url } }],
    });
    assert(!result.success);
    assert.deepEqual(
      result.error.issues.map((i) => i.path.join(".")),
      ["website", "streams.0.url", "streams.0.bitrate.source"],
    );
    assert.doesNotMatch(result.error.message, /synthetic-value/);
  }
  for (const url of [
    "https://radio.example.org/live",
    "https://radio.example.org/?station=2&author=dj&format=flac",
  ]) {
    stationSchema.parse({
      ...station,
      website: url,
      streams: [{ ...stream, url, bitrate: { mode: "typical", kbps: 900, source: url } }],
    });
  }
});

test("country validation is independent of SVG availability", () => {
  for (const country of ["GB", "NL", null]) stationSchema.parse({ ...station, country });
  for (const country of ["UK", "ZZ", "nl"]) assert(!stationSchema.safeParse({ ...station, country }).success);
  assert.match(countryFlag("GB") ?? "", /<svg/);
  assert.equal(countryFlag("GB", "tests/fixtures"), null);
  assert.equal(countryFlag(null), null);
});

test("search text ignores accents, apostrophes, hyphens and letters without a decomposition", () => {
  for (const [typed, name] of [
    ["frequence 3", "Fréquence 3"],
    ["La Pop’ulaire", "La Pop'ulaire"],
    ["la populaire", "La Pop'ulaire"],
    ["radio lodz", "Radio Łódź"],
    ["tromso grossstadt", "Tromsø Großstadt"],
    ["hiphop", "Hip-Hop"],
    ["drum and bass", "Drum & Bass"],
  ])
    assert.equal(fold(typed), fold(name));
});
