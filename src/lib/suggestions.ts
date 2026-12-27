import type { Entry } from "./catalog.ts";

export function suggestionURL(entry?: Entry) {
  const params = new URLSearchParams({ template: "stream.yml" });
  if (entry) {
    params.set("title", `Update stream URL for ${entry.station.name}`);
    params.set("station", entry.station.name);
    params.set("replaces", entry.stream.id);
  }
  return `https://github.com/crypt0rr/BitDial.nl/issues/new?${params}`;
}
