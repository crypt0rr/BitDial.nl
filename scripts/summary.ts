import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { presets } from "../src/lib/catalog.ts";
import { folder, readCatalog } from "./catalog.ts";

const base = process.argv[2];
if (!/^[a-f0-9]{40}([a-f0-9]{24})?$/.test(base)) throw new Error("Expected a base SHA");
const dir = mkdtempSync(join(tmpdir(), "bitdial-"));
try {
  const before = execFileSync("git", ["ls-tree", base, folder]).length > 0;
  if (before) {
    const tar = join(dir, "base.tar");
    execFileSync("git", ["archive", `--output=${tar}`, base, folder]);
    execFileSync("tar", ["-xf", tar, "-C", dir]);
  }
  // The base passed its own schema when it merged. Checking it against this revision
  // would block a schema migration and its revert.
  const old = before ? readCatalog(dir, false) : [],
    current = readCatalog();
  console.log("## Catalog changes\n");
  for (const p of presets) {
    const count = (entries: typeof old) => entries.filter((e) => p.matches(e.stream)).length;
    console.log(`- ${p.name} · ${count(old)} → ${count(current)}`);
  }
  const changes: string[] = [];
  for (const entry of current) {
    const previous = old.find((e) => e.stream.id === entry.stream.id);
    const { id, url } = entry.stream;
    if (!previous || previous.stream.url !== url)
      changes.push(`${previous ? "New URL" : "Added"} · ${id} · review ${new URL(url).host}`);
    else if (!isDeepStrictEqual(previous.station, entry.station)) changes.push(`Changed · ${id}`);
    // The filename is the public page address. See CONTRIBUTING.md.
    const [from, to] = [previous ?? entry, entry].map((e) => `/stations/${basename(e.path, ".json")}/`);
    if (from !== to) changes.push(`**Page address changed** · ${id} · ${from} → ${to}`);
  }
  const removed = old.filter((e) => !current.some((c) => c.stream.id === e.stream.id));
  for (const { stream } of removed) changes.push(`Archived or removed · ${stream.id}`);
  if (removed.length >= 3 && removed.length >= old.length / 10)
    console.log("\n**Review bulk removal before merging.**");
  console.log(`\n${changes.length ? changes.map((c) => `- ${c}`).join("\n") : "No stream changes."}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
