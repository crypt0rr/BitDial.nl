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
    if (op === "GET issues") return Response.json([issue]);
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
  await h.publish(results, start + 36 * hour);
  assert.equal(h.state().changes?.[0].count, 2);
  h.env.GITHUB_RUN_ID = "6";
  await h.publish(results, start + 48 * hour + 1);
  assert.equal(h.state().changes?.[0].count, 1);
});
