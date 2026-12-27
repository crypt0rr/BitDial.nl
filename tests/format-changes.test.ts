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
};
const format = { codec: "FLAC", container: "Ogg", sampleRate: 44100, bitDepth: 16, channels: 2 } as const;
const result: Result = { id: original.id, url: original.url, outcome: "ok", format };
const interval = 6 * 3600000;
function streak() {
  let changes: Change[] = [];
  for (let i = 0; i < 29; i++) changes = trackChanges(changes, i * interval, [original], [result]);
  return changes[0];
}
test("a full week and 29 readings are both required, with no change to unrelated fields", () => {
  const change = streak();
  assert.equal(change.count, 29);
  assert(!proposedFormat(original, { ...change, last: change.last - 1 }));
  assert(!proposedFormat(original, { ...change, count: 28 }));
  assert.deepEqual(proposedFormat(original, change), {
    ...original,
    ...format,
    source: { kind: "measured", reference: "FLAC STREAMINFO", verified: "1970-01-08" },
  });
  assert(!proposedFormat(original, { ...change, format: { ...format, bitDepth: 20 } }));
  assert(!proposedFormat(original, { ...change, format: { codec: "Opus", container: "Ogg" } }));
});
test("lost evidence clears the streak, changed evidence restarts it", () => {
  const change = { ...streak(), proposal: 123 };
  function next(r: Result, stream = original, gap = interval) {
    return trackChanges([change], change.last + gap, [stream], [r]);
  }
  assert.deepEqual(next({ ...result, format: undefined }), []);
  assert.deepEqual(next({ ...result, outcome: "error" }), []);
  assert.deepEqual(next({ ...result, format: { ...format, bitDepth: 24, sampleRate: 192000 } }), []);
  const url = "https://example.org/new";
  for (const [first] of [
    next({ ...result, url }, { ...original, url }),
    next(result, { ...original, channels: 1 }),
    next({ ...result, format: { ...format, sampleRate: 48000 } }),
    next(result, original, interval * 3),
  ]) {
    assert.equal(first.count, 1);
    assert.equal(first.proposal, undefined);
  }
  assert.equal(next(result)[0].proposal, 123);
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
