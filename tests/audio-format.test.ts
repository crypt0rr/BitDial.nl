import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { PassThrough, Readable } from "node:stream";
import test from "node:test";
import { differences, readFormat } from "../scripts/audio-format.ts";
import { readCatalog } from "../scripts/catalog.ts";
import { advance, formatReport, probe, resultSchema } from "../scripts/monitor.ts";
import type { Stream } from "../src/lib/catalog.ts";

const expected: Stream = {
  ...readCatalog()[0].stream,
  codec: "FLAC",
  bitDepth: 24,
  sampleRate: 96000,
  channels: 2,
  container: "Ogg",
};
const observation = {
  codec: "FLAC",
  bitDepth: 24,
  sampleRate: 96000,
  channels: 2,
  container: "Ogg",
} as const;
const native = Buffer.alloc(42);
native.write("fLaC");
native[7] = 34;
// Packed 96 kHz, stereo, 24 bits. The low nibble belongs to the sample count.
native.writeUInt32BE(0x1770037f, 18);
function ogg(packet: Buffer) {
  const page = Buffer.alloc(28);
  page.write("OggS");
  page[5] = 2;
  page[26] = 1;
  page[27] = packet.length;
  return Buffer.concat([page, packet]);
}
const wrapped = ogg(Buffer.concat([Buffer.from("7f464c414301000001", "hex"), native]));
const signal = new AbortController().signal;
function source(bytes: Buffer) {
  return Readable.from([bytes], { objectMode: false });
}

test("native and Ogg FLAC read only STREAMINFO even when all data arrives together", async () => {
  for (const data of [native, wrapped]) {
    const input = source(Buffer.concat([data, Buffer.from("sentinel")]));
    assert.deepEqual(await readFormat(input, signal), {
      ...observation,
      container: data === native ? "Native FLAC" : "Ogg",
    });
    assert.equal(input.read(8).toString(), "sentinel");
  }
});
test("fragmented headers, redirects and conflicting ICY information", async () => {
  const response = Object.assign(new PassThrough(), {
    statusCode: 200,
    headers: { "content-type": "audio/ogg; codecs=flac", "icy-samplerate": "44100" },
  });
  const result = probe(expected, async (url) => {
    if (url.search !== "?redirect")
      return Object.assign(source(Buffer.alloc(0)), {
        statusCode: 302,
        headers: { location: "?redirect" },
      }) as IncomingMessage;
    return response as unknown as IncomingMessage;
  });
  for (let i = 0; i < wrapped.length; i += 3) {
    response.write(wrapped.subarray(i, i + 3));
    await new Promise((r) => setImmediate(r));
  }
  const parsed = resultSchema.parse(await result);
  assert.equal(parsed.outcome, "ok");
  assert.deepEqual(parsed.format, observation);
  assert.equal(response.destroyed, true);
  assert.equal(formatReport([expected], [parsed]).matched, 1);
});
test("truncated, invalid, padded or stalled identification metadata stays unverified", async () => {
  const invalid = Buffer.from(native);
  invalid[7] = 33;
  const badOgg = Buffer.from(wrapped);
  badOgg[5] = 0;
  const badRate = Buffer.from(native);
  badRate.fill(0, 18, 22);
  for (const data of [
    Buffer.alloc(0),
    native.subarray(0, 8),
    wrapped.subarray(0, 76),
    Buffer.from("FFFF"),
    invalid,
    badOgg,
    badRate,
  ]) {
    assert.equal(await readFormat(source(data), signal), undefined);
  }
  const input = new PassThrough();
  const controller = new AbortController();
  const pending = readFormat(input, controller.signal);
  controller.abort();
  assert.equal(await pending, undefined);
  input.destroy();
});
test("check every supplied field, ignore unknown channels and container", () => {
  const different = {
    ...observation,
    bitDepth: 16,
    sampleRate: 44100,
    channels: 1,
    container: "Native FLAC",
  } as const;
  assert.deepEqual(differences(expected, different), [
    "bit depth 24 → 16 bits",
    "sample rate 96000 → 44100 Hz",
    "channels 2 → 1",
    "container Ogg → Native FLAC",
  ]);
  assert.deepEqual(differences({ ...expected, channels: null, container: undefined }, different).length, 2);
});
test("known Ogg codec changes trigger review and never become URL failures", async () => {
  for (const [codec, tag, length] of [
    ["Opus", "OpusHead", 19],
    ["Vorbis", "\x01vorbis", 30],
  ] as const) {
    const packet = Buffer.alloc(length);
    packet.write(tag);
    const format = await readFormat(source(ogg(packet)), signal);
    assert.deepEqual(format, { codec, container: "Ogg" });
    const result = resultSchema.parse({ id: expected.id, url: expected.url, outcome: "ok", format });
    const report = formatReport([expected], [result]);
    assert.equal(report.mismatches, 1);
    assert(report.markdown.includes(`codec FLAC → ${codec}`));
    assert.deepEqual(advance({ lastRun: "", failures: [] }, "run", 0, [expected], [result])?.failures, []);
  }
});
test("a mount that moves to MP3 or AAC is a codec change, FLAC under an MP3 label is still read", async () => {
  for (const [mime, bytes, codec] of [
    ["audio/mpeg", Buffer.from("fffb9064", "hex"), "MP3"],
    ["audio/aacp", Buffer.from("fff15080", "hex"), "AAC"],
    ["audio/mpeg", wrapped, "FLAC"],
  ] as const) {
    const response = Object.assign(source(bytes), { statusCode: 200, headers: { "content-type": mime } });
    const result = resultSchema.parse(await probe(expected, async () => response as IncomingMessage));
    const report = formatReport([expected], [result]);
    const state = advance({ lastRun: "", failures: [] }, "run", 0, [expected], [result]);
    assert.equal(result.format?.codec, codec);
    assert.equal(report.unknown, 0);
    assert.equal(report.markdown.includes(`codec FLAC → ${codec}`), codec !== "FLAC");
    assert.deepEqual(state?.failures, []);
    assert.equal(state?.changes.length, codec === "FLAC" ? 0 : 1);
  }
});
test("distinguish unavailable streams and unknown format from mismatches", () => {
  const rows = [expected, { ...expected, id: "other" }, { ...expected, id: "third" }];
  const report = formatReport(rows, [
    { id: expected.id, url: expected.url, outcome: "ok" },
    { id: "other", url: expected.url, outcome: "denied" },
    { id: "third", url: expected.url, outcome: "ok", format: { ...observation, sampleRate: 48000 } },
  ]);
  assert.equal(report.matched, 0);
  assert.equal(report.unknown, 1);
  assert.equal(report.mismatches, 1);
  assert.equal(report.skipped, 1);
  assert(report.markdown.includes("96000 → 48000 Hz"));
});

