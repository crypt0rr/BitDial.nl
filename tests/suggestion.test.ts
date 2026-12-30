import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import test from "node:test";
import { readCatalog } from "../scripts/catalog.ts";
import { probe, type Result } from "../scripts/monitor.ts";
import { stationEdit, suggest } from "../scripts/suggestion.ts";
import type { Station, Stream } from "../src/lib/catalog.ts";

const url = "https://radio.example.org:8000/Mix.flac";
const fields = [
  ...readFileSync(".github/ISSUE_TEMPLATE/stream.yml", "utf8").matchAll(/^ +label: (.*)$/gm),
].map((m) => m[1]);
function form(
  name = "Écho FM",
  address = url,
  replaces = "_No response_",
  metadata: Record<string, string> = {},
) {
  const values: Record<string, string> = {
    "Station name": name,
    "Stream URL": address,
    "Replaces stream ID": replaces,
    ...metadata,
    "Additional details": "Editorial details do not belong in the generated file.",
  };
  return fields.map((label) => `### ${label}\n\n${values[label] ?? "_No response_"}`).join("\n\n");
}
const stream: Stream = {
  ...readCatalog()[0].stream,
  id: "original",
  url: "https://radio.example.org/old",
  restriction: "Germany only",
  redirectsToHttp: true,
  bitrate: { mode: "typical", kbps: 1000, source: "https://radio.example.org" },
};
const other = { ...stream, id: "other", url: "https://radio.example.org/other" };
const station: Station = {
  name: "Original",
  country: "DE",
  website: null,
  languages: ["German"],
  genres: ["Jazz"],
  streams: [stream, other],
};
const path = "src/data/stations/stable-name.json";
const files = new Map([[station, path]]);
const audio = { rms: -18.4, peak: -2.1, silenceMs: 300 };
const format = { codec: "FLAC", container: "Ogg", channels: 2, sampleRate: 96000, bitDepth: 24 } as const;

test("successful suggestions show detected audio in a GitHub table and explain review", async () => {
  const { message } = await suggest(form(), files, async () => ({
    outcome: "ok",
    audio,
    verified: "2026-12-28",
    format: { ...format, sampleRate: 44100, bitDepth: 16 },
  }));
  assert.match(message, /Stream check passed.*2026-12-28/);
  assert.ok(
    message.includes(
      [
        "",
        "",
        "| Audio specification | Detected value |",
        "| --- | --- |",
        "| Format | Ogg FLAC |",
        "| Bit depth | 16-bit |",
        "| Sample rate | 44.1 kHz |",
        "| Channels | 2 (stereo) |",
        "| Audio decoding | 20 seconds decoded |",
        "| Audio signal | Detected |",
        "| Average (RMS) | -18.4 dBFS |",
        "| Peak | -2.1 dBFS |",
        "| Longest silence | 0.300 s |",
        "",
        "**Playlists after merge:** All lossless.",
      ].join("\n"),
    ),
  );
  assert.match(message, /maintainer will review/);
  assert.doesNotMatch(message, /radio.example.org|Connection warning|Removed from/);
});

test("new station from form fields uses the FLAC header and flags HTTP redirects", async () => {
  const header = Buffer.alloc(42);
  header.write("fLaC");
  header[7] = 34;
  header.writeUInt32BE(0x1770037f, 18);
  const proposal = await suggest(form().replaceAll("\n", "\r\n"), files, (s) =>
    probe(s, async (address) => {
      const redirect = address.protocol === "https:";
      return Object.assign(Readable.from(redirect ? [] : [header], { objectMode: false }), {
        statusCode: redirect ? 302 : 200,
        headers: redirect ? { location: "http://radio.example.org/live" } : { "content-type": "audio/flac" },
      }) as IncomingMessage;
    }).then((result) => ({ ...result, audio })),
  );
  assert.equal(proposal.path, "src/data/stations/echo-fm.json");
  assert.equal(proposal.station.name, "Écho FM");
  assert.equal(proposal.station.country, null);
  const [created] = proposal.station.streams;
  assert.equal(created.id, "echo-fm-flac");
  assert.equal(created.url, url);
  assert.equal(created.redirectsToHttp, true);
  assert.equal(created.container, "Native FLAC");
  assert.equal(created.sampleRate, 96000);
  assert.equal(created.bitDepth, 24);
  assert.equal(created.channels, 2);
  assert.equal(created.source.kind, "measured");
  assert.match(created.source.verified ?? "", /^\d{4}-\d{2}-\d{2}$/);
  assert.match(proposal.message, /96\/192/);
  assert.match(proposal.message, /Native FLAC/);
  assert.match(proposal.message, /redirects to unencrypted HTTP/);
  assert.doesNotMatch(JSON.stringify(proposal), /Editorial details/);
});

