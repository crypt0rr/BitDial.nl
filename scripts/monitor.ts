import dns from "node:dns";
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { type LookupFunction, setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { publicIP, publicURL, type Stream } from "../src/lib/catalog.ts";
import { differences, type Format, formatSchema, readFormat } from "./audio-format.ts";
import { audioFailure, audioFailures, decode, level, levelsSchema } from "./audio-signal.ts";
import { changeSchema, maxGap, trackChanges } from "./format-changes.ts";

const outcome = z.enum([
  "ok",
  "404",
  "410",
  "denied",
  "limited",
  "unexpected",
  "error",
  "deferred",
  ...audioFailures,
]);
export const resultSchema = z.strictObject({
  id: z.string(),
  url: z.string(),
  outcome,
  // An HTTP status, media type or error code. Shown to people, never used for decisions.
  reason: z
    .string()
    .regex(/^[\w./+ -]{1,50}$/)
    .optional(),
  redirectsToHttp: z.literal(true).optional(),
  retryAt: z.int().optional(),
  format: formatSchema.optional(),
  audio: levelsSchema.optional(),
});
export type Result = z.infer<typeof resultSchema>;
export const explain = ({ outcome, reason }: Pick<Result, "outcome" | "reason">) =>
  reason ? `${outcome} (\`${reason}\`)` : outcome;
// Broadcasters control some of these values. Keep a few plain characters only.
const plain = (value: unknown) =>
  String(value)
    .replace(/[^\w./+ -]/g, "_")
    .slice(0, 50) || "unknown";
export const scanSchema = z.strictObject({
  run: z.string().min(1),
  observedAt: z.int().positive().max(8640000000000000),
  results: resultSchema.array(),
});
// The saved state can come from a newer version that was reverted. Drop fields and entries this version
// does not know, so a revert restarts single counts instead of stopping the monitor.
const known = <T extends z.ZodType>(item: T) =>
  z.array(z.unknown()).transform((list) =>
    list.flatMap((value) => {
      const { success, data } = item.safeParse(value);
      return success ? [data] : [];
    }),
  );
const failure = z.object({
  ...resultSchema.shape,
  first: z.int(),
  last: z.int(),
  count: z.int(),
  missing: z.int(),
  missingSince: z.int(),
  proposal: z.int().positive().optional(),
});
export const historySchema = z.object({
  lastRun: z.string(),
  audioStarted: z.int().optional(),
  observedAt: z.int().optional(),
  pausedSince: z.int().optional(),
  proposalsPending: z.boolean().optional(),
  // Streams for which the owner was mentioned.
  announced: z.array(z.string()).optional(),
  failures: known(failure),
  changes: known(changeSchema).optional(),
  // The last 28 checks of each stream that failed at least once. An x marks a failure.
  recent: known(z.object({ id: z.string(), url: z.string(), checks: z.string() })).optional(),
});
export type History = z.infer<typeof historySchema>;
const day = 86400000;
// Only a repeated definitive fault leads to an archive proposal: a missing stream or one audio fault.
const definitive = ({ outcome }: { outcome: Result["outcome"] }) =>
  outcome === "404" || outcome === "410" ? "missing" : audioFailure(outcome) ? outcome : undefined;
export function eligible(f: z.infer<typeof failure>, audioStarted?: number) {
  const audio = audioFailure(f.outcome);
  if (audio && !(audioStarted !== undefined && f.last - audioStarted >= 7 * day)) return false;
  // Scheduled runs can all fall at night. A shorter limit would archive stations that are only off air then.
  return f.missing >= 5 && f.last - f.missingSince >= (audio ? day : 4 * day);
}

export function advance(history: History, run: string, now: number, streams: Stream[], results: Result[]) {
  const matches = (s: Stream, r: Result) => s.id === r.id && s.url === r.url;
  const unavailable = results.filter((r) => r.outcome !== "ok" && r.outcome !== "deferred");
  const incomplete =
    results.length !== streams.length || streams.some((s) => !results.some((r) => matches(s, r)));
  const widespread =
    unavailable.length >= streams.length / 4 &&
    new Set(unavailable.map((r) => new URL(r.url).hostname)).size > 1;
  const inaudible = results.filter((r) => audioFailure(r.outcome)).length >= Math.max(2, streams.length / 4);
  // A problem on our side passes. After three days, count again so that other streams are not held back.
  const lasting = history.pausedSince !== undefined && now - history.pausedSince >= 3 * day;
  if (incomplete || ((widespread || inaudible) && !lasting) || history.lastRun === run) return null;
  // The time in a pause does not break a streak.
  const until = history.pausedSince ?? now;
  // So many audio faults point to the decoder, even after days. Never count those.
  const uncounted = ({ outcome }: Result) => outcome === "deferred" || (inaudible && audioFailure(outcome));
  const failures: History["failures"] = [];
  for (const r of results) {
    if (r.outcome === "ok") continue;
    const old = history.failures.find((f) => f.id === r.id && f.url === r.url);
    if (uncounted(r)) {
      if (old) failures.push(old);
      continue;
    }
    // first and count cover every failed check. missing and missingSince cover the latest definitive fault.
    const fault = definitive(r);
    const streak =
      old && fault && definitive(old) === fault && (fault === "missing" || until - old.last <= maxGap)
        ? old
        : undefined;
    failures.push({
      ...r,
      first: old?.first ?? now,
      last: now,
      count: (old?.count ?? 0) + 1,
      // Earlier versions kept the number of equal audio faults in count only.
      missing: fault ? (streak ? streak.missing || streak.count : 0) + 1 : 0,
      missingSince: streak?.missingSince ?? now,
      proposal: streak?.proposal,
    });
  }
  const recent = results.flatMap((r) => {
    const { id, url } = r;
    const old = history.recent?.find((o) => o.id === id && o.url === url)?.checks ?? "";
    const checks = `${old}${uncounted(r) ? "" : r.outcome === "ok" ? "." : "x"}`.slice(-28);
    return checks.includes("x") ? [{ id, url, checks }] : [];
  });
  const pausedSince = widespread || inaudible ? history.pausedSince : undefined;
  const changes = trackChanges(history.changes ?? [], now, streams, results, until);
  // Forget what is over, so that it is mentioned again when it comes back.
  const announced = history.announced?.filter((id) =>
    id === "Monitoring" ? pausedSince !== undefined : [...failures, ...changes].some((f) => f.id === id),
  );
  return {
    lastRun: run,
    audioStarted:
      history.audioStarted ?? (results.some((r) => r.audio || audioFailure(r.outcome)) ? now : undefined),
    observedAt: now,
    pausedSince,
    announced: announced?.length ? announced : undefined,
    failures,
    changes,
    recent,
  };
}

// Offer every public address so that Node can move on when the first one is down. Its default
// of 500 ms per address is too short for a slow connection or a lost packet.
setDefaultAutoSelectFamilyAttemptTimeout(4000);
export const publicLookup: LookupFunction = (host, options, callback) => {
  dns.lookup(host, { ...options, all: true }, (error, found = []) => {
    const addresses = found.filter(({ address }) => publicIP(address));
    if (!addresses.length) callback(error ?? new Error("Non-public address"), "", 0);
    else if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
};

const playerAgent = "BitDial.nl/1.0 (format check)";
const browserAgent = "Mozilla/5.0 (compatible; BitDial.nl/1.0; format check)";
// Resolve and validate at connection time, including each redirect. Never reuse sockets.
export function requestMetadata(url: URL, signal: AbortSignal, agent = playerAgent) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const get = url.protocol === "https:" ? httpsGet : httpGet;
    get(
      url,
      {
        signal,
        agent: false,
        // Some Icecast servers return padding for Range requests.
        headers: {
          "User-Agent": agent,
          "Accept-Encoding": "identity",
          "Icy-MetaData": "0",
        },
        lookup: publicLookup,
      },
      resolve,
    )
      .on("error", reject)
      // Node only emits "close" for an unrequested 101 Switching Protocols reply.
      .on("close", () => reject(new Error("Connection closed without a response")));
  });
}
export function classify(status: number, mime: string) {
  if (status === 404 || status === 410) return status === 404 ? "404" : "410";
  if (status === 429) return "limited";
  if ([401, 403, 451].includes(status)) return "denied";
  if (status !== 200 && status !== 206) return "error";
  return /^(audio\/(?!.*(?:mpegurl|scpls))|application\/(?:ogg|flac)\b)/i.test(mime) ? "ok" : "unexpected";
}
/** The address that a reply redirects to, if any. */
function redirect({ statusCode = 0, headers: { location } }: IncomingMessage, from: URL) {
  if (![301, 302, 303, 307, 308].includes(statusCode) || !location) return;
  // Follow it as players do. Node decodes headers as Latin-1, so restore raw UTF-8 bytes.
  const target = new URL(
    location.replace(/[\x80-\xff]/g, (byte) => `%${byte.charCodeAt(0).toString(16)}`),
    from,
  );
  target.hash = "";
  return target;
}
/** Some hosts send media players from HTTPS to HTTP, but serve browsers over HTTPS. */
async function reachesBrowsers(url: string, request: typeof requestMetadata, deadline: AbortSignal) {
  // Leave enough time for the check itself.
  const signal = AbortSignal.any([deadline, AbortSignal.timeout(5000)]);
  try {
    let target: URL | undefined = new URL(url);
    for (let redirects = 0; redirects <= 3; redirects++) {
      if (target.protocol !== "https:" || !publicURL(target.href)) return false;
      const response = await request(target, signal, browserAgent);
      response.destroy();
      target = redirect(response, target);
      if (!target) return response.statusCode === 200 || response.statusCode === 206;
    }
  } catch {
    // Without an answer, trust the redirect that the check itself saw.
  }
  return false;
}
export async function probe(
  stream: Pick<Stream, "id" | "url">,
  request = requestMetadata,
  sample = false,
): Promise<Result> {
  const { id, url } = stream;
  const signal = AbortSignal.timeout(45000);
  const connect = new AbortController();
  const timer = setTimeout(() => connect.abort(), 15000);
  const deadline = AbortSignal.any([signal, connect.signal]);
  let target = new URL(url);
  let redirectsToHttp: boolean | undefined;
  try {
    for (let redirects = 0; redirects <= 3; redirects++) {
      if (!publicURL(target.href)) break;
      const response = await request(target, deadline);
      try {
        const status = response.statusCode ?? 0;
        const { "content-type": type, "retry-after": retry } = response.headers;
        const next = redirect(response, target);
        if (next) {
          target = next;
          if (target.protocol === "http:" && url.startsWith("https:") && publicURL(target.href)) {
            response.destroy();
            redirectsToHttp ??= !(await reachesBrowsers(url, request, deadline));
          }
          continue;
        }
        // RFC 9110 §8.3 allows a missing type to be read as generic binary data.
        const mime = (type ?? "application/octet-stream").split(";")[0].trim().toLowerCase();

        const outcome = classify(status, mime);
        // A stream can move to a lossy codec under the same URL. A FLAC header still takes precedence.
        const lossy = /^audio\/(?:(mpeg|mp3)|(?:x-)?aacp?)$/.exec(mime);
        // Some relays use a generic MIME type. Only accept it with a valid identification header.
        const inspectable =
          lossy || /^(?:(?:audio|application)\/(?:x-)?(?:ogg|flac)|application\/octet-stream)$/.test(mime);
        let header: Buffer | undefined;
        let complete = true;
        let format: Format | undefined;
        if ((status === 200 || status === 206) && inspectable) {
          format = await readFormat(response, deadline, (data, whole) => {
            header = data;
            complete = whole;
          });
          if (!format && lossy && complete) format = { codec: lossy[1] ? "MP3" : "AAC" };
        }
        clearTimeout(timer);
        if (sample && !complete) return { id, url, outcome: "stalled" };
        const measured =
          sample && format?.codec === "FLAC" && header
            ? await decode(response, header, format.channels, deadline)
            : undefined;
        const reason =
          status === 200 || status === 206 ? plain((type && mime) || "no media type") : `HTTP ${status}`;
        // Honor a requested pause for a day at most. A distant date must not end the checks of a stream.
        const pause = /^\d+$/.test(retry ?? "") ? Number(retry) * 1000 : Date.parse(retry ?? "") - Date.now();
        return {
          id,
          url,
          outcome: format ? "ok" : outcome,
          ...(format || status === 404 || status === 410 ? {} : { reason }),
          ...measured,
          ...(redirectsToHttp ? { redirectsToHttp } : {}),
          ...(format ? { format } : {}),
          ...(status >= 400 && pause > 0 ? { retryAt: Date.now() + Math.min(pause, day) } : {}),
        };
      } finally {
        response.destroy();
      }
    }
  } catch (error) {
    const { code, message, syscall } = error as NodeJS.ErrnoException;
    if (syscall === "spawn ffmpeg") throw error;
    return { id, url, outcome: "error", reason: deadline.aborted ? "timeout" : plain(code ?? message) };
  } finally {
    clearTimeout(timer);
  }
  return { id, url, outcome: "unexpected", reason: "redirect" };
}

