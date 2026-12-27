import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import test from "node:test";
import { readCatalog } from "../scripts/catalog.ts";
import { advance, eligible, type History, probe, type Result, scan } from "../scripts/monitor.ts";

const [entry] = readCatalog();
const s = entry.stream;
const empty: History = { lastRun: "", failures: [] };
const sixHours = 21600000;
function sequence(outcomes: Result["outcome"][], step = sixHours) {
  let history = empty;
  for (const [i, outcome] of outcomes.entries()) {
    const next = advance(history, String(i), i * step, [s], [{ id: s.id, url: s.url, outcome }]);
    assert(next);
    history = next;
  }
  return history;
}
test("a full day and five consecutive missing results are both required", () => {
  const outcomes = ["404", "410", "404", "404", "410"] as const;
  assert(eligible(sequence([...outcomes]).failures[0]));
  assert(!eligible(sequence([...outcomes], 100).failures[0]));
  assert(!eligible(sequence(["410", "404"], 86400000).failures[0]));
  assert(!eligible(sequence([...outcomes, "denied", "404"]).failures[0]));
  assert.deepEqual(sequence([...outcomes, "ok"]).failures, []);
});
test("no escalation on incomplete, widespread or duplicate results, reset on URL change", () => {
  const history = sequence(["410"]);
  const other = { ...s, id: "second", url: "https://another.fm/live" };
  assert.equal(advance(history, "0", 10, [s], history.failures), null);
  assert.equal(advance(history, "1", 10, [s], []), null);
  assert.equal(
    advance(
      history,
      "1",
      10,
      [s, other],
      [...history.failures, { id: other.id, url: other.url, outcome: "error" }],
    ),
    null,
  );
  const changed = { ...s, url: other.url };
  assert.equal(
    advance(history, "1", 10, [changed], [{ id: s.id, url: changed.url, outcome: "404" }])?.failures[0].count,
    1,
  );
});
test("response headers, redirects, access errors and backoff with simulated responses", async () => {
  function response(statusCode: number, mime: string, location?: string) {
    return Object.assign(Readable.from([]), {
      statusCode,
      headers: { "content-type": mime, location },
    }) as IncomingMessage;
  }
  for (const [status, mime, outcome] of [
    [200, "audio/flac", "ok"],
    [206, "application/ogg", "ok"],
    [200, "text/html", "unexpected"],
    [403, "", "denied"],
    [429, "", "limited"],
    [503, "", "error"],
  ] as const) {
    assert.equal((await probe(s, async () => response(status, mime))).outcome, outcome);
  }
  let calls = 0;
  const blocked = await probe(s, async () => {
    calls++;
    return response(302, "", "http://127.0.0.1/");
  });
  assert.equal(blocked.outcome, "unexpected");
  assert.equal(calls, 1);
  const history = sequence(["limited"]);
  history.failures[0].retryAt = Date.now() + 10000;
  assert.equal((await scan([s], history, async () => assert.fail()))[0].outcome, "deferred");
});
test("recheck a missing stream before suggesting archival and preserve decisions", async () => {
  const history = sequence(["410", "404", "404", "410"]);
  let calls = 0;
  const [result] = await scan([s], history, async () => ({
    id: s.id,
    url: s.url,
    outcome: ++calls === 1 ? "404" : "ok",
  }));
  assert.equal(result.outcome, "ok");
  assert.equal(calls, 2);
  history.failures[0].proposal = 12;
  assert.equal(advance(history, "new", Date.now(), [s], history.failures)?.failures[0].proposal, 12);
});
