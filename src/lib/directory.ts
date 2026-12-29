import { getCollection } from "astro:content";
import { published } from "./catalog.ts";

const regions = new Intl.DisplayNames(["en"], { type: "region" });

/** Everyday names that Intl leaves out. Only the search box uses them. */
export const countryAliases: Record<string, string> = {
  CZ: "Czech Republic",
  GB: "UK Great Britain England",
  NL: "Holland",
  TR: "Turkey",
  US: "USA America",
};

export async function directory() {
  const stations = await getCollection("stations");
  const slugs = new Map(stations.map(({ id, data }) => [data, id]));
  return published(stations.map((s) => s.data)).map((entry) => ({
    ...entry,
    slug: slugs.get(entry.station) as string,
    country: entry.station.country ? (regions.of(entry.station.country) ?? "Unknown") : "Unknown",
  }));
}

export function stationPath(slug: string) {
  return `/stations/${slug}/`;
}

export async function stationPages() {
  const groups = Map.groupBy(await directory(), (entry) => entry.slug);
  return Array.from(groups, ([slug, entries]) => ({
    slug,
    entries,
    station: entries[0].station,
    country: entries[0].country,
    path: stationPath(slug),
  }));
}
