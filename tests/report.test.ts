import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { readCatalog } from "../scripts/catalog.ts";
import { type Change, trackChanges } from "../scripts/format-changes.ts";
import type { Pull } from "../scripts/github.ts";
import { advance, type History, type Result } from "../scripts/monitor.ts";
import { issueBody, readState, report } from "../scripts/report.ts";

const streams = readCatalog().map((e) => e.stream);
const [a, b, c] = streams.filter((s) => !s.restriction);
const hour = 3600000;
const start = Date.UTC(2026, 1, 1);
const repo = "test/directory";
// GitHub shows each ::warning line of a test run as a real annotation.
const log = test.mock.method(console, "log", () => {});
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
  // Daily checks, so that run 4 completes the 96 hours before an archive proposal.
  for (let i = 0; i < 4; i++)
    state = advance(state, String(i), start + (i - 3) * 24 * hour, streams, readings(ids)) as History;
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
  const tracking = [issue];
  const alerts: { number: number; title: string; body: string }[] = [];
  const comments: string[] = [];
  const pulls: Pull[] = [];
  const files = new Map<string, string>();
  const calls: string[] = [];
  const branches = new Set<string>();
  const fail = new Map<string, number>();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.split(`/repos/${repo}/`)[1];
    const op = `${init.method} ${path}`;
    calls.push(op);
    const failures = fail.get(op) ?? 0;
    if (failures) {
      fail.set(op, failures - 1);
      return Response.json({}, { status: 503 });
    }
    const data = JSON.parse(String(init.body ?? "{}"));
    if (op === "GET issues") return Response.json([...tracking, ...alerts]);
    if (op === "POST issues" && data.title === issue.title) {
      tracking.push(Object.assign(issue, { body: data.body }));
      state = readState(issue.body);
      return Response.json(issue);
    }
    if (op === "POST issues") {
      assert.equal(alerts.length, 0);
      alerts.push({ number: 6, ...data });
      return Response.json(alerts[0]);
    }
    if (op === "POST issues/6/comments") return Response.json({ id: comments.push(data.body) });
    if (op === "PATCH issues/6") {
      if (data.state === "closed") alerts.pop();
      else Object.assign(alerts[0], data);
      return Response.json({});
    }
    if (op === "GET commits/main") return Response.json({ sha: "base" });
    if (op === "PATCH issues/5") {
      issue.body = data.body;
      state = readState(issue.body);
      return Response.json(issue);
    }
    if (op === "GET pulls") return Response.json(pulls);
    if (op === "POST git/refs") {
      assert(!branches.has(data.ref));
      branches.add(data.ref);
      return Response.json({});
    }
    if (op.startsWith("PUT contents/")) {
      files.set(path.slice("contents/".length), Buffer.from(data.content, "base64").toString());
      return Response.json({});
    }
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
    tracking,
    alerts,
    comments,
    branches,
    pulls,
    files,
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
  h.fail.set("POST pulls", 1);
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
  h.fail.set("PATCH issues/5", 1);
  await assert.rejects(h.publish(), /503/);
  assert.equal(h.state().failures[0].missing, 4);
  assert.equal(h.branches.size, 0);
});
test("failed close cannot discard a recovery", async (t) => {
  const h = setup(t);
  await h.publish();
  h.env.GITHUB_RUN_ID = "5";
  h.fail.set("PATCH pulls/100", 1);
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
  assert.match(
    String(log.mock.calls.at(-1)?.arguments[0]),
    /^::warning title=Stream format review::Mismatched formats 1 · /,
  );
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
  for (let i = 9; i <= 25; i++) {
    h.env.GITHUB_RUN_ID = String(i);
    await h.publish();
    assert.equal(h.pulls.length, i < 25 ? 0 : 1);
  }
  h.pulls.pop();
  h.env.GITHUB_RUN_ID = "26";
  await h.publish();
  assert.equal(h.pulls.length, 0);
});

