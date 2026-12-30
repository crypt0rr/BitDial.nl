import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { OggFlac } from "../src/lib/ogg-flac.ts";

const run = (args: string[], input?: Uint8Array) =>
  execFileSync("ffmpeg", ["-v", "error", ...args, "pipe:1"], { input, maxBuffer: 50_000_000 });
/** Two channels with different noise, so that a mix-up of frames or channels changes the result. */
const encode = (rate: number, format: string, seconds: number, ...options: string[]) =>
  run([
    ...["-f", "lavfi", "-i", `aevalsrc=random(0)*0.4|random(1)*0.2:s=${rate}:d=${seconds}`],
    ...["-c:a", "flac", "-sample_fmt", format, ...options, "-f", "ogg"],
  ]);
const decode = (data: Uint8Array) => run(["-i", "pipe:0", "-f", "s32le"], data);

/** Feeds the data in pieces of the given size, like a network does. */
function convert(data: Uint8Array, size: number) {
  const flac = new OggFlac();
  const segments: Uint8Array[] = [];
  for (let at = 0; at < data.length; at += size) {
    flac.push(data.subarray(at, at + size));
    segments.push(...flac.take());
  }
  return segments;
}
function pagesOf(data: Uint8Array) {
  const pages: Uint8Array[] = [];
  for (let at = 0; at < data.length; ) {
    const count = data[at + 26];
    const size = data.subarray(at + 27, at + 27 + count).reduce((sum, length) => sum + length, 27 + count);
    pages.push(data.subarray(at, at + size));
    at += size;
  }
  return pages;
}
const type = (segment: Uint8Array) => Buffer.from(segment).toString("latin1", 4, 8);
/** The start of each fragment in samples, and the samples in it. */
function times(segments: Uint8Array[]) {
  return segments
    .filter((segment) => type(segment) === "moof")
    .map((segment) => {
      const data = Buffer.from(segment);
      const run = data.indexOf("trun");
      const count = data.readUInt32BE(run + 8);
      let samples = 0;
      for (let i = 0; i < count; i++) samples += data.readUInt32BE(run + 16 + i * 8);
      return { start: Number(data.readBigUInt64BE(data.indexOf("tfdt") + 8)), samples };
    });
}

for (const [rate, format, ...options] of [
  [44_100, "s16"],
  [48_000, "s32"],
  [96_000, "s32", "-frame_size", "1000"],
  [192_000, "s32", "-frame_size", "192"],
  // These frames are larger than an Ogg page can be.
  [192_000, "s32", "-frame_size", "16384"],
] as const)
  test(`${[rate, "Hz", format, ...options].join(" ")} audio is identical after repackaging`, () => {
    const source = encode(rate, format, 2, ...options);
    const expected = decode(source);
    for (const size of [997, 65_536]) {
      const segments = convert(source, size);
      assert.equal(type(segments[0]), "ftyp");
      assert.ok(decode(Buffer.concat(segments)).equals(expected), `pieces of ${size} bytes`);
    }
  });

test("a new track continues where the last one ended, also at another sample rate", () => {
  const one = encode(44_100, "s16", 1);
  const two = encode(44_100, "s16", 1);
  const same = convert(Buffer.concat([one, two]), 5000);
  assert.equal(same.filter((segment) => type(segment) === "ftyp").length, 1);
  assert.ok(decode(Buffer.concat(same)).equals(Buffer.concat([decode(one), decode(two)])));

  const other = convert(Buffer.concat([one, encode(96_000, "s32", 1)]), 5000);
  const second = other.findLastIndex((segment) => type(segment) === "ftyp");
  assert.ok(second > 0);
  const before = times(other.slice(0, second));
  const after = times(other.slice(second));
  for (const list of [before, after])
    for (const [i, { start, samples }] of list.slice(0, -1).entries())
      assert.equal(list[i + 1].start, start + samples);
  assert.equal(before[0].start, 0);
  // The clock runs in samples of the new rate from here on.
  assert.equal(after[0].start, 96_000);
});