// One request per host at a time. At 174 streams, eight hosts at once keep even a scan full of
// timeouts within the time limit of the monitor job.
const hostsAtOnce = 8;
export const sampleStream = (s: Pick<Stream, "id" | "url">) => probe(s, requestMetadata, true);

function confirm(first: Result, second: Result): Result {
  // Different audio faults are inconclusive. Never escalate one sample alone.
  return audioFailure(second.outcome) && second.outcome !== first.outcome
    ? { ...second, outcome: "error", reason: `${first.outcome} then ${second.outcome}` }
    : second;
}
export async function checkSuggestion(
  stream: Pick<Stream, "id" | "url">,
  check = sampleStream,
  wait = () => delay(60000),
) {
  const first = await check(stream);
  if (!audioFailure(first.outcome) || first.retryAt) return first;
  await wait();
  return confirm(first, await check(stream));
}

export async function scan(
  streams: Stream[],
  history: History,
  check = sampleStream,
  wait = () => delay(60000),
) {
  const groups = new Map<string, Stream[]>();
  for (const stream of streams) {
    const host = new URL(stream.url).hostname;
    groups.set(host, [...(groups.get(host) ?? []), stream]);
  }
  // Start with the busiest hosts. Their streams take turns, so they need the most time.
  const hosts = [...groups.values()].sort((a, b) => b.length - a.length);
  const queue = [...hosts];
  const retry = new Map<string, Result>();
  const results: Result[] = [];
  async function worker() {
    let group = queue.shift();
    while (group) {
      for (const s of group) {
        const previous = history.failures.find((f) => f.id === s.id && f.url === s.url);
        // Earlier versions saved any date. Ignore a pause of more than a day.
        const pause = (previous?.retryAt ?? 0) - Date.now();
        if (pause > 0 && pause <= day) {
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
        const first = retry.get(s.id);
        if (first) results.push(confirm(first, result));
        else if (audioFailure(result.outcome) && !result.retryAt) retry.set(s.id, result);
        else results.push(result);
      }
      group = queue.shift();
    }
  }
  await Promise.all(Array.from({ length: hostsAtOnce }, () => worker()));
  // Batch retries to avoid sleeping for a minute per station during an outage.
  if (retry.size) {
    await wait();
    for (const group of hosts) {
      const remaining = group.filter((s) => retry.has(s.id));
      if (remaining.length) queue.push(remaining);
    }
    await Promise.all(Array.from({ length: hostsAtOnce }, () => worker()));
  }
  return results;
}

export function signalReport(results: Result[]) {
  return [
    "### Audio signal · 20 seconds",
    "",
    "| Stream | Result | RMS (dBFS) | Peak (dBFS) | Longest silence (s) | Bits in use |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
    ...results.map((result) => {
      const { id, outcome, audio } = result;
      const status = outcome === "ok" ? (audio ? "Detected" : "Unverified") : explain(result);
      return `| ${id} | ${status} | ${audio ? `${level(audio.rms)} | ${level(audio.peak)} | ${(audio.silenceMs / 1000).toFixed(3)} | ${audio.bits ?? "—"}` : "— | — | — | —"} |`;
    }),
  ].join("\n");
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
      unknown.push(result.reason ? `${stream.id} (\`${result.reason}\`)` : stream.id);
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
