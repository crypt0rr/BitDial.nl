import assert from "node:assert/strict";
import dns from "node:dns";
import { once } from "node:events";
import { createServer as createWebServer, type IncomingMessage } from "node:http";
import { type AddressInfo, createServer, isIP } from "node:net";
import { Readable } from "node:stream";
import test from "node:test";
import { readCatalog } from "../scripts/catalog.ts";
import {
  advance,
  eligible,
  type History,
  historySchema,
  probe,
  publicLookup,
  type Result,
  requestMetadata,
  resultSchema,
  scan,
} from "../scripts/monitor.ts";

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
test("96 hours and five consecutive missing results are both required", () => {
  const outcomes = ["404", "410", "404", "404", "410"] as const;
  const day = 86400000;
  assert(eligible(sequence([...outcomes], day).failures[0]));
  assert(!eligible(sequence([...outcomes], day - 1).failures[0]));
  assert(!eligible(sequence([...outcomes]).failures[0]));
  assert(!eligible(sequence(["410", "404"], 4 * day).failures[0]));
  assert(!eligible(sequence([...outcomes, "denied", "404"], day).failures[0]));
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
    [401, "", "denied"],
    [403, "", "denied"],
    [451, "", "denied"],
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
test("an unrequested protocol switch fails one stream, not the scan", { timeout: 5000 }, async (t) => {
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", () =>
      socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: upgrade\r\nUpgrade: websocket\r\n\r\n"),
    );
  }).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const local = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  const results = await scan([s], empty, (stream) =>
    probe(stream, (_url, signal) => requestMetadata(local, signal)),
  );
  assert.deepEqual(
    results.map((r) => r.outcome),
    ["error"],
  );
});
test("a failed check keeps a short cause that is safe to publish", async () => {
  for (const [statusCode, type, outcome, reason] of [
    [503, "", "error", "HTTP 503"],
    [451, "", "denied", "HTTP 451"],
    [404, "", "404", undefined],
    [200, "", "unexpected", "no media type"],
    [200, "text/`@someone`\u00e9<b>", "unexpected", "text/__someone___b_"],
    [200, "a".repeat(500), "unexpected", "a".repeat(50)],
  ] as const) {
    const response = Object.assign(Readable.from([]), { statusCode, headers: { "content-type": type } });
    const result = resultSchema.parse(await probe(s, async () => response as unknown as IncomingMessage));
    assert.deepEqual([result.outcome, result.reason], [outcome, reason]);
  }
  for (const [error, reason] of [
    [Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }), "ENOTFOUND"],
    [new Error("Non-public address"), "Non-public address"],
    [new Error("<script>"), "_script_"],
    [new Error(""), "unknown"],
  ] as const) {
    const result = resultSchema.parse(await probe(s, () => Promise.reject(error)));
    assert.deepEqual([result.outcome, result.reason], ["error", reason]);
  }
});
test("a server can postpone checks for a day at most", async () => {
  const day = 86400000;
  for (const [value, pause] of [
    ["600", 600000],
    ["31536000", day],
    ["9".repeat(400), day],
    ["Fri, 31 Dec 9999 23:59:59 GMT", day],
    ["0", undefined],
    ["Wed, 01 Jan 2020 00:00:00 GMT", undefined],
    ["soon", undefined],
  ] as const) {
    const before = Date.now();
    const { retryAt } = await probe(
      s,
      async () =>
        Object.assign(Readable.from([]), {
          statusCode: 503,
          headers: { "retry-after": value },
        }) as IncomingMessage,
    );
    if (pause === undefined) assert.equal(retryAt, undefined, value);
    else assert(retryAt && retryAt >= before + pause && retryAt <= Date.now() + pause, value);
  }
  const history = sequence(["limited"]);
  history.failures[0].retryAt = Date.now() + 2 * day;
  const [result] = await scan([s], history, async ({ id, url }) => ({ id, url, outcome: "ok" }));
  assert.equal(result.outcome, "ok");
});
test("a scan contacts eight hosts at once and never one host twice", async () => {
  const streams = Array.from({ length: 24 }, (_, i) => ({
    ...s,
    id: `stream-${i}`,
    url: `https://radio${i % 12}.example.org/${i}`,
  }));
  const busy: string[] = [];
  let most = 0;
  const results = await scan(streams, empty, async ({ id, url }) => {
    const { hostname } = new URL(url);
    assert(!busy.includes(hostname));
    most = Math.max(most, busy.push(hostname));
    await new Promise(setImmediate);
    busy.splice(busy.indexOf(hostname), 1);
    return { id, url, outcome: "ok" };
  });
  assert.equal(results.length, streams.length);
  assert.equal(most, 8);
});
test("offer every public address of a host and never a private one", (t) => {
  let answer: string[] = [];
  t.mock.method(dns, "lookup", (...args: unknown[]) => {
    const callback = args.at(-1) as (error: null, found: dns.LookupAddress[]) => void;
    callback(
      null,
      answer.map((address) => ({ address, family: isIP(address) })),
    );
  });
  const resolve = (all: boolean) => {
    let reply: unknown[] = [];
    publicLookup("radio.example.org", { all }, (...args) => {
      reply = args;
    });
    return reply;
  };
  answer = ["127.0.0.1", "93.184.216.34", "fd00::1", "2606:2800:220:1::1"];
  assert.deepEqual(resolve(true)[1], [
    { address: "93.184.216.34", family: 4 },
    { address: "2606:2800:220:1::1", family: 6 },
  ]);
  assert.deepEqual(resolve(false), [null, "93.184.216.34", 4]);
  answer = ["10.0.0.1", "169.254.169.254", "::ffff:127.0.0.1"];
  assert.match(String(resolve(true)[0]), /Non-public address/);
});
test("a hostname that resolves to a private address never receives a request", async (t) => {
  let requests = 0;
  const server = createWebServer((_request, response) => {
    requests++;
    response.end();
  }).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  t.mock.method(dns, "lookup", (...args: unknown[]) => {
    const [, { all }, callback] = args as [string, { all?: boolean }, (...reply: unknown[]) => void];
    callback(null, ...(all ? [[{ address: "127.0.0.1", family: 4 }]] : ["127.0.0.1", 4]));
  });
  const url = `http://radio.example.org:${(server.address() as AddressInfo).port}/live.flac`;
  const result = await probe({ id: "rebinding", url });
  assert.equal(requests, 0);
  assert.deepEqual([result.outcome, result.reason], ["error", "Non-public address"]);
});
test("every kind of redirect is followed for at most three steps", async () => {
  for (const statusCode of [301, 302, 303, 307, 308])
    for (const [steps, outcome] of [
      [3, "404"],
      [4, "unexpected"],
    ] as const) {
      const visited: string[] = [];
      const result = await probe(s, async ({ pathname }) => {
        const more = visited.push(pathname) <= steps;
        return Object.assign(Readable.from([]), {
          statusCode: more ? statusCode : 404,
          headers: more ? { location: `/${visited.length}` } : {},
        }) as unknown as IncomingMessage;
      });
      assert.equal(result.outcome, outcome, `${statusCode} after ${steps} steps`);
      assert.deepEqual(visited.slice(1), ["/1", "/2", "/3"]);
    }
});
test("four missing checks, a postponed check or an outage of a quarter never qualify a stream", () => {
  const streams = Array.from({ length: 8 }, (_, i) => ({
    ...s,
    id: `stream-${i}`,
    url: `https://radio${i}.example.org/live`,
  }));
  const readings = (down: number, outcome: Result["outcome"]): Result[] =>
    streams.map(({ id, url }, i) => ({ id, url, outcome: i < down ? outcome : "ok" }));
  let history: History = empty;
  for (let run = 1; run <= 4; run++) {
    const next = advance(history, String(run), run * 2 * 86400000, streams, readings(1, "404"));
    assert(next);
    history = next;
  }
  const [failure] = history.failures;
  assert.equal(failure.missing, 4);
  assert(!eligible(failure));
  const postponed = advance(history, "5", 10 * 86400000, streams, readings(1, "deferred"));
  assert.deepEqual(postponed?.failures, [failure]);
  assert.equal(advance(history, "5", 10 * 86400000, streams, readings(2, "404")), null);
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

test("audio streaks require matching faults, five checks, a day and the seven-day observation window", () => {
  const state = sequence(["silent", "silent", "silent", "silent", "silent"]);
  assert.equal(state.audioStarted, 0);
  assert(!eligible(state.failures[0], state.audioStarted));
  assert(eligible(state.failures[0], -6 * 86400000));
  assert(
    !eligible(
      sequence(["stalled", "stalled", "stalled", "stalled", "stalled"], 100).failures[0],
      -8 * 86400000,
    ),
  );
  assert.equal(sequence(["silent", "stalled", "undecodable"]).failures[0].missing, 1);
  // GitHub often leaves 12 to 29 hours between scheduled runs.
  assert.equal(sequence(["silent", "silent", "silent"], 29 * 3600000).failures[0].missing, 3);
  assert.equal(sequence(["silent", "silent"], 37 * 3600000).failures[0].missing, 1);
  assert.equal(sequence(["silent", "ok"]).failures.length, 0);
  const next = { ...s, id: "two" };
  assert.equal(
    advance(
      empty,
      "paused",
      1,
      [s, next],
      [s, next].map(({ id, url }) => ({ id, url, outcome: "silent" })),
    ),
    null,
  );
});

test("a pause breaks no streak, and lasting audio faults do not hold back other streams", () => {
  const day = 86400000;
  const streams = Array.from({ length: 8 }, (_, i) => ({
    ...s,
    id: `s${i}`,
    url: `https://radio${i}.fm/live`,
  }));
  const lossy = { codec: "MP3" } as const;
  const run = (history: History, now: number, faults: Record<string, Partial<Result>>) =>
    advance(
      history,
      String(now),
      now,
      streams,
      streams.map(({ id, url }) => ({ id, url, outcome: "ok", ...faults[id] })),
    );
  const steady = { s0: { outcome: "silent" }, s1: { format: lossy } } as const;
  const before = run(empty, 0, steady);
  assert(before);
  // Two quiet days follow, because a quarter of the streams is unavailable.
  const paused = { ...before, pausedSince: day / 4 };
  assert.equal(run(paused, 2 * day, { ...steady, s2: { outcome: "error" } }), null);
  const after = run(paused, 2 * day, steady);
  assert.equal(after?.failures[0].missing, 2);
  assert.equal(after?.changes?.[0].count, 2);
  assert.equal(after?.pausedSince, undefined);
  // After three days a missing stream counts again. The audio faults may come from the decoder.
  const many = { s3: { outcome: "stalled" }, s4: { outcome: "stalled" }, s5: { outcome: "404" } } as const;
  const lasting = run({ ...empty, pausedSince: 0 }, 3 * day, many);
  assert.deepEqual(
    lasting?.failures.map((f) => f.id),
    ["s5"],
  );
  assert.deepEqual(
    lasting?.recent?.map((r) => r.id),
    ["s5"],
  );
  assert.equal(lasting?.pausedSince, 0);
});

test("a stream that keeps failing in different ways stays one failure", () => {
  const [f] = sequence(["stalled", "error", "silent", "404", "stalled", "limited"]).failures;
  assert.equal(f.count, 6);
  assert.equal(f.first, 0);
  assert.equal(f.missing, 0);
  // Only the latest unbroken fault counts toward an archive proposal.
  const [g] = sequence(["error", "silent", "silent", "error", "stalled", "stalled"]).failures;
  assert.deepEqual([g.count, g.missing, g.missingSince], [6, 2, 4 * sixHours]);
});

test("an audio streak that an earlier version recorded keeps its archive proposal", () => {
  const history = sequence(["silent", "silent", "silent", "silent", "silent"]);
  // Those versions left missing at zero for audio faults.
  Object.assign(history.failures[0], { missing: 0, proposal: 7 });
  const next = advance(history, "new", 5 * sixHours, [s], [{ id: s.id, url: s.url, outcome: "silent" }]);
  assert.deepEqual([next?.failures[0].missing, next?.failures[0].proposal], [6, 7]);
});

test("after a revert, state from the newer version loses only what this version cannot read", () => {
  const { failures } = JSON.parse(JSON.stringify(sequence(["404", "404"])));
  const later = { ...failures[0], id: "later", outcome: "later-outcome" };
  const state = {
    lastRun: "2",
    later: true,
    failures: [{ ...failures[0], later: true }, later],
    changes: [],
  };
  assert.deepEqual(historySchema.parse(state), { lastRun: "2", failures, changes: [] });
});

test("audio retries are batched and one bad sample cannot trigger escalation", async () => {
  const streams = [s, { ...s, id: "two" }, { ...s, id: "three" }];
  let waits = 0;
  const results = await scan(
    streams,
    empty,
    async ({ id, url }) => ({
      id,
      url,
      outcome: waits === 0 || id === "three" ? "silent" : id === "two" ? "stalled" : "ok",
    }),
    async () => {
      waits++;
    },
  );
  assert.equal(waits, 1);
  assert.deepEqual(
    results.map((r) => r.outcome),
    ["ok", "error", "silent"],
  );
});
