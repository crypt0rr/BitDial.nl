import { lookup } from "node:dns";
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { z } from "zod";
import { publicIP, publicURL, type Stream } from "../src/lib/catalog.ts";
import { differences, formatSchema, readFormat } from "./audio-format.ts";

import { changeSchema, trackChanges } from "./format-changes.ts";

const outcome = z.enum(["ok", "404", "410", "denied", "limited", "unexpected", "error", "deferred"]);
export const resultSchema = z.strictObject({
  id: z.string(),
  url: z.string(),
  outcome,
  redirectsToHttp: z.literal(true).optional(),
  retryAt: z.int().optional(),
  format: formatSchema.optional(),
});
export type Result = z.infer<typeof resultSchema>;
export const scanSchema = z.strictObject({
  run: z.string().min(1),
  observedAt: z.int().positive().max(8640000000000000),
  results: resultSchema.array(),
});
const failure = resultSchema.extend({
  first: z.int(),
  last: z.int(),
  count: z.int(),
  missing: z.int(),
  missingSince: z.int(),
  proposal: z.int().positive().optional(),
});
export const historySchema = z.strictObject({
  lastRun: z.string(),
  observedAt: z.int().optional(),
  proposalsPending: z.boolean().optional(),
  failures: z.array(failure),
  changes: z.array(changeSchema).optional(),
});
export type History = z.infer<typeof historySchema>;
const day = 86400000;
export const eligible = (f: z.infer<typeof failure>) => f.missing >= 5 && f.last - f.missingSince >= day;

export function advance(history: History, run: string, now: number, streams: Stream[], results: Result[]) {
  const matches = (s: Stream, r: Result) => s.id === r.id && s.url === r.url;
  const unavailable = results.filter((r) => r.outcome !== "ok" && r.outcome !== "deferred");
  const incomplete =
    results.length !== streams.length || streams.some((s) => !results.some((r) => matches(s, r)));
  const widespread =
    unavailable.length >= streams.length / 4 &&
    new Set(unavailable.map((r) => new URL(r.url).hostname)).size > 1;
  if (incomplete || widespread || history.lastRun === run) return null;
  const failures: History["failures"] = [];
  for (const r of results) {
    if (r.outcome === "ok") continue;
    const old = history.failures.find((f) => f.id === r.id && f.url === r.url);
    if (r.outcome === "deferred") {
      if (old) failures.push(old);
      continue;
    }
    const missing = r.outcome === "404" || r.outcome === "410";
    failures.push({
      ...r,
      first: old?.first ?? now,
      proposal: missing && old?.missing ? old.proposal : undefined,
      last: now,
      count: (old?.count ?? 0) + 1,
      missing: missing ? (old?.missing ?? 0) + 1 : 0,
      missingSince: missing && old?.missing ? old.missingSince : now,
    });
  }
  return {
    lastRun: run,
    observedAt: now,
    failures,
    changes: trackChanges(history.changes ?? [], now, streams, results),
  };
}

