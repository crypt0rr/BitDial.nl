import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test, { type TestContext } from "node:test";
import { readCatalog } from "../scripts/catalog.ts";
import { publishSuggestion } from "../scripts/publish-suggestion.ts";
import { stationEdit, suggest } from "../scripts/suggestion.ts";

const repo = "owner/bitdial";
const base = "a".repeat(40);
const branch = "bitdial-suggestion/7/42-1";
const [original] = readCatalog();
const audio = { rms: -18.4, peak: -2.1, silenceMs: 300 };
const format = { codec: "FLAC", container: "Ogg", channels: 2, sampleRate: 96000, bitDepth: 24 } as const;

async function checked(replacement = false) {
  const name = replacement ? original.station.name : "BitDial Fixture 423";
  const target = replacement ? original.stream.id : "_No response_";
  const body = `### Station name

${name}

### Stream URL

https://radio.example.org/fixture423.flac

### Replaces stream ID

${target}

### Additional details

Untrusted free text @example`;
  const result = await suggest(body, undefined, async () => ({
    outcome: "ok",
    audio,
    format,
    verified: "2026-01-01",
  }));
  assert.ok(result.path);
  const { json, digest } = stationEdit(result.path, result.station);
  const event = {
    action: "labeled",
    label: { name: "check-stream" },
    issue: { number: 7, body, state: "open" },
  };
  const validated = JSON.parse(JSON.stringify({ observation: result.observation, digest }));
  const options = { repo, base, run: "42", attempt: "1", token: "read", app: "write", event, validated };
  return { options, json, path: result.path };
}

function github(t: TestContext, body: string) {
  const data = {
    current: {
      user: { type: "User", login: "Radio-Fan", id: 12345 } as unknown,
      body,
      state: "open",
      labels: [{ name: "check-stream" }],
    },
    latest: base,
    pulls: [] as { number: number; head: { ref: string; repo: { full_name: string } } }[],
    rejectWrite: false,
  };
  const writes: { path: string; method: string; payload: Record<string, string> }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const prefix = `https://api.github.com/repos/${repo}/`;
    assert.ok(url.startsWith(prefix));
    const path = url.slice(prefix.length);
    const auth = new Headers(init.headers).get("authorization");
    if (path === "issues/7" || path === "commits/main") {
      assert.equal(auth, "Bearer read");
      assert.equal(init.method, "GET");
      return Response.json(path === "issues/7" ? data.current : { sha: data.latest });
    }
    assert.equal(auth, "Bearer write");
    if (path.startsWith("pulls?state=open&")) {
      const page = Number(new URL(url).searchParams.get("page"));
      return Response.json(data.pulls.slice((page - 1) * 100, page * 100));
    }
    writes.push({ path, method: String(init.method), payload: JSON.parse(String(init.body)) });
    if (data.rejectWrite) return new Response(null, { status: 422 });
    return Response.json({ number: 123 });
  });
  return { data, writes };
}

