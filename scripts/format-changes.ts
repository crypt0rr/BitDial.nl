import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { type Stream, streamSchema } from "../src/lib/catalog.ts";
import { differences, formatSchema } from "./audio-format.ts";
import type { Result } from "./monitor.ts";

export const changeSchema = z.object({
  id: z.string(),
  url: z.string(),
  baseline: z.string(),
  format: formatSchema,
  // The bits in use, when these are what changed and not the format.
  bits: z.int().positive().optional(),
  first: z.int(),
  last: z.int(),
  count: z.int().positive(),
  proposal: z.int().positive().optional(),
});
export type Change = z.infer<typeof changeSchema>;
const hour = 3600000;
// GitHub delays and drops scheduled runs. Two checks a day with gaps of up to 29 hours are common.
export const maxGap = 36 * hour;
const minReadings = 14;
/** The bits in use when they differ from the catalog, or when the catalog has none for a 24-bit stream. */
function otherBits({ bitDepth, bitsUsed }: Stream, bits: number) {
  // Some encoders make a stream look one bit fuller, and processed audio can wander by a bit.
  return bitDepth > 16 && !(bitsUsed && Math.abs(bitsUsed.bits - bits) <= 1);
}
export function trackChanges(
  previous: Change[],
  now: number,
  streams: Stream[],
  results: Result[],
  until = now,
) {
  const changes: Change[] = [];
  for (const stream of streams) {
    const { id, url, codec, bitDepth, sampleRate, channels, container } = stream;
    const result = results.find((r) => r.id === id && r.url === url);
    const baseline = JSON.stringify([codec, bitDepth, sampleRate, channels, container]);
    const old = previous.find(
      (c) =>
        c.id === id && c.url === url && c.baseline === baseline && now >= c.last && until - c.last <= maxGap,
    );
    if (result?.outcome !== "ok" || !result.format) {
      // A failed or unreadable check says nothing about the format. Keep recent readings.
      if (old) changes.push(old);
      continue;
    }
    const format = result.format;
    const matches = !differences(stream, format).length;
    // A new format comes first. The bits follow once the catalog lists it.
    const bits = matches ? result.audio?.bits : undefined;
    // A sample without bits, such as silence, says nothing about them.
    if (matches && !bits && old?.bits) changes.push(old);
    if (matches && !(bits && otherBits(stream, bits))) continue;
    if (old && old.bits === bits && isDeepStrictEqual(old.format, format)) {
      changes.push({ ...old, last: now, count: old.count + 1 });
    } else {
      changes.push({ id, url, baseline, format, ...(bits && { bits }), first: now, last: now, count: 1 });
    }
  }
  return changes;
}

export function proposedFormat(stream: Stream, change: Change): Stream | undefined {
  if (change.count < minReadings || change.last - change.first < 7 * 24 * hour) return;
  if (
    stream.id !== change.id ||
    stream.url !== change.url ||
    stream.codec !== "FLAC" ||
    change.format.codec !== "FLAC"
  )
    return;
  const date = new Date(change.last).toISOString().slice(0, 10);
  if (change.bits) return { ...stream, bitsUsed: { bits: change.bits, date } };
  // Only propose formats the catalog supports. Other codecs need editorial review.
  const parsed = streamSchema.safeParse({
    ...stream,
    ...change.format,
    // This was measured in the old format.
    ...(stream.bitsUsed && { bitsUsed: undefined }),
    source: { kind: "measured", reference: "FLAC STREAMINFO", verified: date },
  });
  return parsed.data;
}