test("a stream that keeps dropping out is reported as unstable, also in its archive PR", async (t) => {
  const h = setup(t, []);
  async function publish(from: number, to: number, down: (run: number) => boolean) {
    for (let run = from; run <= to; run++) {
      h.env.GITHUB_RUN_ID = String(run);
      // Daily checks after run 16, so that five of them reach the 96 hours.
      const at = start + (Math.min(run, 16) * 6 + Math.max(run - 16, 0) * 24) * hour;
      await h.publish(readings(down(run) ? [a.id] : []), at);
    }
  }
  await publish(4, 15, (run) => run % 2 === 1);
  assert.match(h.issue.body, new RegExp(`Unstable\\*\\* · ${a.id} · unavailable in 6 of the last 11 checks`));
  await publish(16, 21, (run) => run > 16);
  assert.match(h.pulls[0].body ?? "", /`x\.x\.x\.x\.x\.x\.xxxxx`/);
  // The archive candidate itself is listed instead.
  assert.doesNotMatch(h.issue.body, /Unstable/);
  await publish(22, 50, () => false);
  assert.doesNotMatch(h.issue.body, /Unstable/);
  assert.deepEqual(h.state().recent, []);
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
    head: { ref: `bitdial-archive/${restricted.id}/${start - 72 * hour}/3`, repo: { full_name: repo } },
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

test("the report names a waiting period, a known restriction and an archived stream", async (t) => {
  const restricted = streams.find((s) => s.restriction) ?? a;
  const h = setup(t, [restricted.id]);
  const old = h.state();
  old.failures.push(
    { ...old.failures[0], id: b.id, url: b.url },
    { ...old.failures[0], id: "archived-flac" },
  );
  h.issue.body = `<!-- state:${Buffer.from(JSON.stringify(old)).toString("base64")} -->`;
  h.issue.created_at = new Date(start).toISOString();
  await h.publish(readings().map((r) => (r.id === restricted.id ? { ...r, outcome: "denied" } : r)));
  assert.match(h.issue.body, /Archive proposals start 2026-02-15 · /);
  assert.match(h.issue.body, new RegExp(`^Recovered — ${b.id}$`, "m"));
  assert.match(h.issue.body, /^Archived, removed or replaced — archived-flac$/m);
  if (restricted.restriction) assert(h.issue.body.includes(`- **Restricted** · ${restricted.id} · denied`));
});

test("the first scan opens the tracking issue", async (t) => {
  const h = setup(t);
  h.tracking.length = 0;
  h.issue.body = "";
  await h.publish();
  assert.equal(h.tracking.length, 1);
  assert.equal(h.state().failures[0].missing, 1);
  assert.equal(h.pulls.length, 0);
});

test("archive PRs wait until the tracking issue is 14 days old", async (t) => {
  const h = setup(t);
  h.issue.created_at = new Date(start + 24 * hour - 14 * 24 * hour + 1).toISOString();
  await h.publish();
  assert.equal(h.pulls.length, 0);
  h.env.GITHUB_RUN_ID = "5";
  await h.publish();
  assert.match(h.issue.body, /Archive proposals enabled/);
  assert.equal(h.pulls.length, 1);
});

test("a run that saves nothing explains why", async (t) => {
  const h = setup(t);
  log.mock.resetCalls();
  await h.publish();
  await h.publish();
  h.env.GITHUB_RUN_ID = "5";
  await h.publish(undefined, start);
  // Rerun a workflow whose release has been replaced since.
  h.env.GITHUB_SHA = "older";
  h.env.GITHUB_RUN_ATTEMPT = "2";
  await h.publish();
  assert.deepEqual(
    log.mock.calls.map((c) => String(c.arguments[0]).match(/::notice title=Scan not used::([^.]+)/)?.[1]),
    ["This run was already saved", "A newer scan was already saved", "A newer commit is on main"],
  );
});

test("a stream that recovers during a merge is mentioned again when it fails later", async (t) => {
  const h = setup(t);
  await h.publish();
  assert.equal(h.alerts.length, 1);
  h.env.GITHUB_SHA = "older";
  for (let run = 5; run <= 10; run++) {
    h.env.GITHUB_RUN_ID = String(run);
    if (run === 10) h.env.GITHUB_SHA = "base";
    await h.publish(readings(run === 5 ? [] : [a.id]));
  }
  assert.equal(h.comments.length, 1);
});

test("a rerun cannot undo a pause that a later scan reported", async (t) => {
  const h = setup(t);
  h.fail.set("PATCH issues/5", 1);
  await assert.rejects(h.publish(), /503/);
  h.env.GITHUB_RUN_ID = "5";
  await h.publish([]);
  const paused = h.issue.body;
  assert.match(paused, /Monitoring paused/);
  h.env.GITHUB_RUN_ID = "4";
  h.env.GITHUB_RUN_ATTEMPT = "2";
  await h.publish();
  assert.equal(h.issue.body, paused);
});

test("a merge during a scan keeps its counts and leaves mentions and PRs to the next run", async (t) => {
  const h = setup(t);
  h.env.GITHUB_SHA = "older";
  await h.publish();
  assert.equal(h.state().failures[0].missing, 5);
  assert.equal(h.state().proposalsPending, undefined);
  assert.deepEqual(h.calls, ["GET issues", "GET commits/main", "PATCH issues/5"]);
  h.env.GITHUB_SHA = "base";
  h.env.GITHUB_RUN_ID = "5";
  await h.publish();
  assert.equal(h.state().failures[0].missing, 6);
  assert.equal(h.alerts.length, 1);
  assert.equal(h.pulls.length, 1);
});

test("a failed proposal lookup can retry from the saved issue", async (t) => {
  const h = setup(t);
  h.fail.set("GET pulls", 2);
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
  assert.match(h.alerts[0].body, /^@test .*silent · 29 checks/s);
  assert.equal(h.comments.length, 0);
  assert.match(h.pulls[0].body ?? "", /29 consecutive audio checks.*@test Please review/s);
  assert.doesNotMatch(h.pulls[0].body ?? "", /404|410/);
  h.env.GITHUB_RUN_ID = "33";
  await h.publish(readings());
  assert.equal(h.alerts.length, 0);
  assert.equal(h.pulls.length, 0);
  assert.equal(h.state().failures.length, 0);
});

test("the owner hears once about every stream that needs a person", async (t) => {
  const h = setup(t, []);
  const restricted = streams.find((s) => s.restriction);
  const refused: Record<string, Partial<Result>> = restricted
    ? { [restricted.id]: { outcome: "denied" } }
    : {};
  const publish = async (run: number, changed: Record<string, Partial<Result>>) => {
    h.env.GITHUB_RUN_ID = String(run);
    await h.publish(
      readings().map((r) => (changed[r.id] ? { id: r.id, url: r.url, ...changed[r.id] } : r) as Result),
    );
  };
  const down = { ...refused, [a.id]: { outcome: "error" } } as const;
  // The first full day ends with run 8. A failed request is repeated without losing the scan.
  for (let run = 4; run <= 8; run++) {
    if (run === 8) h.fail.set("POST issues", 1);
    await publish(run, down);
    assert.equal(h.alerts.length, 0);
  }
  await publish(9, down);
  assert.match(h.alerts[0].body, new RegExp(`^@test .*\\*\\*${a.id}\\*\\* · error · 6 checks since`, "s"));
  if (restricted) assert(!h.alerts[0].body.includes(`**${restricted.id}**`));
  // A stream that turned lossy never gets a proposal, so it needs a person too.
  const more = { ...down, [b.id]: { outcome: "ok", format: { codec: "MP3" } } } as const;
  for (let run = 10; run <= 16; run++) await publish(run, more);
  assert.equal(h.comments.length, 1);
  assert.match(h.comments[0], new RegExp(`^@test .*\\*\\*${b.id}\\*\\* · now MP3 · 5 checks since`, "s"));
  assert(!h.comments[0].includes(`**${a.id}**`));
  assert(h.alerts[0].body.includes(a.id) && h.alerts[0].body.includes(b.id));
  // The owner closes the issue by hand. It only comes back for a stream that was not in it.
  h.alerts.pop();
  const third = { ...more, [c.id]: { outcome: "error" } } as const;
  for (let run = 17; run <= 20; run++) {
    await publish(run, third);
    assert.equal(h.alerts.length, 0);
  }
  await publish(21, third);
  assert(h.alerts[0].body.includes(a.id) && h.alerts[0].body.includes(c.id));
  assert.equal(h.comments.length, 1);
  await publish(22, refused);
  assert.equal(h.alerts.length, 0);
});

test("an open review issue with the first title is renamed and mentions the owner", async (t) => {
  const h = setup(t, []);
  const results = readings().map((r) => (r.id === a.id ? { ...r, outcome: "silent" as const } : r));
  for (const run of [4, 5, 6]) {
    // The previous version opened its issue in the third run and did not mention anyone.
    if (run === 6)
      h.alerts.push({
        number: 6,
        title: "BitDial audio signal needs review",
        body: `- **${a.id}** · silent`,
      });
    h.env.GITHUB_RUN_ID = String(run);
    await h.publish(results);
  }
  assert.equal(h.alerts[0].title, "BitDial streams need review");
  assert.match(h.comments[0], new RegExp(`^@test .*\\*\\*${a.id}\\*\\* · silent`, "s"));
});

test("a paused run names the unavailable streams, warns after a day and ends after three", async (t) => {
  const h = setup(t, []);
  const down = streams.slice(0, Math.ceil(streams.length / 3)).map((s) => s.id);
  const since = new Date(start + 24 * hour).toISOString();
  for (let run = 4; run <= 15; run++) {
    h.env.GITHUB_RUN_ID = String(run);
    await h.publish(readings(down));
    assert(h.issue.body.includes(`paused since ${since}`));
    assert.equal(h.alerts.length, run < 8 ? 0 : 1);
  }
  for (const id of down) assert(h.issue.body.includes(`${id} 404`));
  assert(h.alerts[0].body.includes(`**Monitoring** · paused since ${since}`));
  assert.deepEqual(h.state().failures, []);
  // An outage that lasts is real. Later runs count it, without a new pause.
  for (const run of [16, 17]) {
    h.env.GITHUB_RUN_ID = String(run);
    await h.publish(readings(down));
    assert.doesNotMatch(h.issue.body, /paused/);
    assert(h.issue.body.includes(`unavailable since ${since}`));
    assert.equal(h.state().failures[0].count, run - 15);
    // The review issue stays open until the outage is over, without a second mention.
    assert(h.alerts[0].body.includes(`**Monitoring** · many streams unavailable since ${since}`));
  }
  assert.equal(h.comments.length, 0);
  h.env.GITHUB_RUN_ID = "18";
  await h.publish(readings());
  assert.equal(h.state().pausedSince, undefined);
  assert.equal(h.alerts.length, 0);
});

test("one failed check stays out of the review issue while an outage pauses the counts", async (t) => {
  const h = setup(t, []);
  const [once, ...others] = streams.map((s) => s.id);
  await h.publish(readings([once]));
  for (let run = 5; run <= 10; run++) {
    h.env.GITHUB_RUN_ID = String(run);
    await h.publish(readings(others.slice(0, Math.ceil(streams.length / 3))));
  }
  assert.match(h.issue.body, new RegExp(`\\*\\*Retry\\*\\* · ${once} `));
  assert.match(h.alerts[0].body, /Monitoring/);
  assert(!h.alerts[0].body.includes(once));
});

test("the tracking issue stays within GitHub's limit when a large catalog fails", () => {
  const failures: History["failures"] = Array.from({ length: 600 }, (_, i) => ({
    id: `station-${i}-flac`,
    url: `https://radio${i}.example.org/live.flac`,
    outcome: "error",
    reason: "ERR_TLS_CERT_ALTNAME_INVALID",
    first: start,
    last: start + i,
    count: 12,
    missing: 0,
    missingSince: start,
  }));
  const state: History = {
    lastRun: "1",
    failures,
    recent: failures.map(({ id, url }) => ({ id, url, checks: "x".repeat(28) })),
  };
  const lines = failures.map(
    (f) => `- **Review** · ${f.id} · error (\`${f.reason}\`) · 12 checks since 2026-02-01`,
  );
  const body = issueBody(lines.join("\n\n"), state);
  assert(body.length <= 65536);
  assert.match(body, /station-0-flac.*too long for an issue/s);
  assert.deepEqual(readState(body), state);
  // A small state stays readable for an older version after a revert.
  assert.match(issueBody("All good", { lastRun: "1", failures: [] }), /^All good\n\n<!-- state:eyJ/);
});

test("an archive PR changes only the status of the missing stream", async (t) => {
  const h = setup(t);
  await h.publish();
  const entry = readCatalog().find((e) => e.stream.id === a.id);
  assert.ok(entry);
  const before = readFileSync(entry.path, "utf8");
  const after = h.files.get(entry.path) ?? "";
  const lines = after.split("\n");
  const removed = before.split("\n").filter((line) => !lines.includes(line));
  // The status line changes, and the line before the new field can gain a comma.
  assert(removed.length <= 2, `Unrelated lines changed:\n${removed.join("\n")}`);
  const { streams: variants, ...station } = JSON.parse(before);
  const archive = { date: "2026-02-02", reason: "Repeated HTTP 404" };
  assert.deepEqual(JSON.parse(after), {
    ...station,
    streams: variants.map((s: typeof a) => (s.id === a.id ? { ...s, status: "archived", archive } : s)),
  });
  assert.match(h.pulls[0].body ?? "", /5 consecutive 404\/410 results since 2026-01-29.*Lossless-Radio/s);
});

test("a week of equal readings opens one format PR, which a close or a recovery retires", async (t) => {
  const h = setup(t, []);
  h.env.ARCHIVE_PROPOSALS = "false";
  h.env.FORMAT_PROPOSALS = "true";
  const entry = readCatalog().find((e) => e.stream.codec === "FLAC");
  assert.ok(entry);
  const { id, bitDepth } = entry.stream;
  const format = {
    codec: "FLAC",
    container: "Ogg",
    sampleRate: 44100,
    bitDepth: bitDepth === 16 ? 24 : 16,
    channels: 2,
  } as const;
  const results = readings().map((r) => (r.id === id ? { ...r, format } : r));
  let changes: Change[] = [];
  for (let i = 0; i < 28; i++) changes = trackChanges(changes, start + i * 6 * hour, streams, results);
  h.issue.body = issueBody("", { lastRun: "27", failures: [], changes });
  const publish = (run: number, found = results) => {
    h.env.GITHUB_RUN_ID = String(run);
    return h.publish(found);
  };
  await publish(28);
  assert.equal(h.pulls[0].head.ref, `bitdial-format/${id}/${start}/28-1`);
  assert.match(
    h.pulls[0].body ?? "",
    /bit depth .* bits.*29 consistent .* 2026-02-01.* 2026-02-08.*Lossless-Radio, 24-bit-Radio/s,
  );
  const proposed = JSON.parse(h.files.get(entry.path) ?? "").streams.find((s: typeof a) => s.id === id);
  const source = { kind: "measured", reference: "FLAC STREAMINFO", verified: "2026-02-08" };
  // The bits in use were measured in the old format.
  const { bitsUsed: _, ...stream } = entry.stream;
  assert.deepEqual(proposed, { ...stream, ...format, source });
  await publish(29);
  assert.equal(h.pulls.length, 1);
  // The owner closes the PR. It must not come back.
  const [closed] = h.pulls.splice(0);
  await publish(30);
  assert.equal(h.pulls.length, 0);
  // After a recovery the monitor closes its own PR and nothing else.
  h.pulls.push(
    closed,
    { ...closed, number: 201, head: { ...closed.head, repo: { full_name: "other/fork" } } },
    { ...closed, number: 202, head: { ...closed.head, ref: "renovate/routine-updates" } },
    { ...closed, number: 203, body: null },
  );
  await publish(31, readings());
  assert.deepEqual(
    h.pulls.map((p) => p.number),
    [201, 202, 203],
  );
  assert.deepEqual(h.state().changes, []);
});

test("a week of equal samples opens one PR for the bits in use", async (t) => {
  const h = setup(t, []);
  h.env.ARCHIVE_PROPOSALS = "false";
  h.env.FORMAT_PROPOSALS = "true";
  const entry = readCatalog().find((e) => e.stream.bitsUsed?.bits === 24);
  assert.ok(entry);
  const { id } = entry.stream;
  const audio = { rms: -20, peak: -1, silenceMs: 0, bits: 16 };
  const results = readings().map((r) => (r.id === id ? { ...r, audio } : r));
  let changes: Change[] = [];
  for (let i = 0; i < 28; i++) changes = trackChanges(changes, start + i * 6 * hour, streams, results);
  h.issue.body = issueBody("", { lastRun: "27", failures: [], changes });
  h.env.GITHUB_RUN_ID = "28";
  await h.publish(results);
  assert.equal(h.pulls.length, 1);
  assert.equal(h.pulls[0].head.ref, `bitdial-format/${id}/${start}/28-1`);
  assert.match(
    h.pulls[0].body ?? "",
    /bits in use 24 → 16 of 24\n\n29 consistent samples of 20 seconds from 2026-02-01.* to 2026-02-08.*stay the same/s,
  );
  assert.match(h.issue.body, /29 consistent readings of 16 bits in use since 2026-02-01/);
  const proposed = JSON.parse(h.files.get(entry.path) ?? "").streams.find((s: typeof a) => s.id === id);
  assert.deepEqual(proposed, { ...entry.stream, bitsUsed: { bits: 16, date: "2026-02-08" } });
});
