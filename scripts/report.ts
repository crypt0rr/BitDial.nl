import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";
import { presets, type Stream } from "../src/lib/catalog.ts";
import { differences } from "./audio-format.ts";
import { audioFailure } from "./audio-signal.ts";
import { readCatalog } from "./catalog.ts";
import { proposedFormat } from "./format-changes.ts";
import { createStationPull, type Pull, repository } from "./github.ts";
import {
  advance,
  eligible,
  explain,
  formatReport,
  type History,
  historySchema,
  scanSchema,
  signalReport,
} from "./monitor.ts";
import { stationEdit } from "./suggestion.ts";

// GitHub refuses an issue above 65,536 characters. Shorten the list for people and never the state.
export function issueBody(text: string, state: History) {
  const json = Buffer.from(JSON.stringify(state));
  // Compress only a large state. After a revert, an older version can still read the others.
  const saved = `<!-- state:${(json.length > 30000 ? deflateSync(json) : json).toString("base64")} -->`;
  const room = 65000 - saved.length;
  const list =
    text.length > room
      ? `${text.slice(0, text.lastIndexOf("\n", room))}\n\n**The list is too long for an issue. The summary of the last check has all of it.**`
      : text;
  return `${list}\n\n${saved}`;
}
export function readState(body?: string): History {
  const saved = body?.match(/<!-- state:([a-zA-Z0-9+/=]+) -->/)?.[1];
  if (!saved) return { lastRun: "", failures: [] };
  const data = Buffer.from(saved, "base64");
  return historySchema.parse(JSON.parse(String(data[0] === 0x78 ? inflateSync(data) : data)));
}