test("a suggestion of more than 16 bits records the bits in use", async () => {
  const check = (bits: number | undefined, bitDepth: 16 | 24) => async () => ({
    outcome: "ok" as const,
    audio: { ...audio, ...(bits && { bits }) },
    verified: "2026-12-28",
    format: { ...format, bitDepth },
  });
  const deep = await suggest(form(), files, check(16, 24));
  assert.deepEqual(deep.station?.streams[0].bitsUsed, { bits: 16, date: "2026-12-28" });
  assert.ok(deep.message.includes("| Bit depth | 24-bit |\n| Bits in use | 16 of 24 |"));
  const cd = await suggest(form(), files, check(16, 16));
  assert.equal(cd.station?.streams[0].bitsUsed, undefined);
  const native = await suggest(form(), files, check(undefined, 24));
  assert.doesNotMatch(native.message, /Bits in use/);
  // A new address says nothing about the old measurement.
  const old = { ...station, streams: [{ ...stream, ...format, bitsUsed: { bits: 24, date: "2026-01-01" } }] };
  const replaced = await suggest(
    form(station.name, url, stream.id),
    new Map([[old, path]]),
    check(undefined, 24),
  );
  assert.equal(replaced.station?.streams[0].bitsUsed, undefined);
});

test("the issue template populates the exact station file reconstructed for the PR", async () => {
  const body = form("SECTOR Next", url, "_No response_", {
    Country: "ru",
    Genres: "90s, Dance, dance, ",
    Network: "SECTOR",
    Website: "https://sectorradio.com",
    Languages: "English, Russian",
  });
  const result = await suggest(body, files, async () => ({ outcome: "ok", audio, format }));
  assert.ok(result.path);
  const edit = stationEdit(result.path, result.station);
  const { streams, ...metadata } = JSON.parse(edit.json.toString());
  assert.equal(streams[0].url, url);
  assert.deepEqual(metadata, {
    name: "SECTOR Next",
    country: "RU",
    genres: ["90s", "Dance"],
    network: "SECTOR",
    website: "https://sectorradio.com",
    languages: ["English", "Russian"],
  });
  const replay = await suggest(body, files, async () => ({ outcome: "ok", ...result.observation }));
  assert.ok(replay.path);
  assert.equal(stationEdit(replay.path, replay.station).digest, edit.digest);
});

test("known genres, languages and networks reuse the catalog's spelling", async () => {
  const known: Station = { ...station, genres: ["Hip-Hop", "R&B"], network: "SECTOR" };
  const body = form("New", url, undefined, {
    Genres: "hip hop, HIP-HOP, r&b, Polka",
    Network: "sector",
    Languages: "german, Dutch",
  });
  const result = await suggest(body, new Map([[known, path]]), async () => ({
    outcome: "ok",
    audio,
    format,
  }));
  assert.deepEqual(result.station?.genres, ["Hip-Hop", "R&B", "Polka"]);
  assert.deepEqual(result.station?.languages, ["German", "Dutch"]);
  assert.equal(result.station?.network, "SECTOR");
});

test("original issues and blank optional fields produce the same station", async () => {
  const legacy = `### Station name\n\nÉcho FM\n\n### Stream URL\n\n${url}\n\n### Replaces stream ID\n\n_No response_\n\n### Additional details\n\nGenre is 90s`;
  const check = async () => ({ outcome: "ok" as const, audio, format, verified: "2026-12-27" });
  const result = await suggest(legacy, files, check);
  assert.ok(result.station);
  assert.deepEqual(result.station, (await suggest(form(), files, check)).station);
  assert.deepEqual(result.station.genres, []);
});

test("stray spaces and tabs in names and tags are collapsed", async () => {
  const body = form("Écho  \tFM", url, undefined, {
    Genres: "Smooth  Jazz,\u00a0Pop",
    Network: "Écho\u00a0 Radio",
  });
  const { station } = await suggest(body, files, async () => ({ outcome: "ok", audio, format }));
  assert.equal(station?.name, "Écho FM");
  assert.deepEqual(station?.genres, ["Smooth Jazz", "Pop"]);
  assert.equal(station?.network, "Écho Radio");
  const broken = await suggest(form("New", `${url} extra`), files, async () =>
    assert.fail("unexpected request"),
  );
  assert.equal(broken.path, undefined);
});

