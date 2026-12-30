import assert from "node:assert/strict";
import test from "node:test";
import { readCatalog } from "../scripts/catalog.ts";
import { type Change, proposedFormat, trackChanges } from "../scripts/format-changes.ts";
import { advance, historySchema, type Result } from "../scripts/monitor.ts";
import type { Stream } from "../src/lib/catalog.ts";

const original: Stream = {
  ...readCatalog()[0].stream,
  codec: "FLAC",
  bitDepth: 24,
  sampleRate: 192000,
  channels: 2,
  container: "Ogg",
  bitsUsed: { bits: 24, date: "2026-01-01" },
};
const format = { codec: "FLAC", container: "Ogg", sampleRate: 44100, bitDepth: 16, channels: 2 } as const;
const result: Result = { id: original.id, url: original.url, outcome: "ok", format };
const hour = 3600000;
const interval = 6 * hour;
function streak() {
  let changes: Change[] = [];
  for (let i = 0; i < 29; i++) changes = trackChanges(changes, i * interval, [original], [result]);
  return changes[0];
}
test("a full week and 14 readings are both required, with no change to unrelated fields", () => {
  const change = streak();
  assert.equal(change.count, 29);
  assert(!proposedFormat(original, { ...change, last: change.last - 1 }));
  assert(!proposedFormat(original, { ...change, count: 13 }));
  assert.deepEqual(proposedFormat(original, change), {
    ...original,
    ...format,
    bitsUsed: undefined,
    source: { kind: "measured", reference: "FLAC STREAMINFO", verified: "1970-01-08" },
  });
  assert(!proposedFormat(original, { ...change, format: { ...format, bitDepth: 20 } }));
  assert(!proposedFormat(original, { ...change, format: { codec: "Opus", container: "Ogg" } }));
});
test("runs that GitHub delivers late or not at all still lead to a proposal", () => {
  // Hours between the scheduled runs a public repository received with this cron, 20 to 28 November 2026.
  const gaps = [13.1, 10.8, 12.1, 11.5, 12.9, 12, 16.3, 10, 12.5, 10.1, 13.2, 10.6, 13.2, 11, 12.8];
  let now = 0;
  let changes = trackChanges([], now, [original], [result]);
  for (const gap of gaps) {
    now += gap * hour;
    changes = trackChanges(changes, now, [original], [result]);
  }
  assert.equal(changes[0].count, 16);
  assert(proposedFormat(original, changes[0]));
});
test("missing readings keep recent evidence, changed evidence clears or restarts it", () => {
  const change = { ...streak(), proposal: 123 };
  function next(r: Result, stream = original, gap = interval) {
    return trackChanges([change], change.last + gap, [stream], [r]);
  }
  for (const outcome of ["ok", "error", "deferred"] as const) {
    const missing = { id: original.id, url: original.url, outcome };
    assert.deepEqual(next(missing), [change]);
    assert.deepEqual(next(missing, original, 36 * hour + 1), []);
  }
  assert.deepEqual(next({ ...result, format: { ...format, bitDepth: 24, sampleRate: 192000 } }), []);
  const url = "https://example.org/new";
  for (const [first] of [
    next({ ...result, url }, { ...original, url }),
    next(result, { ...original, channels: 1 }),
    next({ ...result, format: { ...format, sampleRate: 48000 } }),
    next(result, original, 36 * hour + 1),
  ]) {
    assert.equal(first.count, 1);
    assert.equal(first.proposal, undefined);
  }
  assert.equal(next(result)[0].proposal, 123);
});
test("the bits in use are proposed on their own, without a change to the format", () => {
  const same = { ...format, bitDepth: 24, sampleRate: 192000 } as const;
  const reading = (bits?: number, seen: Result["format"] = same): Result => ({
    ...result,
    format: seen,
    audio: { rms: -20, peak: -1, silenceMs: 0, ...(bits && { bits }) },
  });
  const follow = (readings: Result[], stream = original) => {
    let changes: Change[] = [];
    for (const [i, r] of readings.entries()) changes = trackChanges(changes, i * interval, [stream], [r]);
    return changes[0];
  };
  const week = (...bits: (number | undefined)[]) =>
    Array.from({ length: 29 }, (_, i) => reading(bits[i % bits.length]));
  assert.deepEqual(proposedFormat(original, follow(week(16))), {
    ...original,
    bitsUsed: { bits: 16, date: "1970-01-08" },
  });
  // A sample without bits, such as silence, keeps the streak.
  assert.equal(follow(week(16, 16, undefined)).count, 20);
  // The same value, or one bit off, is not a change.
  assert.equal(follow(week(24, 23)), undefined);
  // Audio that wanders never becomes a proposal.
  assert(!proposedFormat(original, follow(week(10, 12))));
  assert.equal(follow([...week(16), reading(24)]), undefined);
  // A stream without a value gets one. Streams of 16 bits need none.
  const { bitsUsed: _, ...unknown } = original;
  assert.equal(proposedFormat(unknown, follow(week(24), unknown))?.bitsUsed?.bits, 24);
  const cd: Stream = { ...unknown, ...format };
  assert.equal(follow([reading(12, format)], cd), undefined);
  // A new format comes first, whatever its bits are.
  const [changed] = [follow([...week(16), reading(16, format)])];
  assert.deepEqual([changed.count, changed.bits, changed.format], [1, undefined, format]);
  // The saved state keeps the value.
  const state = historySchema.parse({ lastRun: "1", failures: [], changes: [follow(week(16))] });
  assert.equal(state.changes?.[0].bits, 16);
});
test("legacy tracking issues upgrade without counting duplicates or incomplete runs", () => {
  const old = historySchema.parse({ lastRun: "old", failures: [] });
  const state = advance(old, "first", interval, [original], [result]);
  assert(state);
  assert.deepEqual(state.failures, []);
  assert.equal(state.changes[0].count, 1);
  assert.equal(advance(state, "first", interval * 2, [original], [result]), null);
  assert.equal(advance(state, "second", interval * 2, [original], []), null);
  assert.equal(historySchema.parse(JSON.parse(JSON.stringify(state))).changes?.[0].count, 1);
});