// Resolve and validate at connection time, including each redirect. Never reuse sockets.
function requestMetadata(url: URL, signal: AbortSignal) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const get = url.protocol === "https:" ? httpsGet : httpGet;
    get(
      url,
      {
        signal,
        agent: false,
        // Some Icecast servers return padding for Range requests.
        headers: {
          "User-Agent": "BitDial.nl/1.0 (format check)",
          "Accept-Encoding": "identity",
          "Icy-MetaData": "0",
        },
        lookup(host, options, callback) {
          lookup(host, { family: options.family, all: false }, (err, address, family) => {
            if (err || !publicIP(address)) callback(err ?? new Error("Non-public address"), "", 0);
            else if (options.all) callback(null, [{ address, family }]);
            else callback(null, address, family);
          });
        },
      },
      resolve,
    ).on("error", reject);
  });
}
export function classify(status: number, mime: string) {
  if (status === 404 || status === 410) return status === 404 ? "404" : "410";
  if (status === 429) return "limited";
  if ([401, 403, 451].includes(status)) return "denied";
  if (status !== 200 && status !== 206) return "error";
  return /^(audio\/(?!.*(?:mpegurl|scpls))|application\/(?:ogg|flac)\b)/i.test(mime) ? "ok" : "unexpected";
}
export async function probe(stream: Pick<Stream, "id" | "url">, request = requestMetadata): Promise<Result> {
  const { id, url } = stream;
  const signal = AbortSignal.timeout(15000);
  let target = new URL(url);
  let redirectsToHttp = false;
  try {
    for (let redirects = 0; redirects <= 3; redirects++) {
      if (!publicURL(target.href)) break;
      const response = await request(target, signal);
      try {
        const status = response.statusCode ?? 0;
        const { location, "content-type": type, "retry-after": retry } = response.headers;
        if ([301, 302, 303, 307, 308].includes(status) && location) {
          target = new URL(location, target);
          if (target.protocol === "http:" && url.startsWith("https:")) redirectsToHttp = true;
          continue;
        }
        const mime = type?.split(";")[0].trim().toLowerCase() ?? "";

        const outcome = classify(status, mime);
        // Some relays use a generic MIME type. Only accept it with a valid identification header.
        const inspectable = /^(?:(?:audio|application)\/(?:x-)?(?:ogg|flac)|application\/octet-stream)$/.test(
          mime,
        );
        const format =
          (status === 200 || status === 206) && inspectable ? await readFormat(response, signal) : undefined;
        const retryAt =
          retry && (/^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry));
        return {
          id,
          url,
          outcome: format ? "ok" : outcome,
          ...(redirectsToHttp ? { redirectsToHttp } : {}),
          ...(format ? { format } : {}),
          ...(retryAt && Number.isSafeInteger(retryAt) ? { retryAt } : {}),
        };
      } finally {
        response.destroy();
      }
    }
  } catch {
    return { id, url, outcome: "error" };
  }
  return { id, url, outcome: "unexpected" };
}

export async function scan(streams: Stream[], history: History, check = probe) {
  const groups = new Map<string, Stream[]>();
  for (const stream of streams) {
    const host = new URL(stream.url).hostname;
    groups.set(host, [...(groups.get(host) ?? []), stream]);
  }
  const queue = [...groups.values()];
  const results: Result[] = [];
  async function worker() {
    let group = queue.shift();
    while (group) {
      for (const s of group) {
        const previous = history.failures.find((f) => f.id === s.id && f.url === s.url);
        if ((previous?.retryAt ?? 0) > Date.now()) {
          results.push({ id: s.id, url: s.url, outcome: "deferred" });
          continue;
        }
        let result = await check(s);
        // Confirm an archive candidate before passing it to the reporting job.
        if (
          previous &&
          previous.missing >= 4 &&
          (result.outcome === "404" || result.outcome === "410") &&
          !result.retryAt
        )
          result = await check(s);
        results.push(result);
      }
      group = queue.shift();
    }
  }
  await Promise.all(Array.from({ length: 4 }, () => worker()));
  return results;
}

export function formatReport(streams: Stream[], results: Result[]) {
  const playback: string[] = [];
  const mismatches: string[] = [];
  const unknown: string[] = [];
  let matched = 0;
  for (const stream of streams) {
    const result = results.find((r) => r.id === stream.id && r.url === stream.url);
    if (result?.outcome !== "ok") continue;
    if (
      stream.url.startsWith("https:") &&
      Boolean(result.redirectsToHttp) !== Boolean(stream.redirectsToHttp)
    ) {
      const change = result.redirectsToHttp
        ? "HTTPS → HTTP redirect observed. Browser playback may fail."
        : "HTTPS restored. Browser playback may be available.";
      playback.push(`- **${stream.id}** · ${change}`);
    }
    if (!result.format) {
      unknown.push(stream.id);
      continue;
    }
    const changes = differences(stream, result.format);
    if (changes.length) mismatches.push(`- **${stream.id}** · ${changes.join(", ")}`);
    else matched++;
  }
  const skipped = streams.length - matched - mismatches.length - unknown.length;
  const lines = [
    "### Audio specifications",
    `${matched} matched · ${mismatches.length} mismatched · ${unknown.length} unverified · ${skipped} unavailable or skipped`,
  ];
  if (mismatches.length) lines.push("**Review format changes (catalog → observed)**", mismatches.join("\n"));
  if (unknown.length)
    lines.push(`**Unverified** · Missing, unreadable or unsupported metadata for ${unknown.join(", ")}.`);
  if (playback.length)
    lines.push(
      "### Browser playback changes",
      "Verify redirect behavior before editing the catalog.",
      playback.join("\n"),
    );
  return {
    markdown: lines.join("\n\n"),
    matched,
    mismatches: mismatches.length,
    unknown: unknown.length,
    skipped,
  };
}