test("invalid station metadata is rejected before probing", async () => {
  for (const [label, value] of [
    ["Country", "France"],
    ["Website", "http://localhost/"],
    ["Website", "https://user:pass@radio.example.org"],
    ["Website", "https://radio.example.org/?token=private"],
    ["Genres", "Rock|Jazz"],
    ["Network", "a".repeat(161)],
    ["Languages", "Dutch\n### Website\n\nhttps://radio.example.org"],
  ]) {
    const result = await suggest(form(undefined, url, undefined, { [label]: value }), files, async () =>
      assert.fail("unexpected request"),
    );
    assert.equal(result.path, undefined);
    assert.ok(result.message);
  }
});

test("replacement feedback separates retained playlists from removals", async () => {
  const original = { ...station, streams: [{ ...stream, ...format }] };
  const { message } = await suggest(
    form(station.name, url, stream.id),
    new Map([[original, path]]),
    async () => ({
      outcome: "ok",
      audio,
      format: { ...format, channels: 1, bitDepth: 16 },
    }),
  );
  assert.match(message, /replacement stream/);
  assert.ok(message.includes("| Channels | 1 (mono) |"));
  assert.ok(message.includes("**Playlists after merge:** All lossless."));
  assert.ok(message.includes("**Removed from:** 24-bit, 24-bit · 96/192 kHz."));
});

test("replacement targets the stable path and one variant, clearing old URL evidence", async () => {
  const proposal = await suggest(
    form(station.name, url, stream.id, { Genres: "Pop", Network: "Other", Country: "NL" }),
    files,
    async (s) => ({
      ...s,
      outcome: "ok",
      audio,
      format,
    }),
  );
  assert.equal(proposal.path, path);
  const [replacement, untouched] = proposal.station.streams;
  assert.deepEqual(untouched, other);
  assert.equal(replacement.id, stream.id);
  assert.equal(replacement.url, url);
  assert.equal(replacement.container, "Ogg");
  assert.equal(replacement.restriction, stream.restriction);
  assert.deepEqual(replacement.bitrate, { mode: "variable" });
  assert.equal(replacement.redirectsToHttp, undefined);
  assert.deepEqual(proposal.station.genres, station.genres);
  assert.equal(proposal.station.country, station.country);
  assert.equal(proposal.station.network, undefined);
  assert.equal(stream.redirectsToHttp, true);
});

test("unsafe, duplicate and ambiguous suggestions cannot trigger a request", async () => {
  const archived: Station = {
    ...station,
    name: "Old",
    streams: [
      {
        ...other,
        id: "gone",
        url: "https://radio.example.org/gone",
        status: "archived",
        archive: { date: "2026-01-01", reason: "Gone" },
      },
    ],
  };
  const catalog = new Map(files).set(archived, "src/data/stations/old.json");
  for (const body of [
    "",
    "Not a form",
    form("One\nTwo"),
    form("New", url, "../arbitrary"),
    form("Other", url, stream.id),
    form("Original"),
    form("Stable name"),
    form("Old", url, "gone"),
    form("New", archived.streams[0].url),
    form("New", "https://RADIO.example.org:443/other"),
    form("New", "http://127.0.0.1/"),
    form("New", "https://user:pass@radio.example.org/live"),
    form("New", `${url}?access_token=secret`),
    form("New", `${url}\n### Stream URL\n\nhttp://unsafe.example.org`),
    form("New", `${url}\npath=other`),
    form("..."),
    form("<!-- New"),
    form("> <!-- New"),
    form("New <details>"),
    form("New", `${url}<details>`),
  ]) {
    const result = await suggest(body, catalog, async () => assert.fail("unexpected network request"));
    assert.equal(result.path, undefined);
  }
});

test("unavailable, unverifiable and unsupported streams get feedback without a patch", async () => {
  const observations: [Pick<Result, "outcome" | "audio" | "format">, RegExp][] = [
    [{ outcome: "denied" }, /denied.*access restrictions/],
    [{ outcome: "unexpected" }, /web page or a playlist file/],
    [{ outcome: "ok" }, /No supported FLAC header/],
    [{ outcome: "ok", format: { codec: "Opus", container: "Ogg" } }, /Opus, a lossy format/],
    [{ outcome: "ok", audio, format: { ...format, sampleRate: 32000 } }, /outside the catalog/],
  ];
  for (const [observation, feedback] of observations) {
    const result = await suggest(form(), files, async (s) => ({ ...s, ...observation }));
    assert.equal(result.station, undefined);
    assert.match(result.message, feedback);
  }
  for (const [observation, text] of [
    [{ outcome: "error", reason: "CERT_HAS_EXPIRED" }, "returned **error (`CERT_HAS_EXPIRED`)**"],
    [{ outcome: "unexpected", reason: "text/html" }, "did not return audio (`text/html`)."],
  ] as const) {
    const { message } = await suggest(form(), files, async () => observation);
    assert(message.includes(text));
  }
});

