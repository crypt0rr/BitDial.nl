import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import {
  presets,
  publicURL,
  published,
  type Station,
  stationSchema,
  streamSchema,
} from "../src/lib/catalog.ts";
import { folder, readStations } from "./catalog.ts";
import { probe, type Result, resultSchema } from "./monitor.ts";

const observationSchema = resultSchema
  .pick({ format: true, redirectsToHttp: true })
  .required({ format: true })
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
// inputs become catalog data. Additional details are for reviewers.
function readForm(body: string) {
  const sections = body.replaceAll("\r\n", "\n").split(/^### /m);
  if (sections.shift()?.trim() || !sections.pop()?.startsWith("Additional details\n")) return;
  const labels = ["Station name", "Stream URL", "Replaces stream ID"];
  if (sections.length !== labels.length) labels.push("Country", "Genres", "Network", "Website", "Languages");
  if (sections.length !== labels.length) return;
  const values: string[] = [];
  for (const [i, label] of labels.entries()) {
    if (!sections[i].startsWith(`${label}\n`)) return;
    const value = sections[i].slice(label.length).trim();
    if (value.includes("\n")) return;
    values.push(value === "_No response_" ? "" : value);
  }
  const [name, url, replaces, country, genres, network, website, languages] = values;
  if (name && url) return { name, url, replaces, country, genres, network, website, languages };
}

function tags(value = "") {
  const unique = new Map<string, string>();
  for (const item of value.split(",")) {
    const tag = item.trim();
    if (tag && !unique.has(tag.toLowerCase())) unique.set(tag.toLowerCase(), tag);
  }
  return [...unique.values()];
}

function hasPrivateQuery(url: URL) {
  return [...url.searchParams.keys()].some((key) =>
    /token|password|signature|secret|auth|^key$|api[-_]?key/i.test(key),
  );
}

const metadataSchema = stationSchema.omit({ name: true, streams: true });

function slug(name: string) {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

type Check = (
  target: Pick<Result, "id" | "url">,
) => Promise<Pick<Result, "outcome" | "format" | "redirectsToHttp"> & { verified?: string }>;
export async function suggest(
  body: string,
  files = readStations(),
  check: Check = probe,
): Promise<Suggestion> {
  const input = readForm(body);
  if (!input || !stationSchema.shape.name.safeParse(input.name).success)
    return {
      message:
        "Please use the station suggestion form and keep the station name and URL on separate single lines.",
    };
  const { name, url, replaces } = input;
  if (url.length > 2048 || !publicURL(url))
    return { message: "Please provide a public HTTP or HTTPS stream URL without credentials." };
  const address = new URL(url);
  if (hasPrivateQuery(address))
    return {
      message:
        "This link may contain a private key or token. Please remove it and supply a permanent public URL.",
    };

  const stations = [...files.keys()];
  const streams = stations.flatMap((s) => s.streams);
  if (streams.some((s) => new URL(s.url).href === address.href))
    return {
      message:
        "This URL is already in the catalog. Check the existing and archived entries before proposing another.",
    };

  const existing = published(stations).find((e) => e.stream.id === replaces);
  if (replaces && (!existing || existing.station.name !== name))
    return {
      message:
        "The station and stream ID don't match a published entry. Use “Suggest a new URL” in the station details.",
    };
  const base = slug(name);
  const id = replaces || `${base}-flac`;
  const path = existing ? files.get(existing.station) : join(folder, `${base}.json`);
  if (!path || (!existing && (!base || !streamSchema.shape.id.safeParse(id).success)))
    return {
      message: "This station needs a manually chosen file name and stream ID. A maintainer can help.",
    };
  if (
    !existing &&
    (stations.some((s) => slug(s.name) === base) ||
      streams.some((s) => s.id === id) ||
      [...files.values()].includes(path))
  )
    return {
      message:
        "A station, file or stream with this name already exists. For a replacement, use “Suggest a new URL” in its details. Additional variants need manual review.",
    };

  const { country, genres, languages, website, network } = replaces ? {} : input;
  const metadata = metadataSchema.safeParse({
    country: country?.toUpperCase() || null,
    genres: tags(genres),
    languages: tags(languages),
    website: website || null,
    ...(network && { network }),
  });
  if (!metadata.success) {
    const field = metadata.error.issues[0].path[0];
    if (field === "country")
      return { message: "Use a two-letter country code such as NL or leave Country blank." };
    if (field === "website")
      return {
        message: "Provide a public HTTP or HTTPS website without credentials or leave Website blank.",
      };
    return {
      message:
        "Check Genres, Languages and Network. Use short single-line values and separate tags with commas. Avoid vertical bars in tags.",
    };
  }
  if (metadata.data.website && hasPrivateQuery(new URL(metadata.data.website)))
    return { message: "Remove private tokens from the station website or leave Website blank." };

  const {
    outcome,
    format,
    redirectsToHttp,
    verified = new Date().toISOString().slice(0, 10),
  } = await check({ id, url });
  if (outcome !== "ok")
    return {
      message: `The stream check returned **${outcome}**. Please check the direct stream URL and mention any access restrictions.`,
    };
  if (format?.codec !== "FLAC")
    return {
      message:
        "No supported FLAC header was found. Please provide the broadcaster’s format information for manual review.",
    };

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
  const affected = presets
    .filter((p) => p.matches(stream) || (previous && p.matches(previous)))
    .map((p) => p.name);
  return {
    path,
    station,
    observation: { format, redirectsToHttp, verified },
    message: [
      `${format.container === "Ogg" ? "Ogg FLAC" : "Native FLAC"} · ${format.bitDepth}-bit · ${format.sampleRate / 1000} kHz · ${format.channels} ${format.channels === 1 ? "channel" : "channels"}.`,
      redirectsToHttp ? "Redirects to HTTP." : address.protocol === "http:" ? "Uses HTTP." : "",
      `Affected playlists — ${affected.join(", ")}.`,
      "Please review the station details, restrictions and notes before merging.",
    ]
      .filter(Boolean)
      .join(" "),
  };
}