export async function report(mode: string, env: NodeJS.ProcessEnv, artifact?: unknown) {
  const {
    GITHUB_RUN_ATTEMPT: attempt = "1",
    GITHUB_REPOSITORY: repo,
    GITHUB_SHA: sha,
    GITHUB_RUN_ID: run,
    GH_TOKEN: token,
    APP_TOKEN: app,
  } = env;
  if (!repo || !sha || !run || !token || env.GITHUB_REF !== "refs/heads/main")
    throw new Error("Requires main branch workflow");
  const title = "BitDial stream availability";
  const day = 86400000;
  const api = repository(repo, token);
  interface Issue {
    number: number;
    title: string;
    body: string;
    created_at: string;
  }
  const issues = await api<Issue[]>("issues?creator=github-actions%5Bbot%5D&state=open&per_page=100");
  let issue = issues.find((i) => i.title === title);
  const history = readState(issue?.body);
  if (mode === "prepare") {
    writeFileSync("history.json", JSON.stringify(history));
    return;
  }
  if (mode !== "publish") throw new Error("Expected prepare or publish");
  const entries = readCatalog();
  const scan = scanSchema.parse(artifact ?? JSON.parse(readFileSync("results.json", "utf8")));
  if (scan.run !== run) throw new Error("Scan belongs to another workflow run");
  const { results, observedAt: now } = scan;
  const latest = await api<{ sha: string }>("commits/main");
  const retry = history.lastRun === run;
  // The run still succeeds. Explain why the tracking issue stays as it is.
  const skip = (reason: string) =>
    console.log(`::notice title=Scan not used::${reason} The next scheduled run continues from the issue.`);
  // A merge during the scan does not change what the streams sent. A rerun can miss stations added since.
  const moved = latest.sha !== sha;
  if (moved && attempt !== "1") return skip("A newer commit is on main.");
  if (retry) {
    if (!history.proposalsPending || history.observedAt !== now) return skip("This run was already saved.");
  } else if (history.observedAt !== undefined && now <= history.observedAt)
    return skip("A newer scan was already saved.");
  const streams = entries.map((e) => e.stream);
  const next: History | null = retry ? history : advance(history, run, now, streams, results);
  const pausedSince = history.pausedSince ?? now;
  const state: History = next ?? { ...history, observedAt: now, pausedSince };
  const formats = formatReport(streams, results);
  if (formats.mismatches || formats.unknown) {
    console.log(
      `::warning title=Stream format review::Mismatched formats ${formats.mismatches} · Unverified formats ${formats.unknown}. See the run summary.`,
    );
  }
  const lines = [
    `Last check [${new Date(now).toISOString()}](https://github.com/${repo}/actions/runs/${run})`,
  ];
  if (!next) {
    const down = results.filter((r) => r.outcome !== "ok" && r.outcome !== "deferred");
    const hosts = Map.groupBy(down, (r) => new URL(r.url).hostname);
    lines.push(
      `**Monitoring paused since ${new Date(pausedSince).toISOString()} because of an incomplete scan or a widespread outage. Failure counts were preserved.**`,
      `This run checked ${results.length} of ${streams.length} streams. ${down.length} on ${hosts.size} hosts were unavailable.`,
      ...[...hosts].map(
        ([host, list]) => `- ${host} · ${list.map((r) => `${r.id} ${explain(r)}`).join(", ")}`,
      ),
    );
  } else if (state.pausedSince !== undefined)
    lines.push(
      `**Many streams have been unavailable since ${new Date(state.pausedSince).toISOString()}. Counting has resumed.**`,
    );
  // Archive proposals wait two weeks so that the first reports can be reviewed.
  const archiveFrom = (issue ? Date.parse(issue.created_at) : now) + 14 * day;
  const archiveRequested = Boolean(app && env.ARCHIVE_PROPOSALS === "true");
  const archiveEnabled = archiveRequested && now >= archiveFrom;
  const formatEnabled = Boolean(app && env.FORMAT_PROPOSALS === "true");
  const archiveStatus = archiveRequested
    ? `start ${new Date(archiveFrom).toISOString().slice(0, 10)}`
    : "off";
  lines.push(
    `Archive proposals ${archiveEnabled ? "enabled" : archiveStatus} · Format proposals ${formatEnabled ? "enabled" : "off"}. Human approval required.`,
  );
  if (state.audioStarted !== undefined && now - state.audioStarted < 7 * day)
    lines.push(
      `Audio archive proposals are in observation mode until ${new Date(state.audioStarted + 7 * day).toISOString()}.`,
    );
  const changes = state.changes ?? [];
  for (const c of changes)
    lines.push(
      `- **${c.id}** · ${c.count} consistent ${c.bits ? `readings of ${c.bits} bits in use` : "format observations"} since ${new Date(c.first).toISOString()}.`,
    );
  const recovered = history.failures.filter(
    (f) => !state.failures.some((n) => n.id === f.id && n.url === f.url),
  );
  for (const f of recovered) {
    const current = streams.some((s) => s.id === f.id && s.url === f.url);
    lines.push(`${current ? "Recovered" : "Archived, removed or replaced"} — ${f.id}`);
  }
  for (const f of state.failures) {
    const regional = entries.find((e) => e.stream.id === f.id)?.stream.restriction;
    // The catalog already records why this runner is refused.
    const action =
      regional && f.outcome === "denied"
        ? "Restricted"
        : eligible(f, state.audioStarted) && !regional
          ? "Archive candidate"
          : f.last - f.first >= day
            ? "Review"
            : "Retry";
    const pause =
      f.retryAt && f.retryAt > now
        ? ` · server asked to wait until ${new Date(f.retryAt).toISOString()}`
        : "";
    lines.push(
      `- **${action}** · ${f.id} · ${explain(f)} · ${f.count} ${f.count === 1 ? "check" : "checks"} since ${new Date(f.first).toISOString()}${pause}`,
    );
  }
  // Each recovery clears the streak, so a stream that keeps dropping out never reaches a review above.
  for (const { id, checks } of state.recent ?? []) {
    const down = checks.split("x").length - 1;
    const streak = state.failures.find((f) => f.id === id);
    if (down >= 5 && !(streak && streak.last - streak.first >= day))
      lines.push(`- **Unstable** · ${id} · unavailable in ${down} of the last ${checks.length} checks`);
  }
  if (!state.failures.length && next)
    lines.push("All published endpoints returned recognized media headers.");
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `${[...lines, formats.markdown, signalReport(results)].join("\n\n")}\n`,
    );
  const save = async () => {
    const body = issueBody([...lines, formats.markdown].join("\n\n"), state);
    issue = await api<Issue>(issue ? `issues/${issue.number}` : "issues", issue ? "PATCH" : "POST", {
      title,
      body,
    });
  };
  // Edits notify nobody. Mention the owner when the review issue opens and once for each stream added to it.
  // The state keeps the mentioned streams, so an issue that the owner closes by hand stays closed for them.
  // A failure here must not lose the scan. The next one tries again.
  const owner = `@${repo.split("/")[0]}`;
  const notify = async () => {
    const alertTitle = "BitDial streams need review";
    // The first version used another title. Rename such an issue instead of leaving it open for good.
    const alert = issues.find((i) => [alertTitle, "BitDial audio signal needs review"].includes(i.title));
    const due = new Map<string, string>();
    // Never close the issue on a partial scan. An outage that lasts needs a person too.
    const outage = state.pausedSince !== undefined && now - state.pausedSince >= day;
    if (!next && !outage) return;
    if (outage)
      due.set(
        "Monitoring",
        `${next ? "many streams unavailable" : "paused"} since ${new Date(pausedSince).toISOString()}`,
      );
    for (const f of state.failures) {
      const expected =
        f.outcome === "denied" && entries.find((e) => e.stream.id === f.id)?.stream.restriction;
      if (!expected && (f.last - f.first >= day || (audioFailure(f.outcome) && f.missing >= 3)))
        due.set(f.id, `${explain(f)} · ${f.count} checks since ${new Date(f.first).toISOString()}`);
    }
    for (const c of changes)
      if (c.format.codec !== "FLAC" && c.last - c.first >= day)
        due.set(c.id, `now ${c.format.codec} · ${c.count} checks since ${new Date(c.first).toISOString()}`);
    const list = (items: [string, string][]) =>
      items.map(([id, detail]) => `- **${id}** · ${detail}`).join("\n");
    const added = [...due].filter(([id]) => !state.announced?.includes(id));
    const content = {
      title: alertTitle,
      body: [
        `${owner} Please check playback, the broadcaster's website and regional restrictions before archiving or replacing a stream.`,
        list([...due]),
        `[Latest check and audio measurements](https://github.com/${repo}/actions/runs/${run})`,
      ].join("\n\n"),
    };
    if (added.length && alert)
      await api(`issues/${alert.number}/comments`, "POST", {
        body: `${owner} More streams need review.\n\n${list(added)}`,
      });
    else if (added.length) await api("issues", "POST", content);
    // Save before the edit below, which can fail without repeating the mention.
    const changed = added.length || due.size !== (state.announced?.length ?? 0);
    state.announced = due.size ? [...due.keys()] : undefined;
    if (changed) await save();
    if (alert) await api(`issues/${alert.number}`, "PATCH", due.size ? content : { state: "closed" });
  };
  const requested = env.ARCHIVE_PROPOSALS === "true" || env.FORMAT_PROPOSALS === "true";
  // Checkpoint before any App requests. A retry can finish proposals without recounting this scan.
  if (next) next.proposalsPending = (requested && !moved) || undefined;
  await save();
  // This checkout is out of date by now, so a later run mentions the owner and handles PRs.
  if (moved)
    return console.log(
      "::notice title=Mentions and PRs wait::main changed during this scan. The tracking issue has the result, and the next run without a merge continues from it.",
    );
  await notify().catch((error) => console.log(`::warning title=Review issue not updated::${error}`));
  if (!next || !requested) return;
  if (!app) throw new Error("Scan saved but proposal authentication failed");
  const errors: unknown[] = [];
  async function tryProposal<T>(description: string, action: () => Promise<T>) {
    try {
      return await action();
    } catch (error) {
      lines.push(`Proposal operation failed — ${description}. See the Actions run.`);
      errors.push(error);
    }
  }
  const pulls: Pull[] = [];
  for (let page = 1; ; page++) {
    const batch = await api<Pull[]>(`pulls?state=open&base=main&per_page=100&page=${page}`);
    pulls.push(...batch);
    if (batch.length < 100) break;
  }
  const close = (pr: Pull) =>
    tryProposal(`close #${pr.number}`, () => api(`pulls/${pr.number}`, "PATCH", { state: "closed" }, app));
  const propose = (
    entry: (typeof entries)[number],
    branch: string,
    message: string,
    body: string,
    variant: Stream,
  ) =>
    tryProposal(message, async () => {
      const record = JSON.parse(readFileSync(entry.path, "utf8"));
      const target = record.streams.find((s: Stream) => s.id === variant.id);
      Object.assign(target, variant);
      const pr = await createStationPull(api, app, {
        base: sha,
        branch: `${branch}-${attempt}`,
        path: entry.path,
        json: stationEdit(entry.path, record).json,
        title: message,
        body: `${body}\n\n${owner} Please review.`,
      });
      lines.push(pr.html_url);
      return pr.number;
    });
  if (archiveEnabled) {
    // A recovery can happen while proposals are disabled. Reconcile all marked archive
    // PRs against the current streak, including those created before streak-based branches.
    const candidates = new Map(
      state.failures.filter((f) => eligible(f, state.audioStarted)).map((f) => [f.id, f]),
    );
    const retained = new Map<string, Pull>();
    const blocked = new Set<string>();
    for (const pr of pulls) {
      if (pr.user?.type !== "Bot" || pr.head.repo?.full_name !== repo) continue;
      const match = /^bitdial-archive\/([a-z0-9-]+)\/(?:(\d+)\/)?\d+(?:-\d+)?$/.exec(pr.head.ref);
      if (!match || !pr.body?.includes(`<!-- bitdial:${match[1]} -->`)) continue;
      const [, id, since] = match;
      const f = candidates.get(id);
      const stream = streams.find((s) => s.id === id);
      if (results.some((r) => r.id === id && r.outcome === "deferred")) {
        blocked.add(id);
        continue;
      }
      const sameStreak = f && (since ? Number(since) === f.missingSince : f.proposal === pr.number);
      if (sameStreak && stream && stream.url === f.url && !stream.restriction) {
        retained.set(id, pr);
      } else {
        if (!(await close(pr))) blocked.add(id);
        if (f?.proposal === pr.number) delete f.proposal;
      }
    }
    for (const f of candidates.values()) {
      const entry = entries.find((e) => e.stream.id === f.id && e.stream.url === f.url);
      if (!entry || entry.stream.restriction || f.retryAt || blocked.has(f.id)) continue;
      const existing = retained.get(f.id);
      if (existing) {
        f.proposal = existing.number;
        lines.push(existing.html_url);
        continue;
      }
      // A maintainer can decline an archive proposal without it being recreated.
      if (f.proposal) {
        lines.push(`Proposal #${f.proposal} already reviewed.`);
        continue;
      }
      const branch = `bitdial-archive/${f.id}/${f.missingSince}/${run}`;
      const message = `Archive unavailable stream ${f.id}`;
      const evidence = audioFailure(f.outcome)
        ? `${f.missing} consecutive audio checks reported **${f.outcome}** since ${new Date(f.missingSince).toISOString()}. [Inspect the latest measurements](https://github.com/${repo}/actions/runs/${run}) and verify playback independently.`
        : `${f.missing} consecutive 404/410 results since ${new Date(f.missingSince).toISOString()}. Latest HTTP ${f.outcome}.`;
      const affected = presets
        .filter((p) => p.matches(entry.stream))
        .map((p) => p.file)
        .join(", ");
      const recent = next.recent?.find((r) => r.id === f.id && r.url === f.url)?.checks;
      f.proposal = await propose(
        entry,
        branch,
        message,
        `<!-- bitdial:${f.id} -->\n${evidence} Recent checks, oldest first — \`${recent}\`. An x is a failure.\n\nAffected playlists — ${affected}. Check for a replacement URL or regional restriction before approving.`,
        {
          ...entry.stream,
          status: "archived",
          archive: {
            date: new Date(now).toISOString().slice(0, 10),
            reason: audioFailure(f.outcome)
              ? `Repeated audio check failures (${f.outcome})`
              : `Repeated HTTP ${f.outcome}`,
          },
        },
      );
    }
  }
  if (formatEnabled) {
    const prefixFor = (change: (typeof changes)[number]) => `bitdial-format/${change.id}/${change.first}/`;
    const open = pulls.filter(
      (p) =>
        p.head.repo?.full_name === repo &&
        p.head.ref.startsWith("bitdial-format/") &&
        p.body?.includes("<!-- bitdial-format -->"),
    );
    for (const pr of open) {
      if (!changes.some((c) => pr.head.ref.startsWith(prefixFor(c)))) await close(pr);
    }
    for (const change of changes) {
      const entry = entries.find((e) => e.stream.id === change.id);
      if (!entry) continue;
      const updated = proposedFormat(entry.stream, change);
      if (!updated) continue;
      const prefix = prefixFor(change);
      const branch = `${prefix}${run}`;
      const existing = open.find((p) => p.head.ref.startsWith(prefix));
      if (existing) {
        change.proposal = existing.number;
        lines.push(existing.html_url);
        continue;
      }
      if (change.proposal) {
        lines.push(`Proposal #${change.proposal} already reviewed.`);
        continue;
      }
      const affected = presets
        .filter((p) => p.matches(entry.stream) || p.matches(updated))
        .map((p) => p.file);
      const period = `from ${new Date(change.first).toISOString()} to ${new Date(change.last).toISOString()}`;
      const detail = [
        "<!-- bitdial-format -->",
        ...(change.bits
          ? [
              `bits in use ${entry.stream.bitsUsed?.bits ?? "unknown"} → ${change.bits} of ${entry.stream.bitDepth}`,
              `${change.count} consistent samples of 20 seconds ${period}.`,
              "The listed format and the playlists stay the same.",
            ]
          : [
              differences(entry.stream, change.format).join(", "),
              `${change.count} consistent FLAC STREAMINFO readings ${period}.`,
              `Affected playlists — ${affected.join(", ")}. Review the format and any existing station notes before merging.`,
            ]),
        `[Latest check](https://github.com/${repo}/actions/runs/${run})`,
      ].join("\n\n");
      change.proposal = await propose(
        entry,
        branch,
        `Update audio specifications for ${change.id}`,
        detail,
        updated,
      );
    }
  }
  if (!errors.length) delete next.proposalsPending;
  await save();
  if (errors.length) throw new AggregateError(errors, "Scan saved but proposal operations failed");
}

if (import.meta.main) await report(process.argv[2], process.env);
