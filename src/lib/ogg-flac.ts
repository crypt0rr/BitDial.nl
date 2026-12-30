// Puts the FLAC frames of an Ogg stream (RFC 9639 §10.1) in MP4 fragments, which browsers can play in pieces.
// The frames are copied as they are, so the audio stays lossless.
type Bytes = Uint8Array<ArrayBuffer>;
type Frame = { data: Uint8Array; samples: number };
/** One frame, with the second of audio where it starts. `bits` is 0 for silence. */
type Measured = {
  start: number;
  seconds: number;
  bytes: number;
  depth: number;
  rate: number;
  bits: number;
  mid: boolean;
};

/** Joins 32-bit numbers, text and bytes. */
function join(...parts: (number | string | Uint8Array)[]): Bytes {
  const size = (part: number | string | Uint8Array) => (typeof part === "number" ? 4 : part.length);
  const bytes = new Uint8Array(parts.reduce<number>((sum, part) => sum + size(part), 0));
  const view = new DataView(bytes.buffer);
  let at = 0;
  for (const part of parts) {
    if (typeof part === "number") view.setUint32(at, part);
    else bytes.set(typeof part === "string" ? Array.from(part, (c) => c.charCodeAt(0)) : part, at);
    at += size(part);
  }
  return bytes;
}
function box(type: string, ...parts: (number | string | Uint8Array)[]) {
  const body = join(...parts);
  return join(body.length + 8, type, body);
}

