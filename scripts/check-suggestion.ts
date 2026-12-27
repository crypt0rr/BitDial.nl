import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stationEdit, suggest } from "./suggestion.ts";

const { GITHUB_EVENT_PATH, GITHUB_OUTPUT, RUNNER_TEMP } = process.env;
if (!GITHUB_EVENT_PATH || !GITHUB_OUTPUT || !RUNNER_TEMP) throw new Error("Requires an issue event");
const { issue } = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8"));
const { message, path, station, observation } = await suggest(issue.body ?? "");
// Keep issue text and the stream URL out of the workflow outputs.
appendFileSync(GITHUB_OUTPUT, `message=${message}\n`);
if (path) {
  const { json, digest } = stationEdit(path, station);
  writeFileSync(path, json);
  execFileSync("git", ["add", "--", path]);
  const patch = execFileSync("git", ["diff", "--cached", "--", path]);
  writeFileSync(join(RUNNER_TEMP, "station.patch"), patch);
  appendFileSync(GITHUB_OUTPUT, `path=${path}\n`);
  appendFileSync(GITHUB_OUTPUT, `validated=${JSON.stringify({ observation, digest })}\n`);
}
