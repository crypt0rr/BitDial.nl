import type { Readable } from "node:stream";
import { z } from "zod";
import type { Stream } from "../src/lib/catalog.ts";

export const formatSchema = z.union([
  z.strictObject({
    codec: z.literal("FLAC"),
    container: z.enum(["Native FLAC", "Ogg"]),
    sampleRate: z.int().min(1).max(1048575),
    bitDepth: z.int().min(4).max(32),
    channels: z.int().min(1).max(8),
  }),
  z.strictObject({ codec: z.enum(["Opus", "Vorbis"]), container: z.literal("Ogg") }),
  // Identified by MIME type. A listener joins these streams between frames, without a header.
  z.strictObject({ codec: z.enum(["MP3", "AAC"]) }),
]);
export type Format = z.infer<typeof formatSchema>;

// RFC 9639 §§8.2 and 10.1. Stop at the end of the first metadata block.
// A native header is 42 bytes. The Ogg mapping adds a 28-byte page header
// and 9-byte mapping prefix. Never request the next packet or any frames.
export function readFormat(
  input: Readable,
  signal: AbortSignal,
  capture?: (header: Buffer, complete: boolean) => void,
): Promise<Format | undefined> {
  return new Promise((resolve) => {
    const header = Buffer.alloc(79);
    let offset = 0;
    let target = 4;
    function finish(format?: Format, complete = true) {
      input.off("readable", inspect);
      input.off("end", stop);
      input.off("close", stop);
      input.off("error", stop);
      signal.removeEventListener("abort", stop);
      capture?.(header.subarray(0, offset), complete);
      resolve(format);
    }
    // The reply ended or timed out before the header could be judged.
    function stop() {
      finish(undefined, false);
    }
    function inspect() {
      while (offset < target) {
        const part = input.read(target - offset) as Buffer | null;
        if (!part) return;
        offset += part.copy(header, offset);
        if (offset < target) continue;
        if (target === 4) {
          const signature = header.toString("latin1", 0, 4);
          if (signature === "fLaC") target = 8;
          else if (signature === "OggS") target = 28;
          else return finish();
        } else if (target === 28) {
          if (header[4] !== 0 || header[5] !== 2 || header[26] !== 1 || header[27] < 9) return finish();
          target = 37;
        } else if (target === 37) {
          if (header.toString("latin1", 28, 36) === "OpusHead" && header[27] >= 19)
            return finish({ codec: "Opus", container: "Ogg" });
          if (header.toString("latin1", 28, 35) === "\x01vorbis" && header[27] === 30)
            return finish({ codec: "Vorbis", container: "Ogg" });
          if (header[27] !== 51 || header.toString("latin1", 28, 35) !== "\x7fFLAC\x01\x00") return finish();
          target = 45;
        } else if (target === 8 || target === 45) {
          if (
            header.toString("latin1", target - 8, target - 4) !== "fLaC" ||
            (header[target - 4] & 127) !== 0 ||
            header.readUIntBE(target - 3, 3) !== 34
          )
            return finish();
          target += 34;
        } else {
          const fields = header.readUInt32BE(target - 34 + 10);
          const format = formatSchema.safeParse({
            codec: "FLAC",
            container: target === 42 ? "Native FLAC" : "Ogg",
            sampleRate: fields >>> 12,
            channels: ((fields >>> 9) & 7) + 1,
            bitDepth: ((fields >>> 4) & 31) + 1,
          });
          return finish(format.data);
        }
      }
    }
    if (signal.aborted || input.destroyed || input.readableEnded) return stop();
    signal.addEventListener("abort", stop, { once: true });
    input.once("error", stop);
    input.once("end", stop);
    input.once("close", stop);
    input.on("readable", inspect);
    inspect();
  });
}

export function differences(expected: Stream, observed: Format) {
  if (observed.codec !== expected.codec) return [`codec ${expected.codec} → ${observed.codec}`];
  if (observed.codec !== "FLAC") return [];
  const changes: string[] = [];
  if (expected.bitDepth !== observed.bitDepth)
    changes.push(`bit depth ${expected.bitDepth} → ${observed.bitDepth} bits`);
  if (expected.sampleRate !== observed.sampleRate)
    changes.push(`sample rate ${expected.sampleRate} → ${observed.sampleRate} Hz`);
  if (expected.channels !== null && expected.channels !== observed.channels)
    changes.push(`channels ${expected.channels} → ${observed.channels}`);
  if (expected.container && expected.container !== observed.container)
    changes.push(`container ${expected.container} → ${observed.container}`);
  return changes;
}
