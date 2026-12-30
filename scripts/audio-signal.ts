import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { z } from "zod";
import { bitsUsed, OggFlac } from "../src/lib/ogg-flac.ts";

export const levelsSchema = z.strictObject({
  rms: z.number().min(-160).max(0).nullable(),
  peak: z.number().min(-160).max(0).nullable(),
  silenceMs: z.int().min(0).max(20000),
  // The bits that the audio fills most of the time. Unknown for silence and for native FLAC.
  bits: z.int().min(1).max(32).optional(),
});
export type Levels = z.infer<typeof levelsSchema>;
export const audioFailures = ["silent", "stalled", "undecodable"] as const;
export type AudioFailure = (typeof audioFailures)[number];
export function audioFailure(value: string): value is AudioFailure {
  return audioFailures.some((reason) => reason === value);
}
export const level = (value: number | null) => (value === null ? "−∞" : value.toFixed(1));
export function measurements(audio: Levels) {
  return [
    ["Average (RMS)", `${level(audio.rms)} dBFS`],
    ["Peak", `${level(audio.peak)} dBFS`],
    ["Longest silence", `${(audio.silenceMs / 1000).toFixed(3)} s`],
  ];
}

const rate = 48000;
const frames = 20 * rate;
const limit = 40 * 1024 * 1024;
const db = (v: number) => (v === 0 ? null : Number((20 * Math.log10(v)).toFixed(1)));

// Measure interleaved PCM without downmixing. A frame is quiet only when
// every channel is below -60 dBFS. Never keep a recording or parse FFmpeg logs.
export function decode(input: Readable, header: Buffer, channels: number, signal: AbortSignal) {
  return new Promise<{ outcome: "ok" | AudioFailure; audio?: Levels }>((resolve, reject) => {
    const child = spawn(
      "ffmpeg",
      [
        "-nostdin",
        "-loglevel",
        "error",
        "-max_alloc",
        "33554432",
        "-protocol_whitelist",
        "pipe",
        "-f",
        header.toString("ascii", 0, 4) === "OggS" ? "ogg" : "flac",
        "-codec_whitelist",
        "flac",
        "-threads",
        "1",
        "-c:a",
        "flac",
        "-probesize",
        "32768",
        "-analyzeduration",
        "100000",
        "-i",
        "pipe:0",
        "-map",
        "0:a:0",
        "-af",
        `aresample=${rate},atrim=end_sample=${frames}`,

        "-ac",
        String(channels),
        "-f",
        "s16le",
        "pipe:1",
      ],
      { stdio: ["pipe", "pipe", "ignore"], env: { PATH: process.env.PATH } },
    );
    let size = header.length;
    let count = 0,
      sum = 0,
      peak = 0,
      quiet = 0,
      longest = 0;
    let remainder = Buffer.alloc(0);
    const stride = 2 * channels;
    function stop() {
      input.unpipe(child.stdin);
      child.kill("SIGKILL");
    }
    // Reads the frame headers of an Ogg stream. Native FLAC does not tell where a frame begins.
    const flac = header.toString("ascii", 0, 4) === "OggS" ? new OggFlac() : undefined;
    function measure(chunk: Buffer) {
      try {
        flac?.push(chunk);
        flac?.take();
      } catch {
        // The decoder decides whether the audio is fine.
      }
    }
    measure(header);
    function bound(chunk: Buffer) {
      size += chunk.length;
      measure(chunk);
      if (size > limit) stop();
    }
    child.on("error", reject);
    // A decoder may finish before the source. EPIPE is expected then.
    child.stdin.on("error", () => input.unpipe(child.stdin));
    child.stdout.on("data", (chunk: Buffer) => {
      const data = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
      let i = 0;
      while (i + stride <= data.length && count < frames) {
        let max = 0;
        for (let c = 0; c < channels; c++, i += 2) {
          const value = data.readInt16LE(i) / 32768;
          sum += value * value;
          max = Math.max(max, Math.abs(value));
        }
        peak = Math.max(peak, max);
        quiet = max < 0.001 ? quiet + 1 : 0;
        longest = Math.max(longest, quiet);
        count++;
      }
      if (count === frames) stop();
      else remainder = Buffer.from(data.subarray(i));
    });
    child.once("close", () => {
      input.unpipe(child.stdin);
      input.off("data", bound);
      input.off("error", stop);
      signal.removeEventListener("abort", stop);
      if (count < frames) {
        resolve({ outcome: signal.aborted || count || size === header.length ? "stalled" : "undecodable" });
        return;
      }
      const bits = bitsUsed(flac?.frames ?? []);
      resolve({
        outcome: longest >= 18 * rate ? "silent" : "ok",
        audio: {
          rms: db(Math.sqrt(sum / (count * channels))),
          peak: db(peak),
          silenceMs: Math.floor((longest * 1000) / rate),
          ...(bits && { bits }),
        },
      });
    });
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) return stop();
    child.stdin.write(header);
    input.once("error", stop);
    input.on("data", bound);
    input.pipe(child.stdin);
  });
}
