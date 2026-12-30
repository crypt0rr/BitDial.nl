import regions from "flag-icons/country.json" with { type: "json" };
import ipaddr from "ipaddr.js";
import { z } from "zod";
import { playlistText } from "./playlist.ts";
import { tagKey } from "./text.ts";

export function publicIP(address: string) {
  return ipaddr.isValid(address) && ipaddr.parse(address).range() === "unicast";
}

export function publicURL(value: string) {
  if (!/^https?:\/\//.test(value) || /[\p{Cc}\s\\]/u.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (url.username || url.password || url.hash || url.port === "0") return false;
  return ipaddr.isValid(host)
    ? publicIP(host)
    : host.includes(".") && !/\.(local|internal|localhost|test|invalid|example|home|lan)$/.test(host);
}

const text = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u)
  .refine((v) => v.trim() === v);
// Broadcasters can issue temporary signed redirects. Only check query names on links we publish.
const link = z
  .string()
  .max(2048)
  .refine(
    (value) =>
      publicURL(value) &&
      ![...new URL(value).searchParams.keys()].some((key) =>
        /token|passw|pwd|secret|signature|credential|session|jwt|auth(?!ors?$)|(api|access)[-_]?key|^(key|pass|sig)$/i.test(
          key,
        ),
      ),
    "Expected a public HTTP(S) URL without credentials or private query parameters",
  );
// Time zones differ by less than a day.
const date = z.iso
  .date()
  .refine((day) => Date.parse(day) < Date.now() + 86_400_000, "Expected a date that is not in the future");
const bitrate = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("variable") }),
  z.strictObject({ mode: z.literal("typical"), kbps: z.int().positive(), source: link }),
  z.strictObject({
    mode: z.literal("measured"),
    kbps: z.int().positive(),
    source: text,
    seconds: z.int().positive(),
    date,
  }),
]);
export const streamSchema = z
  .strictObject({
    id: z
      .string()
      .max(90)
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    url: link,
    codec: z.enum(["FLAC", "ALAC", "PCM"]),
    // The monitor compares these names exactly. "OGG" would read as a changed format.
    container: z.enum(["Ogg", "Native FLAC", "MP4", "CAF", "WAV"]).optional(),
    bitDepth: z.union([z.literal(16), z.literal(24), z.literal(32)]),
    // The bits that the audio fills most of the time, for streams of more than 16 bits.
    bitsUsed: z.strictObject({ bits: z.int().min(1), date }).optional(),
    sampleRate: z.int().min(44100).max(768000),
    channels: z.int().min(1).max(32).nullable(),
    bitrate,
    restriction: text.optional(),
    redirectsToHttp: z.boolean().optional(),
    note: text.optional(),
    source: z.strictObject({
      kind: z.enum(["supplied", "broadcaster", "measured"]),
      reference: text,
      verified: date.optional(),
    }),
    status: z.enum(["published", "archived"]),
    archive: z.strictObject({ date, reason: text }).optional(),
  })
  .refine(
    (s) => (s.status === "archived") === Boolean(s.archive),
    "Archived streams require a reason and date",
  )
  .refine(
    ({ bitsUsed, bitDepth }) => !bitsUsed || (bitDepth > 16 && bitsUsed.bits <= bitDepth),
    "Use bitsUsed for streams of more than 16 bits only, and never above bitDepth",
  )
  .refine(
    (s) => !(s.redirectsToHttp && s.url.startsWith("http:")),
    "Remove redirectsToHttp, which only applies to HTTPS addresses",
  );

const tags = z
  .array(text.refine((value) => !value.includes("|")))
  .refine((list) => new Set(list).size === list.length, "Duplicate tag");
const countries = new Set(regions.filter((region) => region.iso).map((region) => region.code.toUpperCase()));
export const stationSchema = z.strictObject({
  name: text,
  network: text.optional(),
  genres: tags,
  languages: tags,
  country: z
    .string()
    .refine((code) => countries.has(code), "Expected an ISO two-letter country code such as GB or NL")
    .nullable(),
  website: link.nullable(),
  streams: z.array(streamSchema).min(1),
});
export type Station = z.infer<typeof stationSchema>;
export type Stream = z.infer<typeof streamSchema>;
export type Entry = { station: Station; stream: Stream };
/** The name in a note such as "Also known as SECTOR Nota." Other notes hold remarks and old figures. */
export const otherName = (note = "") => note.match(/^(?:Also|Formerly) known as (.+)\.$/)?.[1] ?? "";

export function published(stations: Station[], validate = true): Entry[] {
  const ids = new Set<string>(),
    urls = new Set<string>(),
    names = new Map<string, Station>(),
    spellings = new Map<string, string>();
  const entries: Entry[] = [];
  for (const station of stations) {
    // Filters, artwork colors and related stations compare exact text.
    for (const field of ["genres", "languages", "network"] as const)
      for (const tag of [station[field] ?? []].flat()) {
        const key = `${field} ${tagKey(tag)}`;
        const known = spellings.get(key) ?? tag;
        if (validate && known !== tag) throw new Error(`Use one spelling in ${field}: ${known} or ${tag}`);
        spellings.set(key, tag);
      }
    for (const stream of station.streams) {
      if (ids.has(stream.id)) throw new Error(`Duplicate stream ID: ${stream.id}`);
      ids.add(stream.id);
      if (stream.status === "archived") continue;
      const canonical = new URL(stream.url).href;
      if (urls.has(canonical)) throw new Error(`Duplicate stream URL: ${stream.url}`);
      urls.add(canonical);
      // Page titles must differ. Several streams of one station share a page.
      const name = station.name.toLowerCase();
      if (validate && (names.get(name) ?? station) !== station)
        throw new Error(`Two stations are called ${station.name}. Add a city, country or channel name.`);
      names.set(name, station);
      entries.push({ station, stream });
    }
  }
  return entries.sort(
    (a, b) => a.station.name.localeCompare(b.station.name, "en") || a.stream.id.localeCompare(b.stream.id),
  );
}

export const presets = [
  { id: "all", name: "All lossless", file: "Lossless-Radio", matches: (_s: Stream) => true },
  { id: "24", name: "24-bit", file: "24-bit-Radio", matches: (s: Stream) => s.bitDepth === 24 },
  {
    id: "hi",
    name: "24-bit · 96/192 kHz",
    file: "24-bit-96-192-kHz",
    matches: (s: Stream) => s.bitDepth === 24 && [96000, 192000].includes(s.sampleRate),
  },
];

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
export const countryName = (code: string | null) => (code && regionNames.of(code)) || "";

// Players show only this title and skip separate tags for a genre or country.
// VLC and Strawberry read "A - B" as artist and title. VLC also splits at the first comma.
export function playlistTitle({ station, stream: s }: Entry) {
  const name = station.name + (s.restriction ? ` (${s.restriction})` : "");
  const details = [
    countryName(station.country),
    station.genres.join("/"),
    `${s.codec} ${s.bitDepth}-bit / ${s.sampleRate / 1000} kHz`,
  ];
  // Some players read these files in an older encoding, so keep the separators in ASCII.
  return `${name} [${details.filter(Boolean).join(" | ")}]`.replaceAll(" - ", ": ").replaceAll(",", ";");
}

export function playlist(entries: Entry[]) {
  return playlistText(entries.map((entry) => ({ title: playlistTitle(entry), url: entry.stream.url })));
}