test("common form mistakes name the field to change", async () => {
  for (const [body, feedback] of [
    [form("New", "radio.example.org/live.flac"), /starts with http/],
    [form("New", `<${url}>`), /brackets/],
    [form("New", url, "None"), /new station, leave \*\*Replaces stream ID\*\* blank/],
    [form("New", url, undefined, { Website: "https://radio.example.org/#/live" }), /website.*after a #/],
  ] as const) {
    const result = await suggest(body, files, async () => assert.fail("unexpected request"));
    assert.match(result.message, feedback);
  }
});

test("headings in Additional details stay with the reviewers", async () => {
  const [inputs] = form().split("Editorial details");
  const check = async () => ({ outcome: "ok" as const, audio, format, verified: "2026-12-27" });
  const { station } = await suggest(form(), files, check);
  assert.ok(station);
  for (const details of [
    "### Restrictions\n\nNone",
    "```\n### ffprobe\n```",
    "### Stream URL\n\nhttps://other.example.org/live\n\n### Additional details\n\nMore",
    "",
  ])
    assert.deepEqual((await suggest((inputs + details).trimEnd(), files, check)).station, station);
  // Headings above that section still make the form ambiguous.
  for (const body of [`### Notes\n\n${form()}`, form().replace("### Country", "### Notes\n\n### Country")])
    assert.equal((await suggest(body, files, async () => assert.fail("unexpected request"))).path, undefined);
});

test("duplicate URLs identify the stream and take precedence over naming conflicts", async () => {
  const archived: Station = {
    ...station,
    name: "Former station",
    streams: [
      { ...other, id: "retired", status: "archived", archive: { date: "2026-01-01", reason: "Moved" } },
    ],
  };
  const catalog = new Map([[archived, "src/data/stations/former.json"]]);
  const check = () =>
    suggest(form("Original", "https://RADIO.example.org:443/other"), catalog, async () =>
      assert.fail("unexpected probe"),
    );
  const old = await check();
  assert.match(old.message, /Duplicate URL.*archived.*Former station.*retired.*restoration/);
  catalog.set(station, path);
  const current = await check();
  assert.match(current.message, /Duplicate URL.*published.*Original.*`other`/);
  assert.doesNotMatch(current.message, /Naming conflict|radio\.example\.org|[\r\n]/i);
  assert.equal(current.path, undefined);
});

test("switching a listed address between HTTP and HTTPS is a replacement, not a new station", async () => {
  const twin = other.url.replace("https:", "http:");
  const added = await suggest(form("New", twin), files, async () => assert.fail("unexpected probe"));
  assert.match(added.message, /Duplicate URL.*published.*Original.*`other`/);
  const foreign = await suggest(form("Original", twin, stream.id), files, async () => assert.fail());
  assert.match(foreign.message, /Duplicate URL.*`other`/);
  const replaced = await suggest(form("Original", twin, "other"), files, async () => ({
    outcome: "ok",
    audio,
    format,
  }));
  assert.equal(replaced.station?.streams[1].url, twin);
});

test("new URLs identify name, filename and stream ID conflicts before probing", async () => {
  const next = {
    ...station,
    name: "SECTOR Next",
    streams: [{ ...stream, id: "sector-radio-flac" }],
  };
  const catalog = new Map([[next, "src/data/stations/sector-radio.json"]]);
  const check = (name: string) => suggest(form(name), catalog, async () => assert.fail("unexpected probe"));
  const nameOnly = await check("SÉCTOR Next");
  assert.match(nameOnly.message, /Naming conflict.*SECTOR Next.*station name/);
  assert.doesNotMatch(nameOnly.message, /filename|stream ID/);
  const collision = await check("SECTOR Radio");
  assert.match(
    collision.message,
    /Naming conflict.*URL is new.*SECTOR Next.*filename `sector-radio.json`.*stream ID `sector-radio-flac`/,
  );
  assert.match(collision.message, /channel name.*check-stream.*Suggest a new URL/);
  assert.doesNotMatch(collision.message, /Duplicate URL|radio\.example\.org|[\r\n]/);
  assert.equal(collision.path, undefined);
  catalog.set(next, path);
  assert.match((await check("Stable Name")).message, /SECTOR Next.*filename `stable-name.json`/);
  const idOnly = await check("SECTOR Radio");
  assert.match(idOnly.message, /SECTOR Next.*stream ID `sector-radio-flac`/);
  assert.doesNotMatch(idOnly.message, /filename/);
});

test("a new URL for an archived station asks for restoration instead of a missing page", async () => {
  const archive = { date: "2026-01-01", reason: "Repeated 404 responses" };
  const archived: Station = { ...station, streams: [{ ...stream, status: "archived", archive }] };
  for (const replaces of [undefined, stream.id]) {
    const result = await suggest(form("Original", url, replaces), new Map([[archived, path]]), async () =>
      assert.fail("unexpected probe"),
    );
    assert.equal(result.path, undefined);
    assert.match(result.message, /Archived station.*Original.*maintainer.*restore/);
    assert.doesNotMatch(result.message, /Suggest a new URL/);
  }
  // A station that still has a published variant keeps its page and its link.
  const partly: Station = { ...archived, streams: [...archived.streams, other] };
  const listed = await suggest(form("Original"), new Map([[partly, path]]), async () => assert.fail());
  assert.match(listed.message, /Naming conflict.*Suggest a new URL/);
  // An archived record of the same name does not affect a listed station.
  const successor: Station = { ...station, streams: [other] };
  const twins = new Map([
    [archived, path],
    [successor, "src/data/stations/original-2.json"],
  ]);
  const taken = await suggest(form("Original"), twins, async () => assert.fail("unexpected probe"));
  assert.match(taken.message, /Naming conflict/);
  const moved = await suggest(form("Original", url, "other"), twins, async () => ({
    outcome: "ok",
    audio,
    format,
  }));
  assert.equal(moved.path, "src/data/stations/original-2.json");
});

test("sensitive query parameters get field-specific feedback before probing", async () => {
  const sensitive = `${url}?API-Key=synthetic-value`;
  for (const [body, field] of [
    [form("New", sensitive), "stream URL"],
    [form("New", url, undefined, { Website: sensitive }), "website"],
  ]) {
    const result = await suggest(body, files, async () => assert.fail("unexpected request"));
    assert(result.message.includes(field));
    assert.doesNotMatch(result.message, /synthetic-value/);
  }
});

test("permanent filenames keep every letter or need a manual choice", async () => {
  const check = async () => ({ outcome: "ok" as const, audio, format });
  for (const [name, file] of [
    ["Radio Złote Przeboje", "radio-zlote-przeboje"],
    ["Østfold & Møre", "ostfold-more"],
    ["Weißblau", "weissblau"],
    ["Işık FM", "isik-fm"],
    ["1Slavic (Первое Славянское)", "1slavic"],
    ["Radio X (90)", "radio-x-90"],
  ]) {
    const { path, station } = await suggest(form(name), files, check);
    assert.equal(path, `src/data/stations/${file}.json`);
    assert.equal(station?.streams[0].id, `${file}-flac`);
    assert.equal(station?.name, name);
  }
  for (const name of ["東京 Jazz", "Радио 90", "Радио (Radio)", "Radio P\u0430radise"]) {
    const { path, message } = await suggest(form(name), files, async () => assert.fail("unexpected request"));
    assert.equal(path, undefined);
    assert.match(message, /manually chosen file name/);
  }
  // Invisible characters cannot disguise a listed name.
  const twin = await suggest(form("Orig\u200binal"), files, async () => assert.fail("unexpected request"));
  assert.match(twin.message, /Naming conflict/);
});

test("country feedback precedes probing and allows blank or lowercase codes", async () => {
  for (const country of ["UK", "ZZ"]) {
    const result = await suggest(form("New", url, undefined, { Country: country }), files, async () =>
      assert.fail("unexpected request"),
    );
    assert.match(result.message, country === "UK" ? /GB for the United Kingdom/ : /ISO.*leave Country blank/);
  }
  for (const country of ["nl", "GB", ""]) {
    const result = await suggest(form("New", url, undefined, { Country: country }), files, async () => ({
      outcome: "ok",
      audio,
      format,
    }));
    assert.equal(result.station?.country, country.toUpperCase() || null);
  }
});

test("a FLAC header alone or a failed audio sample cannot create a proposal", async () => {
  for (const outcome of ["ok", "silent", "undecodable", "stalled"] as const) {
    const result = await suggest(form(), files, async () => ({ outcome, format }));
    assert.equal(result.path, undefined);
    assert.match(result.message, /audio|signal/i);
  }
});