test("a listener who joins in the middle of a packet gets the next whole one", () => {
  const source = encode(96_000, "s32", 2, "-frame_size", "16384");
  const pages = pagesOf(source);
  const joined = pages.findIndex((page, i) => i > 4 && page[5] & 1);
  assert.ok(joined > 0, "FFmpeg splits these frames over pages");
  const segments = convert(Buffer.concat([...pages.slice(0, 2), ...pages.slice(joined)]), 4096);
  const audio = decode(Buffer.concat(segments));
  assert.ok(audio.length > 0);
  assert.ok(decode(source).includes(audio.subarray(0, 40_000)));
});

test("a new connection continues without a gap or repeated audio", () => {
  // The first two pages of a track are its headers. A station sends them again to every listener.
  const one = pagesOf(encode(44_100, "s16", 3, "-page_duration", "200000"));
  const two = pagesOf(encode(44_100, "s16", 3, "-page_duration", "200000"));
  const expected = decode(Buffer.concat([...one, ...two]));
  for (const [name, last, repeated] of [
    ["during a track", [...one.slice(0, 8)], [...one.slice(0, 2), ...one.slice(5)]],
    ["just after a new track started", [...one, ...two.slice(0, 5)], [...one.slice(0, 2), ...one.slice(-4)]],
  ] as const) {
    const flac = new OggFlac();
    for (const page of last) flac.push(page);
    const next = last.length < one.length ? one[last.length] : two[last.length - one.length];
    flac.push(next.subarray(0, next.length / 2));
    const segments = flac.take();
    flac.reconnect();
    for (const page of [...repeated, ...two]) flac.push(page);
    segments.push(...flac.take());
    assert.ok(decode(Buffer.concat(segments)).equals(expected), name);
    assert.deepEqual(
      flac.tracks.map(({ start }) => start),
      [0, 3],
      name,
    );
  }
});

const named = (...tags: string[]) => encode(44_100, "s16", 1, ...tags.flatMap((tag) => ["-metadata", tag]));

test("each track has the name that the station sends and the second where it starts", () => {
  const flac = new OggFlac();
  for (const source of [
    named("artist=Sigur Rós", "title= Hoppípolla "),
    named("title=Elton John - Your Song"),
    named("genre=Jazz"),
    // Artwork makes the tags larger than an Ogg page can be.
    named(`comment=${"x".repeat(100_000)}`, "artist=Björk", "title=Jóga"),
  ])
    for (const page of pagesOf(source)) flac.push(page);
  assert.deepEqual(flac.tracks, [
    { start: 0, name: "Sigur Rós - Hoppípolla" },
    { start: 1, name: "Elton John - Your Song" },
    { start: 2, name: "" },
    { start: 3, name: "Björk - Jóga" },
  ]);
});

test("damaged tags do not stop the audio", () => {
  const source = Buffer.from(named("artist=Air", "title=La femme d’argent"));
  const expected = decode(source);
  // The length of the first field comes after the block header.
  source.fill(0xff, source.indexOf("Lavf") - 4, source.indexOf("Lavf"));
  const flac = new OggFlac();
  flac.push(source);
  assert.deepEqual(flac.tracks, [{ start: 0, name: "" }]);
  assert.ok(decode(Buffer.concat(flac.take())).equals(expected));
});

test("other formats are refused at the first page, so the browser can try them itself", () => {
  const input = ["-f", "lavfi", "-i", "anoisesrc=d=1:r=48000"];
  for (const options of [
    ["-c:a", "flac", "-f", "flac"],
    ["-c:a", "libopus", "-f", "ogg"],
  ])
    assert.throws(() => new OggFlac().push(run([...input, ...options])), /^Error: Not an Ogg/);
  assert.throws(() => new OggFlac().push(Buffer.from("<!doctype html><title>Station offline</title>")));
});

test("audio is only announced once whole frames are there", () => {
  const flac = new OggFlac();
  const source = encode(48_000, "s16", 1);
  flac.push(source.subarray(0, 100));
  assert.equal(flac.ready, 0);
  flac.push(source.subarray(100));
  assert.ok(Math.abs(flac.ready - 1) < 1e-9);
  flac.take();
  assert.equal(flac.ready, 0);
  assert.deepEqual(flac.take(), []);
});
