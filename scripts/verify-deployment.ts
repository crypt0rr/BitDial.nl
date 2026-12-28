import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { presets } from "../src/lib/catalog.ts";

const site = "https://bitdial.nl";
const attempts = 3;

export async function verifyAsset(
  path: string,
  matches: (bytes: Buffer) => boolean,
  request: typeof fetch = fetch,
  wait: (ms: number) => Promise<void> = delay,
) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    console.log(`Verifying ${path} (attempt ${attempt}/${attempts})`);
    try {
      const response = await request(new URL(path, site), { signal: AbortSignal.timeout(15000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`HTTP ${response.status}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!matches(bytes)) throw new Error("Published content differs from the expected build");
      return;
    } catch (error) {
      if (attempt === attempts)
        throw new Error(`Could not verify ${path} after ${attempts} attempts`, { cause: error });
      console.warn(error instanceof Error ? error.message : "Transfer failed");
      await wait(2000 * attempt);
    }
  }
}

export function hasSitemap(bytes: Buffer) {
  return bytes.toString("utf8").split(/\r?\n/).includes(`Sitemap: ${site}/sitemap.xml`);
}

if (import.meta.main) {
  for (const path of ["index.html", "sitemap.xml", ...presets.map((p) => `playlists/${p.file}.m3u`)]) {
    const expected = readFileSync(`dist/${path}`);
    await verifyAsset(path === "index.html" ? "/" : `/${path}`, (bytes) => expected.equals(bytes));
  }
  await verifyAsset("/robots.txt", hasSitemap);
}
