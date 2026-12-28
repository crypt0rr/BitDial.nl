import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { presets } from "../src/lib/catalog.ts";

const site = "https://bitdial.nl";
const delays = [2000, 4000, 8000, 16000, 30000, 30000];
const attempts = delays.length + 1;

export async function verifyAsset(
  path: string,
  expected: Buffer | ((bytes: Buffer) => boolean),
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
      const matches = typeof expected === "function" ? expected(bytes) : expected.equals(bytes);
      if (!matches) {
        const reason =
          typeof expected === "function"
            ? "Missing sitemap declaration"
            : `Expected ${expected.length} bytes, received ${bytes.length}, first difference at byte ${firstDifference(expected, bytes)}`;
        const details = ["cf-ray", "cf-cache-status", "etag"]
          .map((name) => `${name}=${response.headers.get(name) ?? "unknown"}`)
          .join(" ");
        throw new Error(`${reason} (${details})`);
      }
      return;
    } catch (error) {
      if (attempt === attempts)
        throw new Error(`Could not verify ${path} after ${attempts} attempts`, { cause: error });
      console.warn(
        `${path} attempt ${attempt} — ${error instanceof Error ? error.message : "Transfer failed"}`,
      );
      await wait(delays[attempt - 1]);
    }
  }
}

function firstDifference(expected: Buffer, received: Buffer) {
  const end = Math.min(expected.length, received.length);
  for (let i = 0; i < end; i++) if (expected[i] !== received[i]) return i + 1;
  return end + 1;
}

export function hasSitemap(bytes: Buffer) {
  return bytes.toString("utf8").split(/\r?\n/).includes(`Sitemap: ${site}/sitemap.xml`);
}

if (import.meta.main) {
  // Check in parallel so multiple stale assets share the same rollout window.
  const paths = ["index.html", "sitemap.xml", ...presets.map((p) => `playlists/${p.file}.m3u`)];
  await Promise.all([
    ...paths.map((path) =>
      verifyAsset(path === "index.html" ? "/" : `/${path}`, readFileSync(`dist/${path}`)),
    ),
    verifyAsset("/robots.txt", hasSitemap),
  ]);
}
