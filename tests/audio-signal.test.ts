import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { IncomingMessage } from "node:http";
import { PassThrough, Readable } from "node:stream";
import test from "node:test";
import { decode } from "../scripts/audio-signal.ts";
import { checkSuggestion, probe, signalReport } from "../scripts/monitor.ts";

const target = { id: "fixture", url: "https://example.org/station" };
function encode(source: string, container = "flac", seconds = 21, ...options: string[]) {
  return execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      source,
      "-t",
      String(seconds),
      "-c:a",
      "flac",
      ...options,
      "-f",
      container,
      "pipe:1",
    ],
    { maxBuffer: 10_000_000 },
  );
}
function measure(data: Buffer) {
  const input = Object.assign(Readable.from([data.subarray(0, 5), data.subarray(5)], { objectMode: false }), {
    statusCode: 200,
    headers: { "content-type": "application/octet-stream" },
  });
  return probe(target, async () => input as IncomingMessage, true);
}
test("native and Ogg FLAC decode a bounded sample without cancelling opposite stereo channels", async () => {
  for (const container of ["flac", "ogg"]) {
    const result = await measure(
      encode("aevalsrc=0.1*sin(440*2*PI*t)|-0.1*sin(440*2*PI*t):s=44100", container),
    );
    assert.equal(result.outcome, "ok");
    assert.equal(result.audio?.peak, -20);
    assert.equal(result.audio.rms, -23);
    assert.match(signalReport([result]), /Detected.*-23.0.*-20.0/);
  }
});
test("the bits in use come from the same sample and never fail a check", async () => {
  const deep = ["-sample_fmt", "s32"];
  const measured = async (...args: Parameters<typeof encode>) => (await measure(encode(...args))).audio?.bits;
  const noise = "aevalsrc=random(0)*0.2|random(1)*0.1:s=48000";
  assert.equal(await measured(noise, "ogg", 21, ...deep), 24);
  // CD-quality audio in a 24-bit stream.
  assert.equal(
    await measured(`${noise},aformat=s16,aformat=s32`, "ogg", 21, ...deep, "-ch_mode", "indep"),
    16,
  );
  assert.equal(await measured(noise, "flac", 21, ...deep), undefined);
  assert.match(signalReport([await measure(encode(noise, "ogg", 21, ...deep))]), /\| 0\.000 \| 24 \|$/);
  const silent = await measure(encode("anullsrc=r=48000:cl=stereo", "ogg"));
  assert.equal(silent.outcome, "silent");
  assert.equal(silent.audio?.bits, undefined);
  assert.match(signalReport([silent]), /\| 20\.000 \| — \|$/);
  // A second track with a damaged header.
  const good = encode(noise, "ogg", 21, ...deep);
  const header = good.subarray(0, good.indexOf("OggS", 1));
  const damaged = Buffer.from(header);
  damaged.fill(0, 28 + 9 + 4 + 4 + 10, 28 + 9 + 4 + 4 + 14);
  const result = await measure(Buffer.concat([good, damaged]));
  assert.equal(result.outcome, "ok");
  assert.equal(result.audio?.bits, 24);
});
test("silence is continuous, includes trailing silence and respects the threshold", async () => {
  const silent = await measure(encode("anullsrc=r=48000:cl=stereo"));
  assert.equal(silent.outcome, "silent");
  assert.deepEqual(silent.audio, { rms: null, peak: null, silenceMs: 20000 });
  for (const [seconds, expected] of [
    [1, "silent"],
    [3, "ok"],
  ] as const) {
    const result = await measure(
      encode(`sine=frequency=220:sample_rate=48000:duration=${seconds},volume=0.02,apad`),
    );
    assert.equal(result.outcome, expected);
    assert.ok(result.audio && result.audio.silenceMs >= (20 - seconds) * 1000);
  }
});
test("partial, corrupt and stalled inputs cannot pass on a valid header", async () => {
  const short = encode("anullsrc=r=44100:cl=mono", "flac", 1);
  assert.equal((await measure(short)).outcome, "stalled");
  assert.equal((await measure(short.subarray(0, 42))).outcome, "stalled");
  assert.equal(
    (await measure(Buffer.concat([short.subarray(0, 42), Buffer.alloc(5000, 255)]))).outcome,
    "undecodable",
  );
  const input = new PassThrough();
  const controller = new AbortController();
  const result = decode(input, short.subarray(0, 42), 1, controller.signal);
  controller.abort();
  assert.equal((await result).outcome, "stalled");
  input.destroy();
});

test("a suggestion retries once before accepting a recovered signal", async () => {
  let tries = 0,
    waits = 0;
  const result = await checkSuggestion(
    target,
    async () => ({ ...target, outcome: ++tries === 1 ? "stalled" : "ok" }),
    async () => {
      waits++;
    },
  );
  assert.equal(tries, 2);
  assert.equal(waits, 1);
  assert.equal(result.outcome, "ok");
});

test("a live high-resolution stream finishes without waiting for the server to disconnect", {
  timeout: 10000,
}, async () => {
  const input = Object.assign(new PassThrough(), {
    statusCode: 200,
    headers: { "content-type": "audio/flac" },
  });
  const data = encode("aevalsrc=0.1*sin(440*2*PI*t):s=192000");
  const result = probe(target, async () => input as unknown as IncomingMessage, true);
  input.write(data.subarray(0, 42));
  await new Promise((resolve) => setImmediate(resolve));
  input.write(data.subarray(42));
  const checked = await result;
  assert.equal(checked.outcome, "ok");
  assert.equal(checked.audio?.peak, -20);
  assert.equal(input.destroyed, true);
});

test("a reply that ends before its header is complete cannot pass a signal check", async () => {
  const flac = Buffer.from("fLaC\0\0\0\x22", "latin1");
  for (const size of [0, 3, 8]) assert.equal((await measure(flac.subarray(0, size))).outcome, "stalled");
  // Another format was recognized, so this reply was not cut short.
  assert.equal((await measure(Buffer.from("RIFF"))).outcome, "unexpected");
});
