import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { published, type Station, stationSchema } from "../src/lib/catalog.ts";
export const folder = "src/data/stations";
export function readStations(root = ".", validate = true) {
  const dir = join(root, folder);
  return new Map(
    readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => {
        if (!/^[a-z0-9]+(-[a-z0-9]+)*\.json$/.test(name)) throw new Error(`Invalid filename: ${name}`);
        const path = join(dir, name);
        try {
          // Keep the original key order when preparing a change to an existing file.
          const record: Station = JSON.parse(readFileSync(path, "utf8"));
          if (validate) stationSchema.parse(record);
          return [record, path] as const;
        } catch (error) {
          throw new Error(
            `Check ${folder}/${name}\n${error instanceof z.ZodError ? z.prettifyError(error) : error}`,
          );
        }
      }),
  );
}
export function readCatalog(root = ".", validate = true) {
  const files = readStations(root, validate);
  return published([...files.keys()], validate).map((e) => ({ ...e, path: files.get(e.station) as string }));
}
