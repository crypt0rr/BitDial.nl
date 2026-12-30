import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { bitsUsed, OggFlac } from "../src/lib/ogg-flac.ts";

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

/** Noise that fills this many of 24 bits. The second channel resembles the first by the given share. */
function padded(bits: number, seconds = 1, channels = "indep", alike = 0) {
  const samples = new Int32Array(48_000 * 2 * seconds);
  const noise = () => Math.random() - 0.5;
  for (let i = 0; i < samples.length; i += 2) {
    const [left, right] = [noise(), noise()];
    for (const [c, value] of [left, left * alike + right * (1 - alike)].entries())
      samples[i + c] = Math.round(value * 2 ** bits) * 2 ** (32 - bits);
  }
  return run(
    [
      ...["-f", "s32le", "-ar", "48000", "-ac", "2", "-i", "pipe:0"],
      ...["-c:a", "flac", "-sample_fmt", "s32", "-ch_mode", channels, "-f", "ogg"],
    ],
    new Uint8Array(samples.buffer),
  );
}
function framesOf(...sources: Uint8Array[]) {
  const flac = new OggFlac();
  for (const source of sources) flac.push(source);
  flac.take();
  return flac.frames;
}

test("the bits in use follow from the frame headers", () => {
  for (const bits of [24, 23, 19, 17, 16, 15, 10, 8]) {
    const source = padded(bits);
    // The lowest bit that is set in the decoded audio.
    const samples = new Int32Array(new Uint8Array(decode(source)).buffer);
    const all = samples.reduce((sum, sample) => sum | sample, 0);
    assert.equal(32 - Math.log2((all & -all) >>> 0), bits);
    const frames = framesOf(source);
    assert.equal(bitsUsed(frames), bits);
    assert.ok(frames.every((frame) => frame.depth === 24 && frame.rate === 48_000));
  }
  const cd = framesOf(encode(44_100, "s16", 1));
  assert.equal(bitsUsed(cd), 16);
  assert.ok(cd.every((frame) => frame.depth === 16 && frame.rate === 44_100));
  // These frames have their size and sample rate behind the frame number.
  for (const rate of [11_025, 12_345, 96_000])
    assert.equal(bitsUsed(framesOf(encode(rate, "s32", 1, "-frame_size", "1000"))), 24);
});

test("the value that holds most of the time counts, and silence does not", () => {
  const silence = run([
    ...["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "9"],
    ...["-c:a", "flac", "-sample_fmt", "s32", "-f", "ogg"],
  ]);
  assert.equal(bitsUsed(framesOf(silence)), 0);
  assert.equal(bitsUsed([]), 0);
  assert.equal(bitsUsed(framesOf(padded(24), silence)), 24);
  assert.equal(bitsUsed(framesOf(padded(16, 3), padded(24), silence)), 16);
  assert.equal(bitsUsed(framesOf(padded(16), padded(24, 3), silence)), 24);
});

test("the average of two channels only counts when a stream has nothing else", () => {
  const only = framesOf(padded(16, 1, "mid_side", 0.9));
  assert.ok(only.every(({ mid }) => mid));
  // One bit too many, so that no station looks worse than it is.
  assert.equal(bitsUsed(only), 17);
  assert.equal(bitsUsed([...only, ...framesOf(padded(16))]), 16);
  assert.equal(bitsUsed(framesOf(padded(24, 1, "mid_side", 0.9))), 24);
});

test("each frame has its place and size, also after a track with another sample rate", () => {
  const frames = framesOf(encode(44_100, "s16", 1), encode(96_000, "s32", 1));
  let end = 0;
  for (const { start, seconds } of frames) {
    assert.ok(Math.abs(start - end) < 1e-4);
    end = start + seconds;
  }
  assert.ok(Math.abs(end - 2) < 1e-4);
  const second = frames.findIndex(({ rate }) => rate === 96_000);
  assert.ok(Math.abs(frames[second].start - 1) < 1e-4);
  // Noise at this level hardly gets smaller.
  const kbps = (list: typeof frames) =>
    (list.reduce((sum, { bytes }) => sum + bytes, 0) * 8) /
    list.reduce((sum, { seconds }) => sum + seconds, 0) /
    1000;
  const file = (encode(44_100, "s16", 1).length * 8) / 1000;
  assert.ok(Math.abs(kbps(frames.slice(0, second)) / file - 1) < 0.1);
});

test("a cut frame does not keep the page busy", () => {
  const flac = new OggFlac();
  const source = encode(48_000, "s16", 1);
  const header = source.subarray(0, source.indexOf("OggS", 1));
  // A frame header that announces empty bits and then ends.
  const frame = [0xff, 0xf8, 0xca, 0x18, 0, 0, 0x03];
  const page = Buffer.from([...Buffer.from("OggS"), ...Array(22).fill(0), 1, frame.length, ...frame]);
  source.copy(page, 14, 14, 18);
  page[18] = 9;
  flac.push(Buffer.concat([header, page]));
  flac.take();
  assert.equal(flac.frames.length, 1);
  assert.equal(bitsUsed(flac.frames), 0);
});
