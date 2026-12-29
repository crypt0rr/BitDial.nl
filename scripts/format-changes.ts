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
    if (!differences(stream, format).length) continue;
    if (old && isDeepStrictEqual(old.format, format)) {
      changes.push({ ...old, last: now, count: old.count + 1 });
    } else {
      changes.push({ id, url, baseline, format, first: now, last: now, count: 1 });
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
  // Only propose formats the catalog supports. Other codecs need editorial review.
  const parsed = streamSchema.safeParse({
    ...stream,
    ...change.format,
    source: {
      kind: "measured",
      reference: "FLAC STREAMINFO",
      verified: new Date(change.last).toISOString().slice(0, 10),
    },
  });
  return parsed.data;
}
