import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { published, type Station, stationSchema } from "../src/lib/catalog.ts";
export const folder = "src/data/stations";
export function readStations(root = ".") {
  const dir = join(root, folder);
  return new Map(
    readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => {
        if (!/^[a-z0-9]+(-[a-z0-9]+)*\.json$/.test(name)) throw new Error(`Invalid filename: ${name}`);
        const path = join(dir, name);
        // Keep the original key order when preparing a change to an existing file.
        const record: Station = JSON.parse(readFileSync(path, "utf8"));
        stationSchema.parse(record);
        return [record, path] as const;
      }),
  );
}
export function readCatalog(root = ".") {
  const files = readStations(root);
  return published([...files.keys()]).map((e) => ({ ...e, path: files.get(e.station) as string }));
}