test("generic binary responses need a valid identification header and a successful HTTP status", async () => {
  for (const [statusCode, bytes, outcome] of [
    [200, wrapped, "ok"],
    [206, native, "ok"],
    [200, Buffer.from("FFFF"), "unexpected"],
    [404, native, "404"],
  ] as const) {
    const result = await probe(
      expected,
      async () =>
        Object.assign(source(bytes), {
          statusCode,
          headers: { "content-type": "application/octet-stream" },
        }) as IncomingMessage,
    );
    assert.equal(result.outcome, outcome);
    assert.equal(result.format?.codec, outcome === "ok" ? "FLAC" : undefined);
  }
});

test("follow raw UTF-8 redirects without their fragment and inspect untyped responses", async () => {
  const requested: string[] = [];
  const result = await probe(expected, async (url) => {
    requested.push(url.href);
    const reply =
      requested.length === 1
        ? { statusCode: 302, headers: { location: Buffer.from("/münchen.flac#live").toString("latin1") } }
        : { statusCode: 200, headers: {} };
    return Object.assign(source(native), reply) as IncomingMessage;
  });
  assert.equal(decodeURI(requested[1]), decodeURI(new URL("/münchen.flac", expected.url).href));
  assert.equal(result.outcome, "ok");
  assert.equal(result.format?.codec, "FLAC");
  const page = Object.assign(source(Buffer.from("<html>")), { statusCode: 200, headers: {} });
  assert.equal((await probe(expected, async () => page as IncomingMessage)).reason, "no media type");
});

test("a redirect to HTTP only counts if browsers get it too", async () => {
  const url = "https://radio.example.org/live";
  const answers = async (browser: (url: URL) => object) => {
    const requests: string[] = [];
    const result = await probe({ id: "live", url }, async (target, _signal, agent = "") => {
      requests.push(`${agent.startsWith("Mozilla/5.0 ") ? "browser" : "player"} ${target.protocol}`);
      const reply = agent
        ? browser(target)
        : target.protocol === "https:"
          ? { statusCode: 302, headers: { location: "http://radio.example.org:8000/live" } }
          : { statusCode: 200, headers: { "content-type": "audio/flac" } };
      return Object.assign(source(native), reply) as IncomingMessage;
    });
    assert.equal(result.outcome, "ok");
    assert.equal(result.format?.codec, "FLAC");
    return { redirects: result.redirectsToHttp, requests };
  };
  const ok = { statusCode: 200, headers: { "content-type": "audio/flac" } };
  const to = (location: string) => ({ statusCode: 302, headers: { location } });
  assert.deepEqual(await answers(() => ok), {
    redirects: undefined,
    requests: ["player https:", "browser https:", "player http:"],
  });
  // Another HTTPS address is fine for browsers.
  const moved = (target: URL) => (target.port ? ok : to("https://radio.example.org:8443/live"));
  assert.equal((await answers(moved)).redirects, undefined);
  assert.equal((await answers(() => to("http://radio.example.org:8000/live"))).redirects, true);
  assert.equal((await answers(() => to("/again"))).redirects, true);
  assert.equal((await answers(() => ({ statusCode: 403, headers: {} }))).redirects, true);
  const fails = () => {
    throw new Error("reset");
  };
  assert.equal((await answers(fails)).redirects, true);
});

test("playback advisories are separate from format counts and proposal evidence", () => {
  const rows = ["downgrade", "restored", "stable", "plain", "unavailable"].map((id) => ({
    ...expected,
    id,
    url: `${id === "plain" ? "http" : "https"}://radio.example.org/${id}`,
    redirectsToHttp: id !== "downgrade",
  }));
  const results = rows.map(({ id, url }) =>
    resultSchema.parse({
      id,
      url,
      outcome: id === "unavailable" ? "denied" : "ok",
      format: observation,
      redirectsToHttp: id === "downgrade" || id === "stable" ? true : undefined,
    }),
  );
  const report = formatReport(rows, results);
  assert.equal(report.matched, 4);
  assert.equal(report.skipped, 1);
  assert.match(report.markdown, /downgrade.*HTTPS → HTTP/);
  assert.match(report.markdown, /restored.*HTTPS restored/);
  assert.doesNotMatch(report.markdown, /\*\*(stable|plain|unavailable)\*\*/);
  const state = advance({ lastRun: "", failures: [] }, "run", 0, rows, results);
  assert.deepEqual(state?.changes, []);
  assert.deepEqual(
    state?.failures.map((f) => f.id),
    ["unavailable"],
  );
});
