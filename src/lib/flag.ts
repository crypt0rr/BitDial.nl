import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const flags = join(dirname(createRequire(import.meta.url).resolve("flag-icons/country.json")), "flags/4x3");

export function countryFlag(country: string | null, directory = flags) {
  if (!country) return null;
  const path = join(directory, `${country.toLowerCase()}.svg`);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}
