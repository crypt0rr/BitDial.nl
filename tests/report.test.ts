import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { readCatalog } from "../scripts/catalog.ts";
import type { Pull } from "../scripts/github.ts";
import { advance, type History, historySchema, type Result } from "../scripts/monitor.ts";
import { report } from "../scripts/report.ts";

const streams = readCatalog().map((e) => e.stream);
const [a, b, c] = streams.filter((s) => !s.restriction);
const hour = 3600000;
const start = Date.UTC(2026, 1, 1);
const repo = "test/directory";
function readings(missing: string[] = []): Result[] {
  return streams.map(({ id, url, codec, container, channels, sampleRate, bitDepth }) =>
    missing.includes(id)
      ? { id, url, outcome: "404" }
      : {
          id,
          url,
          outcome: "ok",
          format:
            codec === "FLAC"
              ? {
                  codec,
                  container: container === "Ogg" ? "Ogg" : "Native FLAC",
                  channels: channels ?? 2,
                  sampleRate,
                  bitDepth,
                }
              : undefined,
        },
  );
}
function setup(t: TestContext, ids = [a.id]) {
  let state: History = { lastRun: "", failures: [] };
  for (let i = 0; i < 4; i++)
    state = advance(state, String(i), start + i * 6 * hour, streams, readings(ids)) as History;
  delete state.observedAt; // Simulate history written before scan timestamps.
  const env: NodeJS.ProcessEnv = {
    GITHUB_SHA: "base",
    GITHUB_REPOSITORY: repo,
    GITHUB_RUN_ID: "4",
    GITHUB_REF: "refs/heads/main",
    GH_TOKEN: "test",
    APP_TOKEN: "app",
    ARCHIVE_PROPOSALS: "true",
  };
  const issue = {
    number: 5,
    title: "BitDial stream availability",
    created_at: new Date(0).toISOString(),
    body: `<!-- state:${Buffer.from(JSON.stringify(state)).toString("base64")} -->`,
  };
  const alerts: { number: number; title: string; body: string }[] = [];
  const pulls: Pull[] = [];
  const calls: string[] = [];
  const branches = new Set<string>();
  const fail = new Set<string>();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.split(`/repos/${repo}/`)[1];
    const op = `${init.method} ${path}`;
    calls.push(op);
    if (fail.delete(op)) return Response.json({}, { status: 503 });
    const data = JSON.parse(String(init.body ?? "{}"));
    if (op === "GET issues") return Response.json([issue, ...alerts]);
    if (op === "POST issues") {
      assert.equal(alerts.length, 0);
      alerts.push({ number: 6, ...data });
      return Response.json(alerts[0]);
    }
    if (op === "PATCH issues/6") {
      if (data.state === "closed") alerts.pop();
      else Object.assign(alerts[0], data);
      return Response.json({});
    }
    if (op === "GET commits/main") return Response.json({ sha: "base" });
    if (op === "PATCH issues/5") {
      issue.body = data.body;
      state = historySchema.parse(
        JSON.parse(Buffer.from(issue.body.split("<!-- state:")[1].split(" ")[0], "base64").toString()),
      );
      return Response.json(issue);
    }
    if (op === "GET pulls") return Response.json(pulls);
    if (op === "POST git/refs") {
      assert(!branches.has(data.ref));
      branches.add(data.ref);
      return Response.json({});
    }
    if (op.startsWith("PUT contents/")) return Response.json({});
    if (op === "POST pulls") {
      const pr = {
        number: 100 + pulls.length,
        user: { type: "Bot" },
        head: { ref: data.head, repo: { full_name: repo } },
        body: data.body,
        html_url: "https://example.org/pr",
      };
      pulls.push(pr);
      return Response.json(pr);
    }
    if (op.startsWith("PATCH pulls/")) {
      const index = pulls.findIndex((p) => path === `pulls/${p.number}`);
      assert(index >= 0);
      assert.equal(data.state, "closed");
      pulls.splice(index, 1);
      return Response.json({});
    }
    throw Error(op);
  });
  return {
    env,
    fail,
    calls,
    alerts,
    branches,
    pulls,
    issue,
    state: () => state,
    publish: (results = readings(ids), observedAt = start + Number(env.GITHUB_RUN_ID) * 6 * hour) =>
      report("publish", env, { run: env.GITHUB_RUN_ID, observedAt, results }),
  };
}

