import { expect, test } from "@playwright/test";
import { readCatalog } from "../scripts/catalog.ts";
import { presets } from "../src/lib/catalog.ts";

const entries = readCatalog();
test("each published row and every downloadable M3U agree with Git", async ({ page, request }) => {
  await page.goto("/");
  expect(await page.locator("article code").allTextContents()).toEqual(entries.map((e) => e.stream.url));
  const files = new Map(presets.map((p) => [p.file, entries.filter((e) => p.matches(e.stream))]));
  for (const e of entries) files.set(e.stream.id, [e]);
  const links = await page
    .locator("a[download]")
    .evaluateAll((els) => els.map((e) => e.getAttribute("href")));
  expect(links.sort()).toEqual([...files.keys()].map((file) => `/playlists/${file}.m3u`).sort());
  for (const [name, items] of files) {
    const response = await request.get(`/playlists/${name}.m3u`);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-disposition"]).toBe("attachment");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await response.body());
    const lines = text.trimEnd().split(/\r?\n/);
    expect(lines.shift()).toBe("#EXTM3U");
    expect(lines.length).toBe(items.length * 2);
    for (const { station, stream: s } of items) {
      const label = s.restriction ? `${station.name} (${s.restriction})` : station.name;
      expect(lines.shift()).toBe(
        `#EXTINF:-1,${label} [${s.codec} ${s.bitDepth}-bit / ${s.sampleRate / 1000} kHz]`,
      );
      expect(lines.shift()).toBe(s.url);
    }
  }
});

test("format evidence, verification dates and HTTP redirects match the catalog", async ({ page }) => {
  await page.goto("/");
  for (const { stream: s } of entries) {
    const row = page.locator(`article[data-id="${s.id}"]`);
    const details = row.locator(".details");
    await expect(details).toContainText(s.source.verified ?? "Unverified");
    await expect(details).toContainText(s.source.reference);
    if (s.container) await expect(details).toContainText(s.container);
    await expect(row.getByText("Redirects to HTTP")).toHaveCount(s.redirectsToHttp ? 1 : 0);
  }
});

for (const width of [390, 1280]) {
  test(`directory at ${width}px works offline from broadcasters`, async ({ page, context, baseURL }) => {
    const external: string[] = [];
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (new URL(url).origin === baseURL) return route.continue();
      external.push(url);
      return route.abort();
    });
    await page.setViewportSize({ width, height: 850 });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(page.locator("audio,video")).toHaveCount(0);
    const search = page.getByRole("searchbox");
    await page.keyboard.press("/");
    await expect(search).toBeFocused();
    await search.fill("frequence");
    await expect(page.locator("article:visible")).toHaveCount(
      entries.filter((e) => e.station.name.startsWith("Fréquence")).length,
    );
    await search.fill("");
    await page.locator('[data-preset="hi"]').click();
    await expect(page.locator("article:visible")).toHaveCount(
      entries.filter((e) => presets[2].matches(e.stream)).length,
    );
    await search.fill("Retro");
    await page.reload();
    await expect(search).toHaveValue("Retro");
    await expect(page.locator("article:visible")).toHaveCount(
      entries.filter((e) => presets[2].matches(e.stream) && e.station.name.includes("Retro")).length,
    );
    await search.fill("no-results-here");
    await page.locator("#empty button").click();
    await expect(page.locator("#options")).toBeHidden();
    await page.locator("#filters").click();
    await expect(page.locator("#options")).toBeVisible();
    const genre = entries.flatMap((e) => e.station.genres)[0];
    const box = page.getByRole("checkbox", { name: genre, exact: true });
    await box.check();
    await page.getByRole("checkbox", { name: "24-bit", exact: true }).check();
    await expect(page.locator("article:visible")).toHaveCount(
      entries.filter((e) => e.station.genres.includes(genre) && e.stream.bitDepth === 24).length,
    );
    await page.goBack();
    await expect(box).toBeChecked();
    await page.locator("#chips .clear").click();
    await page.locator("#apply").click();
    await expect(page.locator("#options")).toBeHidden();
    await page.locator("#sort").selectOption("za");
    const row = page.locator("article").first();
    await row.locator(".copy").click();
    await expect(page.locator("#toast")).toHaveText("Stream URL copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(entries.at(-1)?.stream.url);
    await row.locator(".expand").click();
    await expect(row.locator(".details")).toBeVisible();
    const download = page.waitForEvent("download");
    await row.locator("a[download]").click();
    expect((await download).suggestedFilename()).toBe(`${entries.at(-1)?.stream.id}.m3u`);
    await page.locator("#theme").click();
    await page.locator("#help").click();
    await expect(page.locator("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    expect(external).toEqual([]);
  });
}
test("manual copy fallback", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await page.goto("/");
  await page.locator(".copy").first().click();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(entries[0].stream.url);
});
test("all streams and downloads are usable without scripts", async ({ browser, baseURL }) => {
  const page = await browser.newPage({ javaScriptEnabled: false, baseURL });
  await page.goto("/");
  await expect(page.locator("#options")).toBeHidden();
  await expect(page.locator("article code:visible")).toHaveCount(entries.length);
  await expect(page.locator(".details:visible")).toHaveCount(entries.length);
  await page.close();
});

test("the public suggestion form distinguishes new stations from each replacement", async ({ page }) => {
  await page.goto("/");
  const form = "https://github.com/crypt0rr/BitDial.nl/issues/new?template=stream.yml";
  await expect(page.locator("footer a")).toHaveAttribute("href", form);
  await page.getByRole("searchbox").fill("no-results-here");
  await expect(page.locator("#empty a")).toBeVisible();
  await expect(page.locator("#empty a")).toHaveAttribute("href", form);
  const links = await page
    .getByText("Suggest a new URL", { exact: true })
    .evaluateAll((els) => els.map((el) => (el as HTMLAnchorElement).href));
  expect(links.length).toBe(entries.length);
  for (const [i, href] of links.entries()) {
    const destination = new URL(href);
    expect(destination.origin + destination.pathname).toBe(form.split("?")[0]);
    expect(destination.searchParams.get("template")).toBe("stream.yml");
    expect(destination.searchParams.get("station")).toBe(entries[i].station.name);
    expect(destination.searchParams.get("replaces")).toBe(entries[i].stream.id);
    expect(destination.searchParams.has("stream")).toBe(false);
  }
});
