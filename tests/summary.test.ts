import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { folder, readCatalog } from "../scripts/catalog.ts";

const [{ station: first, stream }] = readCatalog();
const station = { ...first, streams: [stream] };
const file = (name: string) => join(folder, `${name}.json`);

// Commit one station as the base of a change, then summarize the edited folder against it.
function repository(t: TestContext, record: object, twin?: object) {
  const cwd = mkdtempSync(join(tmpdir(), "bitdial-summary-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (command: string, args: string[]) =>
    execFileSync(command, args, { cwd, encoding: "utf8", stdio: "pipe" });
  const identity = [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "-c",
    "commit.gpgsign=false",
  ];
  mkdirSync(join(cwd, folder), { recursive: true });
  writeFileSync(join(cwd, file("old-name")), JSON.stringify(record));
  if (twin) writeFileSync(join(cwd, file("twin")), JSON.stringify(twin));
  run("git", ["init", "--quiet"]);
  run("git", ["add", "."]);
  run("git", [...identity, "commit", "--quiet", "--message=base"]);
  const base = run("git", ["rev-parse", "HEAD"]).trim();
  return { cwd, summary: () => run(process.execPath, [resolve("scripts/summary.ts"), base]) };
}

test("a base written for another schema can be summarized while the current catalog stays strict", (t) => {
  // A field and spellings that this revision refuses, as in the revert of a schema change.
  const genres = ["Hip-Hop", "hip hop"];
  const { cwd, summary } = repository(t, { ...station, genres, city: "Arnhem" });
  assert.throws(summary, /Unrecognized key/);
  writeFileSync(join(cwd, file("old-name")), JSON.stringify(station));
  assert.match(summary(), new RegExp(`All lossless · 1 → 1[^]*- Changed · ${stream.id}\\n`));
});

test("a base with two stations of one name can be summarized", (t) => {
  const twin = { ...station, streams: [{ ...stream, id: "twin", url: "https://radio.example.org/twin" }] };
  const { cwd, summary } = repository(t, station, twin);
  assert.throws(summary, /Two stations are called/);
  writeFileSync(join(cwd, file("twin")), JSON.stringify({ ...twin, name: "Another name" }));
  assert.match(summary(), /All lossless · 2 → 2.*- Changed · twin\n$/s);
});

test("the summary shows a page address that changes with a renamed file", (t) => {
  const { cwd, summary } = repository(t, station);
  assert.match(summary(), /No stream changes/);
  renameSync(join(cwd, file("old-name")), join(cwd, file("new-name")));
  assert.match(summary(), /Page address changed.* · \/stations\/old-name\/ → \/stations\/new-name\//);
});

test("a mistake in a record is reported with its file and field", (t) => {
  const { cwd, summary } = repository(t, station);
  writeFileSync(
    join(cwd, file("old-name")),
    JSON.stringify({ ...station, streams: [{ ...stream, codec: "Flac" }] }),
  );
  assert.throws(summary, /Check src\/data\/stations\/old-name\.json\n.+\n.+ at streams\[0\]\.codec/);
  writeFileSync(join(cwd, file("old-name")), "{");
  assert.throws(summary, /Check src\/data\/stations\/old-name\.json\nSyntaxError/);
});