const matrix = join(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
/** Describes the audio. `info` is the FLAC STREAMINFO block. */
function header(info: Uint8Array, rate: number) {
  const channels = ((info[12] >> 1) & 7) + 1;
  const bits = (((info[12] & 1) << 4) | (info[13] >> 4)) + 1;
  // This field has 16 bits. Players take the real rate from STREAMINFO.
  let shortRate = rate;
  while (shortRate > 0xffff) shortRate /= 2;
  const format = join(0, 1, 0, 0, channels * 0x10000 + bits, 0, Math.floor(shortRate) * 0x10000);
  const entry = box("fLaC", format, box("dfLa", 0, 0x80000022, info));
  const table = box(
    "stbl",
    box("stsd", 0, 1, entry),
    box("stts", 0, 0),
    box("stsc", 0, 0),
    box("stsz", 0, 0, 0),
    box("stco", 0, 0),
  );
  const media = box(
    "mdia",
    box("mdhd", 0, 0, 0, rate, 0, 0x55c40000),
    box("hdlr", 0, 0, "soun", 0, 0, 0, "\0"),
    box("minf", box("smhd", 0, 0), box("dinf", box("dref", 0, 1, box("url ", 1))), table),
  );
  const track = box("tkhd", 3, 0, 0, 1, 0, 0, 0, 0, 0, 0x01000000, matrix, 0, 0);
  const movie = box("mvhd", 0, 0, 0, rate, 0, 0x10000, 0x01000000, 0, 0, matrix, 0, 0, 0, 0, 0, 0, 2);
  return join(
    box("ftyp", "iso5", 0, "iso5mp41"),
    box("moov", movie, box("trak", track, media), box("mvex", box("trex", 0, 1, 1, 0, 0, 0))),
  );
}
function fragment(sequence: number, time: number, frames: Frame[]) {
  const sizes = join(...frames.flatMap(({ data, samples }) => [samples, data.length]));
  const index = (offset: number) =>
    box(
      "moof",
      box("mfhd", 0, sequence),
      box(
        "traf",
        box("tfhd", 0x20000, 1),
        box("tfdt", 0x01000000, Math.floor(time / 2 ** 32), time % 2 ** 32),
        box("trun", 0x301, frames.length, offset, sizes),
      ),
    );
  return join(index(index(0).length + 8), box("mdat", ...frames.map(({ data }) => data)));
}

/** The position after the frame number, which has as many bytes as its first byte has leading ones. */
function afterNumber(frame: Uint8Array) {
  let at = 5;
  if (frame[4] & 0x80) for (let bits = frame[4] << 1; bits & 0x80; bits <<= 1) at++;
  return at;
}
/** The number of samples per channel, from the header of a FLAC frame (RFC 9639 §9.1). */
function samplesIn(frame: Uint8Array) {
  const code = frame[2] >> 4;
  if (code === 1) return 192;
  if (code >= 2 && code <= 5) return 144 << code;
  if (code >= 8) return 1 << code;
  const at = afterNumber(frame);
  return (code === 6 ? frame[at] : frame[at] * 256 + frame[at + 1]) + 1;
}
/**
 * The bits per sample that a frame fills. An encoder leaves out the lowest bits when they are zero in every
 * sample, and counts them in the header of the first channel (RFC 9639 §9.2). No audio has to be decoded.
 */
function bitsIn(frame: Uint8Array, depth: number) {
  const size = frame[2] >> 4;
  const rate = frame[2] & 15;
  // The block size and the sample rate can follow the frame number. A checksum ends the frame header.
  const at =
    afterNumber(frame) + (size === 6 ? 1 : size === 7 ? 2 : 0) + (rate === 12 ? 1 : rate > 12 ? 2 : 0) + 1;
  // Every sample has the same value.
  if (!(frame[at] >> 1)) return 0;
  let empty = frame[at] & 1;
  // As many zeros follow as there are more empty bits.
  while (empty && empty < depth && !((frame[at + ((empty + 7) >> 3)] << ((empty - 1) & 7)) & 0x80)) empty++;
  return depth - empty;
}
/** The number of bits that the audio fills most of the time, or 0 when that is unknown. */
export function bitsUsed(frames: Measured[]) {
  const sound = frames.filter(({ bits }) => bits);
  // The average of two channels can fill one bit more than the channels do.
  const exact = sound.filter(({ mid }) => !mid);
  const bits = (exact.length ? exact : sound).map((frame) => frame.bits).sort((a, b) => a - b);
  return bits[bits.length >> 1] ?? 0;
}

const text = new TextDecoder();
/** The artist and title in a VORBIS_COMMENT block (RFC 9639 §8.6). Many stations send neither. */
function nameIn(block: Bytes) {
  const found = { artist: [] as string[], title: [] as string[] };
  try {
    const view = new DataView(block.buffer);
    // The first field is the name of the encoder.
    let at = 8 + view.getUint32(4, true);
    for (let left = view.getUint32(at, true); left > 0; left--) {
      const start = at + 8;
      at = start + view.getUint32(at + 4, true) - 4;
      const [, key, value] = /^(artist|title)=(.*)/is.exec(text.decode(block.subarray(start, at + 4))) ?? [];
      if (value?.trim()) found[key.toLowerCase() as "artist" | "title"].push(value.trim());
    }
  } catch {
    /* A damaged block must not stop the audio. */
  }
  return [found.artist.join(", "), found.title.join(", ")].filter(Boolean).join(" - ");
}

export class OggFlac {
  /** Seconds of audio that `take` returns. */
  ready = 0;
  /** The name of each track, with the second of audio where it starts. */
  tracks: { start: number; name: string }[] = [];
  /** What `take` returned so far. The user of this class removes what it no longer needs. */
  frames: Measured[] = [];
  #rest: Bytes = new Uint8Array();
  #serial: number | undefined;
  #partial: Uint8Array[] = [];
  #info = "";
  #rate = 0;
  #depth = 0;
  #time = 0;
  #sequence = 0;
  #frames: Frame[] = [];
  #segments: Bytes[] = [];
  #pages = new Set<string>();
  #reconnected = false;

  /** Call this before the first data of a new connection. */
  reconnect() {
    this.#rest = new Uint8Array();
    this.#partial = [];
    this.#reconnected = true;
  }

  /** Throws when the stream does not start as Ogg FLAC. */
  push(chunk: Uint8Array) {
    const data = join(this.#rest, chunk);
    const view = new DataView(data.buffer);
    let at = 0;
    while (data.length - at >= 27) {
      if (view.getUint32(at) !== 0x4f676753) {
        if (this.#serial === undefined) throw new Error("Not an Ogg stream");
        at++;
        continue;
      }
      const lacing = at + 27;
      const body = lacing + data[at + 26];
      if (body > data.length) break;
      const lengths = data.subarray(lacing, body);
      const end = lengths.reduce((sum, length) => sum + length, body);
      if (end > data.length) break;
      const serial = view.getUint32(at + 14);
      // Every track can be a new Ogg stream with its own serial number and header.
      if (data[at + 5] & 2 && end - body >= 51 && view.getUint32(body) === 0x7f464c41) {
        this.#serial = serial;
        this.#start(data.slice(body + 17, body + 51));
      } else if (this.#serial === undefined) throw new Error("Not an Ogg FLAC stream");
      else if (serial === this.#serial && this.#isNew(data.subarray(at + 6, at + 26).join()))
        this.#page(data, body, lengths, Boolean(data[at + 5] & 1));
      at = end;
    }
    this.#rest = data.slice(at);
  }

  /** The segments to append, in order. */
  take() {
    this.#close();
    const segments = this.#segments;
    this.#segments = [];
    this.ready = 0;
    return segments;
  }

  /** Stations begin a new connection with audio from the last seconds, often the same pages again. */
  #isNew(page: string) {
    if (this.#reconnected && this.#pages.has(page)) return false;
    this.#pages.add(page);
    const [oldest] = this.#pages;
    if (this.#pages.size > 2000) this.#pages.delete(oldest);
    return true;
  }

  #start(info: Uint8Array) {
    this.#close();
    this.#partial = [];
    const rate = (info[10] << 12) | (info[11] << 4) | (info[12] >> 4);
    if (!rate) throw new Error("Unknown sample rate");
    if (this.#rate) this.#time = Math.ceil((this.#time / this.#rate) * rate);
    this.#rate = rate;
    this.#depth = (((info[12] & 1) << 4) | (info[13] >> 4)) + 1;
    // The rest of STREAMINFO differs per track and is not needed for playback.
    const format = info.slice(0, 18).join();
    if (format !== this.#info) this.#segments.push(header(info, rate));
    this.#info = format;
  }

  #page(data: Bytes, body: number, lengths: Uint8Array, continued: boolean) {
    // A listener can join in the middle of a packet. Skip what is left of it.
    let skip = continued && !this.#partial.length;
    if (!continued) this.#partial = [];
    let start = body;
    let end = body;
    for (const length of lengths) {
      end += length;
      if (length === 255) continue;
      const packet = join(...this.#partial, data.subarray(start, end));
      this.#partial = [];
      start = end;
      // Other packets hold metadata, which comes before the audio of a track.
      if (!skip && packet[0] === 0xff && (packet[1] & 0xfe) === 0xf8) {
        const samples = samplesIn(packet);
        this.#frames.push({ data: packet, samples });
        this.ready += samples / this.#rate;
      } else if (!skip && (packet[0] & 0x7f) === 4)
        this.tracks.push({ start: this.#time / this.#rate, name: nameIn(packet) });
      skip = false;
    }
    if (start < end && !skip) this.#partial.push(data.slice(start, end));
  }

  #close() {
    if (!this.#frames.length) return;
    this.#segments.push(fragment(++this.#sequence, this.#time, this.#frames));
    const [depth, rate] = [this.#depth, this.#rate];
    for (const { data, samples } of this.#frames) {
      this.frames.push({
        start: this.#time / rate,
        seconds: samples / rate,
        bytes: data.length,
        depth,
        rate,
        bits: bitsIn(data, depth),
        mid: data[3] >> 4 === 10,
      });
      this.#time += samples;
    }
    this.#frames = [];
  }
}