test("missing App access saves the scan and retries proposals only", async (t) => {
  const h = setup(t);
  delete h.env.APP_TOKEN;
  await assert.rejects(h.publish(), /authentication/);
  assert.equal(h.state().failures[0].missing, 5);
  assert.equal(h.state().proposalsPending, true);
  h.env.APP_TOKEN = "app";
  await h.publish();
  await h.publish();
  assert.equal(h.state().failures[0].missing, 5);
  assert.equal(h.state().proposalsPending, undefined);
  assert.equal(h.pulls.length, 1);
});
test("failed PR creation preserves other proposals and recoveries across attempts", async (t) => {
  const h = setup(t, [a.id, b.id, c.id]);
  h.fail.add("POST pulls");
  const results = readings([a.id, b.id]);
  await assert.rejects(h.publish(results), /proposal operations/);
  assert.equal(h.state().failures.length, 2);
  assert.equal(h.state().failures[1].proposal, 100);
  assert.equal(h.pulls.length, 1);
  h.env.GITHUB_RUN_ATTEMPT = "2";
  await h.publish(results);
  assert.equal(h.branches.size, 3);
  assert.equal(h.pulls.length, 2);
  assert.deepEqual(
    h.state().failures.map((f) => f.missing),
    [5, 5],
  );
});
test("issue checkpoint failure stops all proposal writes", async (t) => {
  const h = setup(t);
  h.fail.add("PATCH issues/5");
  await assert.rejects(h.publish(), /503/);
  assert.equal(h.state().failures[0].missing, 4);
  assert.equal(h.branches.size, 0);
});
test("failed close cannot discard a recovery", async (t) => {
  const h = setup(t);
  await h.publish();
  h.env.GITHUB_RUN_ID = "5";
  h.fail.add("PATCH pulls/100");
  await assert.rejects(h.publish(readings()), /proposal operations/);
  assert.deepEqual(h.state().failures, []);
  assert.match(h.issue.body, /close #100/);
  await h.publish(readings());
  assert.equal(h.pulls.length, 0);
});

test("late reporting and A → B → A replays cannot inflate a missing streak", async (t) => {
  const h = setup(t);
  const late = start + 23 * hour;
  await h.publish(undefined, late);
  assert.equal(h.state().observedAt, late);
  assert.equal(h.state().failures[0].missing, 5);
  assert.equal(h.pulls.length, 0);
  h.env.GITHUB_RUN_ID = "5";
  await h.publish(readings());
  const before = h.issue.body;
  h.calls.length = 0;
  h.env.GITHUB_RUN_ID = "4";
  await h.publish(undefined, late);
  assert.equal(h.issue.body, before);
  assert.deepEqual(h.calls, ["GET issues", "GET commits/main"]);
  await assert.rejects(
    report("publish", h.env, { run: "5", observedAt: late, results: readings() }),
    /another workflow/,
  );
});

test("format streak gaps are measured at scan time", async (t) => {
  const h = setup(t, []);
  const results = readings();
  const format = results.find((r) => r.format?.codec === "FLAC")?.format;
  assert(format?.codec === "FLAC");
  format.sampleRate = 48001;
  await h.publish(results, start + 24 * hour);
  h.env.GITHUB_RUN_ID = "5";
  await h.publish(results, start + 60 * hour);
  assert.equal(h.state().changes?.[0].count, 2);
  h.env.GITHUB_RUN_ID = "6";
  await h.publish(results, start + 96 * hour + 1);
  assert.equal(h.state().changes?.[0].count, 1);
});

test("reconcile recoveries missed while disabled without touching unrelated PRs", async (t) => {
  const h = setup(t);
  await h.publish();
  const pr = h.pulls[0];
  h.pulls.push(
    { ...pr, number: 201, head: { ...pr.head, repo: { full_name: "other/fork" } } },
    { ...pr, number: 202, body: null },
    { ...pr, number: 203, user: { type: "User" } },
  );
  h.env.ARCHIVE_PROPOSALS = "false";
  h.env.GITHUB_RUN_ID = "5";
  await h.publish(readings());
  assert.equal(h.pulls.length, 4);
  h.env.ARCHIVE_PROPOSALS = "true";
  h.env.GITHUB_RUN_ID = "6";
  await h.publish(readings());
  assert.deepEqual(
    h.pulls.map((p) => p.number),
    [201, 202, 203],
  );
});

test("paused and deferred scans preserve a PR, denial retires it, a fresh streak can propose", async (t) => {
  const h = setup(t);
  await h.publish();
  const result = readings();
  const target = result.find((r) => r.id === a.id);
  assert(target);
  h.env.GITHUB_RUN_ID = "5";
  await h.publish([]);
  h.env.GITHUB_RUN_ID = "6";
  await h.publish(readings(streams.map((s) => s.id)));
  h.env.GITHUB_RUN_ID = "7";
  target.outcome = "deferred";
  await h.publish(result);
  assert.equal(h.pulls.length, 1);
  h.env.GITHUB_RUN_ID = "8";
  target.outcome = "denied";
  await h.publish(result);
  assert.equal(h.pulls.length, 0);
  assert.equal(h.state().failures[0].proposal, undefined);
  for (let i = 9; i <= 13; i++) {
    h.env.GITHUB_RUN_ID = String(i);
    await h.publish();
  }
  assert.equal(h.pulls.length, 1);
  h.pulls.pop();
  h.env.GITHUB_RUN_ID = "14";
  await h.publish();
  assert.equal(h.pulls.length, 0);
});

test("legacy archive PRs stay linked until the URL changes", async (t) => {
  const h = setup(t);
  await h.publish();
  h.pulls[0].head.ref = `bitdial-archive/${a.id}/4`;
  h.env.GITHUB_RUN_ID = "5";
  await h.publish();
  assert.equal(h.branches.size, 1);
  const old = h.state();
  old.failures[0].url = "https://radio.example.org/previous";
  h.issue.body = `<!-- state:${Buffer.from(JSON.stringify(old)).toString("base64")} -->`;
  h.env.GITHUB_RUN_ID = "6";
  await h.publish();
  assert.equal(h.pulls.length, 0);
  assert.equal(h.state().failures[0].missing, 1);
});

test("a restriction retires an otherwise eligible archive PR", async (t) => {
  const restricted = streams.find((s) => s.restriction);
  if (!restricted) return t.skip("No regionally restricted streams in this catalog");
  const h = setup(t, [restricted.id]);
  h.pulls.push({
    number: 101,
    user: { type: "Bot" },
    head: { ref: `bitdial-archive/${restricted.id}/${start}/3`, repo: { full_name: repo } },
    body: `<!-- bitdial:${restricted.id} -->`,
    html_url: "https://example.org/pr",
  });
  await h.publish();
  assert.equal(h.pulls.length, 0);
  assert.equal(h.branches.size, 0);
});

test("the report says why a stream could not be checked", async (t) => {
  const h = setup(t, []);
  await h.publish(
    readings().map((r) => {
      if (r.id === a.id) return { id: r.id, url: r.url, outcome: "error", reason: "CERT_HAS_EXPIRED" };
      return r.id === b.id ? { id: r.id, url: r.url, outcome: "ok", reason: "audio/ogg" } : r;
    }),
  );
  assert(h.issue.body.includes(`${a.id} · error (\`CERT_HAS_EXPIRED\`) · 1 check since`));
  assert(h.issue.body.includes(`metadata for ${b.id} (\`audio/ogg\`).`));
});

test("the report shows how long a server postpones the next check", async (t) => {
  const h = setup(t, []);
  const retryAt = start + 48 * hour;
  await h.publish(
    readings().map((r) => (r.id === a.id ? { id: r.id, url: r.url, outcome: "limited", retryAt } : r)),
  );
  assert(h.issue.body.includes(`server asked to wait until ${new Date(retryAt).toISOString()}`));
});

test("a failed proposal lookup can retry from the saved issue", async (t) => {
  const h = setup(t);
  h.fail.add("GET pulls");
  await assert.rejects(h.publish(), /503/);
  assert.equal(h.state().failures[0].missing, 5);
  await h.publish();
  assert.equal(h.pulls.length, 1);
  assert.equal(h.state().failures[0].missing, 5);
});

test("persistent silence opens one alert, waits a week to propose archival and recovers", async (t) => {
  const h = setup(t, []);
  const results = readings();
  const silent = results.find((r) => r.id === a.id);
  assert(silent);
  silent.outcome = "silent";
  silent.audio = { rms: null, peak: null, silenceMs: 20000 };
  for (let i = 0; i <= 28; i++) {
    h.env.GITHUB_RUN_ID = String(i + 4);
    await h.publish(results);
    assert.equal(h.alerts.length, i < 2 ? 0 : 1);
    assert.equal(h.pulls.length, i < 28 ? 0 : 1);
  }
  assert.match(h.alerts[0].body, /silent/);
  assert.match(h.pulls[0].body ?? "", /29 consecutive audio checks/);
  assert.doesNotMatch(h.pulls[0].body ?? "", /404|410/);
  h.env.GITHUB_RUN_ID = "33";
  await h.publish(readings());
  assert.equal(h.alerts.length, 0);
  assert.equal(h.pulls.length, 0);
  assert.equal(h.state().failures.length, 0);
});