for (const replacement of [false, true]) {
  test(`publish one validated ${replacement ? "replacement" : "new station"} on a review branch`, async (t) => {
    const { options, json, path } = await checked(replacement);
    const { writes } = github(t, options.event.issue.body);
    assert.equal(
      await publishSuggestion(options),
      "Thanks for the suggestion, @Radio-Fan! Opened PR #123 for review.",
    );
    assert.deepEqual(
      writes.map((w) => [w.method, w.path]),
      [
        ["POST", "git/refs"],
        ["PUT", `contents/${path}`],
        ["POST", "pulls"],
      ],
    );
    const [ref, file, pr] = writes.map((w) => w.payload);
    assert.deepEqual(ref, { ref: `refs/heads/${branch}`, sha: base });
    assert.equal(file.branch, branch);
    const trailer = "Co-authored-by: Radio-Fan <12345+Radio-Fan@users.noreply.github.com>";
    assert.equal(file.message, `${pr.title}\n\n${trailer}`);
    assert.equal(
      execFileSync("git", ["interpret-trailers", "--parse"], {
        input: file.message,
        encoding: "utf8",
      }).trim(),
      trailer,
    );
    assert.match(pr.body, /Suggested by @Radio-Fan/);
    assert.doesNotMatch(pr.body, /noreply/);
    assert.deepEqual(Buffer.from(file.content, "base64"), json);
    if (replacement) {
      assert.equal(path, original.path);
      assert.equal(file.sha, execFileSync("git", ["hash-object", "--", path], { encoding: "utf8" }).trim());
    } else assert.ok(!("sha" in file));
    assert.equal(pr.base, "main");
    assert.equal(pr.head, branch);
    assert.match(pr.title, replacement ? /^Replace stream URL for / : /^Add station /);
    assert.match(pr.body, /Closes #7/);
    assert.ok(pr.body.includes("| Format | Ogg FLAC |\n| Bit depth | 24-bit |\n| Sample rate | 96 kHz |"));
    assert.doesNotMatch(pr.body, /Untrusted|@example/);
    assert.match(pr.body, /additional details.*in #7/);
  });
}

test("a pull request mentions additional details only when there are any", async (t) => {
  const { options } = await checked();
  const { issue } = options.event;
  issue.body = issue.body.replace(/Untrusted.*/, "_No response_");
  const { writes } = github(t, issue.body);
  await publishSuggestion(options);
  assert.doesNotMatch(writes[2].payload.body, /additional details/);
});

test("bots, deleted accounts and invalid identities get no attribution", async (t) => {
  const { options } = await checked();
  const { data, writes } = github(t, options.event.issue.body);
  const user = { type: "User", login: "listener", id: 123 };
  for (const identity of [
    null,
    undefined,
    { ...user, type: "Bot" },
    { ...user, login: "ghost" },
    { ...user, login: "bad\nreply=forged" },
    { ...user, id: -1 },
  ]) {
    data.current.user = identity;
    assert.equal(await publishSuggestion(options), "Opened PR #123 for review.");
    const [, file, pr] = writes.splice(0);
    assert.equal(file.payload.message, pr.payload.title);
    assert.doesNotMatch(pr.payload.body, /Suggested by/);
  }
});

test("rechecks find an open PR beyond page one and preserve reviewer edits", async (t) => {
  const { options } = await checked();
  const { data, writes } = github(t, options.event.issue.body);
  data.pulls = Array(100).fill({ number: 1, head: { ref: branch, repo: { full_name: "fork/bitdial" } } });
  data.pulls.push({ number: 789, head: { ref: branch, repo: { full_name: repo } } });
  assert.match((await publishSuggestion(options)) ?? "", /PR #789 is already open.*close that PR.*reapply/);
  assert.deepEqual(writes, []);
});

test("stale main, edits, closure and withdrawn approval prevent writes", async (t) => {
  const { options } = await checked();
  const { data, writes } = github(t, options.event.issue.body);
  data.latest = "b".repeat(40);
  assert.match((await publishSuggestion(options)) ?? "", /reapply/);
  data.latest = base;
  const original = data.current;
  for (const change of [{ body: "different" }, { state: "closed" }, { labels: [] }]) {
    data.current = { ...original, ...change };
    assert.equal(await publishSuggestion(options), undefined);
  }
  assert.deepEqual(writes, []);
});

test("the publisher rejects altered observations, digests and non-approval events", async (t) => {
  const { options } = await checked();
  const { writes } = github(t, options.event.issue.body);
  await assert.rejects(publishSuggestion({ ...options, event: { ...options.event, action: "edited" } }));
  await assert.rejects(
    publishSuggestion({
      ...options,
      validated: { ...options.validated, path: ".github/workflows/validate.yml" },
    }),
  );
  await assert.rejects(
    publishSuggestion({ ...options, validated: { ...options.validated, digest: "0".repeat(64) } }),
    /differs/,
  );
  options.validated.observation.format.bitDepth = 16;
  await assert.rejects(publishSuggestion(options), /differs/);
  assert.deepEqual(writes, []);
});

test("a branch collision stops the workflow before committing or opening a PR", async (t) => {
  const { options } = await checked();
  const { data, writes } = github(t, options.event.issue.body);
  data.rejectWrite = true;
  await assert.rejects(publishSuggestion(options), /git\/refs: 422/);
  assert.equal(writes.length, 1);
});
