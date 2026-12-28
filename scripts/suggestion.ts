import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { presets, published, type Station, stationSchema, streamSchema } from "../src/lib/catalog.ts";
import { audioFailure, measurements } from "./audio-signal.ts";
import { folder, readStations } from "./catalog.ts";
import { checkSuggestion, explain, type Result, resultSchema } from "./monitor.ts";

const observationSchema = resultSchema
  .pick({ format: true, audio: true, redirectsToHttp: true })
  .required({ format: true, audio: true })
  .extend({ verified: z.iso.date() });
export const validatedSchema = z.strictObject({
  observation: observationSchema,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});

export function stationEdit(path: string, station: Station) {
  const json = execFileSync("node_modules/.bin/biome", ["format", `--stdin-file-path=${path}`], {
    input: JSON.stringify(station, null, 2),
    env: { PATH: process.env.PATH },
  });
  const digest = createHash("sha256").update(path).update("\0").update(json).digest("hex");
  return { json, digest };
}

type Suggestion =
  | { message: string; path?: never; station?: never; observation?: never }
  | { message: string; path: string; station: Station; observation: z.infer<typeof observationSchema> };

// Accept the original form and the expanded form. Only named, single-line
// inputs become catalog data. Additional details are for reviewers and may
// contain headings of their own, so stop reading at that section.
function readForm(body: string) {
  const [inputs, details] = body.replaceAll("\r\n", "\n").split(/^### Additional details[ \t]*$/m);
  const sections = inputs.split(/^### /m);
  if (details === undefined || sections.shift()?.trim()) return;
  const labels = ["Station name", "Stream URL", "Replaces stream ID"];
  if (sections.length !== labels.length) labels.push("Country", "Genres", "Network", "Website", "Languages");
  if (sections.length !== labels.length) return;
  const values: string[] = [];
  for (const [i, label] of labels.entries()) {
    if (!sections[i].startsWith(`${label}\n`)) return;
    const value = sections[i].slice(label.length).trim();
    if (value.includes("\n")) return;
    // Pages collapse repeated spaces, so keep the catalog text identical to what they show.
    values.push(value === "_No response_" ? "" : value.replace(/\s+/g, " "));
  }
  const [name, url, replaces, country, genres, network, website, languages] = values;
  if (name && url) return { name, url, replaces, country, genres, network, website, languages };
}

// Ignore case, spaces and punctuation, so "hip hop" matches Hip-Hop.
const plain = (value: string) => value.toLowerCase().replace(/[\s\p{P}]/gu, "") || value;

function tags(spellings: Map<string, string>, value = "") {
  const unique = new Map<string, string>();
  for (const item of value.split(",")) {
    const tag = item.trim();
    if (tag && !unique.has(plain(tag))) unique.set(plain(tag), spellings.get(plain(tag)) ?? tag);
  }
  return [...unique.values()];
}

const metadataSchema = stationSchema.omit({ name: true, streams: true });

// Unicode normalization leaves these letters whole.
const latin = new Map(
  Object.entries({ ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i" }),
);

// Filenames and stream IDs are permanent, so return nothing instead of dropping other letters.
// Only a bracketed name in another script is left out: "Example (Пример)" becomes example.
function slug(name: string) {
  const text = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{M}\p{Lm}\p{Cf}]/gu, "")
    .replace(/\p{L}/gu, (letter) => latin.get(letter) ?? letter)
    .replace(/\([^()]*\)/g, (part) => (/\p{L}/u.test(part) && !/[a-z]/.test(part) ? "" : part));
  return /[^a-z\P{L}]/u.test(text) ? "" : text.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

// Keep catalog names literal in GitHub comments, even when they contain Markdown.
function stationLabel(name: string) {
  const ticks = "`".repeat(1 + Math.max(0, ...(name.match(/`+/g) ?? []).map((run) => run.length)));
  return `${ticks} ${name} ${ticks}`;
}

type Check = (
  target: Pick<Result, "id" | "url">,
) => Promise<
  Pick<Result, "outcome" | "reason" | "format" | "audio" | "redirectsToHttp"> & { verified?: string }
>;
export async function suggest(
  body: string,
  files = readStations(),
  check: Check = checkSuggestion,
): Promise<Suggestion> {
  const input = readForm(body);
  if (!input || !stationSchema.shape.name.safeParse(input.name).success)
    return {
      message:
        "Please use the station suggestion form and keep the station name and URL on separate single lines.",
    };
  const { name, url, replaces } = input;
  if (!streamSchema.shape.url.safeParse(url).success)
    return {
      message:
        "Please provide one permanent public stream URL that starts with http:// or https://. Leave out brackets, credentials, private keys, tokens and anything after a # sign.",
    };
  // HTML, such as a comment, can hide the real URL or a replacement from whoever reviews the rendered issue.
  if (Object.values(input).some((value) => value?.includes("<")))
    return { message: "Please leave the < sign out of the form. It can hide other parts of the issue." };
  const address = new URL(url);
  // HTTP and HTTPS on one address serve the same stream. Only its own replacement may switch between them.
  const location = ({ protocol, host, pathname, search }: URL, id: string) =>
    (id === replaces ? protocol : "") + host + pathname + search;

  const stations = [...files.keys()];
  const matches = stations.flatMap((station) =>
    station.streams
      .filter((stream) => location(new URL(stream.url), stream.id) === location(address, stream.id))
      .map((stream) => ({ station, stream })),
  );
  // A previously archived URL may now belong to a published stream.
  const duplicate = matches.find(({ stream }) => stream.status === "published") ?? matches[0];
  if (duplicate) {
    const { station, stream } = duplicate;
    const owner = `${stationLabel(station.name)} (\`${stream.id}\`)`;
    return {
      message:
        stream.status === "published"
          ? `**Duplicate URL.** This address is already published for ${owner}. No new entry is needed.`
          : `**Duplicate URL.** This address belongs to an archived stream for ${owner}. If it works again, ask a maintainer to review it for restoration.`,
    };
  }

  const base = slug(name);
  // Archived stations have no page, so there is no “Suggest a new URL” link to send anyone to.
  const same = stations.filter((s) =>
    replaces ? s.streams.some((stream) => stream.id === replaces) : base && slug(s.name) === base,
  );
  if (same.length && same.every((s) => s.streams.every((stream) => stream.status === "archived")))
    return {
      message: `**Archived station.** The URL is new, but ${stationLabel(same[0].name)} is archived and no longer listed. Ask a maintainer to restore it with this address.`,
    };

  const existing = published(stations).find((e) => e.stream.id === replaces);
  if (replaces && (!existing || existing.station.name !== name))
    return {
      message:
        "The station and stream ID don't match a published entry. For a new station, leave **Replaces stream ID** blank. For a replacement, use “Suggest a new URL” in the station details.",
    };
  const id = replaces || `${base}-flac`;
  const path = existing ? files.get(existing.station) : join(folder, `${base}.json`);
  if (!path || (!existing && (!base || !streamSchema.shape.id.safeParse(id).success)))
    return {
      message: "This station needs a manually chosen file name and stream ID. A maintainer can help.",
    };
  if (!existing) {
    const conflicts: string[] = [];
    for (const [station, file] of files) {
      const fields: string[] = [];
      if (slug(station.name) === base) fields.push("station name");
      if (file === path) fields.push(`filename \`${base}.json\``);
      if (station.streams.some((stream) => stream.id === id)) fields.push(`stream ID \`${id}\``);
      if (fields.length)
        conflicts.push(
          `${stationLabel(station.name)} already uses the ${new Intl.ListFormat("en").format(fields)}.`,
        );
    }
    if (conflicts.length)
      return {
        message: [
          "**Naming conflict.** The URL is new.",
          ...conflicts,
          "For a new channel, include its channel name in **Station name** and ask a maintainer to reapply `check-stream`.",
          "For a replacement, use **Suggest a new URL** in the station details. Additional variants need manual review.",
        ].join(" "),
      };
  }

  const { country, genres, languages, website, network } = replaces ? {} : input;
  // Filters and related stations compare exact text, so reuse the catalog's spelling.
  const spellings = new Map(
    stations
      .flatMap((s) => [...s.genres, ...s.languages, s.network ?? ""])
      .map((text) => [plain(text), text]),
  );
  const metadata = metadataSchema.safeParse({
    country: country?.toUpperCase() || null,
    genres: tags(spellings, genres),
    languages: tags(spellings, languages),
    website: website || null,
    ...(network && { network: spellings.get(plain(network)) ?? network }),
  });
  if (!metadata.success) {
    const field = metadata.error.issues[0].path[0];
    if (field === "country")
      return {
        message:
          country?.toUpperCase() === "UK"
            ? "Use GB for the United Kingdom in Country."
            : "Use an ISO two-letter country code such as NL or leave Country blank.",
      };
    if (field === "website")
      return {
        message:
          "Start the website with http:// or https:// and leave out credentials, tokens and anything after a # sign, or leave Website blank.",
      };
    return {
      message:
        "Check Genres, Languages and Network. Use short single-line values and separate tags with commas. Avoid vertical bars in tags.",
    };
  }
  const {
    outcome,
    reason,
    audio,
    format,
    redirectsToHttp,
    verified = new Date().toISOString().slice(0, 10),
  } = await check({ id, url });
  if (audioFailure(outcome)) {
    const fault = {
      silent: "The stream contained at least 18 continuous seconds below −60 dBFS in a 20-second sample.",
      stalled: "The stream stopped before 20 seconds of audio could be decoded.",
      undecodable: "The stream returned a FLAC header but its audio could not be decoded.",
    }[outcome];
    return {
      message: `**Audio check needs review.** ${fault} No PR was opened. Please test the direct URL in your player and ask a maintainer to reapply \`check-stream\` when audio is available.`,
    };
  }
  if (outcome === "unexpected")
    return {
      message: `The address did not return audio${reason ? ` (\`${reason}\`)` : ""}. A web page or a playlist file such as M3U or PLS cannot be listed. Open it and submit the stream address it points to.`,
    };
  if (outcome !== "ok")
    return {
      message: `The stream check returned **${explain({ outcome, reason })}**. Please check the direct stream URL and mention any access restrictions.`,
    };
  if (format && format.codec !== "FLAC")
    return { message: `This stream uses ${format.codec}, a lossy format. BitDial lists lossless streams.` };
  if (!format)
    return {
      message:
        "No supported FLAC header was found. Please provide the broadcaster’s format information for manual review.",
    };

  if (!audio || audio.silenceMs >= 18000 || audio.peak === null)
    return { message: "No confirmed audio signal. Please ask a maintainer to recheck the stream." };
  const previous = existing?.stream;
  const result = streamSchema.safeParse({
    ...previous,
    id,
    url,
    ...format,
    redirectsToHttp,
    bitrate: { mode: "variable" },
    source: {
      kind: "measured",
      reference: "FLAC STREAMINFO",
      verified,
    },
    status: "published",
  });
  if (!result.success)
    return {
      message:
        "The measured FLAC format falls outside the catalog's supported specifications. Manual review required.",
    };
  const stream = result.data;
  const station = existing
    ? {
        ...existing.station,
        streams: existing.station.streams.map((s) => (s.id === id ? { ...s, ...stream } : s)),
      }
    : { name, ...metadata.data, streams: [stream] };
  stationSchema.parse(station);
  published([...stations.filter((s) => s !== existing?.station), station]);
  const included = presets.filter((p) => p.matches(stream)).map((p) => p.name);
  const removed = presets
    .filter((p) => previous && p.matches(previous) && !p.matches(stream))
    .map((p) => p.name);
  const channels =
    format.channels === 1 ? "1 (mono)" : format.channels === 2 ? "2 (stereo)" : String(format.channels);
  return {
    path,
    station,
    observation: { format, audio, redirectsToHttp, verified },
    message: [
      `**Stream check passed.** BitDial reached the ${previous ? "replacement" : "suggested"} stream and read its FLAC header on ${verified}.`,
      [
        "| Audio specification | Detected value |",
        "| --- | --- |",
        `| Format | ${format.container === "Ogg" ? "Ogg FLAC" : "Native FLAC"} |`,
        `| Bit depth | ${format.bitDepth}-bit |`,
        `| Sample rate | ${format.sampleRate / 1000} kHz |`,
        `| Channels | ${channels} |`,
        "| Audio decoding | 20 seconds decoded |",
        "| Audio signal | Detected |",
        ...measurements(audio).map(([field, value]) => `| ${field} | ${value} |`),
      ].join("\n"),
      redirectsToHttp
        ? "**Connection warning:** The stream redirects to unencrypted HTTP."
        : address.protocol === "http:"
          ? "**Connection warning:** The stream uses unencrypted HTTP."
          : "",
      `**Playlists after merge:** ${included.join(", ")}.`,
      removed.length ? `**Removed from:** ${removed.join(", ")}.` : "",
      "**Next step:** A maintainer will review the station details and access restrictions before merging. If anything is missing or incorrect, please leave a comment here.",
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}
