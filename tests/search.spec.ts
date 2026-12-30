import { basename } from "node:path";
import { expect, test } from "@playwright/test";
import { readCatalog } from "../scripts/catalog.ts";

const site = "https://bitdial.nl";
const catalog = readCatalog();
const regions = new Intl.DisplayNames(["en"], { type: "region" });
const stations = Map.groupBy(catalog, (e) => `/stations/${basename(e.path, ".json")}/`);

test("sitemap, canonical links and structured data agree with the published catalog", async ({
  page,
  request,
}) => {
  const robots = await request.get("/robots.txt");
  expect(await robots.text()).toContain(`Sitemap: ${site}/sitemap.xml`);
  const xml = await request.get("/sitemap.xml");
  expect(xml.headers()["content-type"]).toContain("xml");
  const paths = ["/", ...stations.keys()];
  const urls = await page.evaluate(
    (text) => {
      const doc = new DOMParser().parseFromString(text, "application/xml");
      return Array.from(doc.querySelectorAll("urlset > url > loc"), (el) => el.textContent);
    },
    await xml.text(),
  );
  expect(urls).toEqual(paths.map((path) => site + path));

  const titles = new Set<string>();
  const descriptions = new Set<string>();
  for (const path of paths) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(200);
    expect(response.headers()["x-robots-tag"]).toBeUndefined();
    const data = await page.evaluate(
      (html) => {
        const doc = new DOMParser().parseFromString(html, "text/html");
        const graph = JSON.parse(
          doc.querySelector("script[type='application/ld+json']")?.textContent ?? "{}",
        );
        return {
          title: doc.title,
          description: doc.querySelector("meta[name=description]")?.getAttribute("content"),
          canonical: doc.querySelector("link[rel=canonical]")?.getAttribute("href"),
          headings: Array.from(doc.querySelectorAll("h1"), (el) => el.textContent),
          links: Array.from(doc.querySelectorAll("a[href^='/stations/']"), (el) => el.getAttribute("href")),
          streams: Array.from(doc.querySelectorAll("article code"), (el) => el.textContent),
          page: graph["@graph"][1],
        };
      },
      await response.text(),
    );
    expect(data.canonical).toBe(site + path);
    expect(data.page.url).toBe(data.canonical);
    expect(data.title).toBeTruthy();
    expect(data.description).toBeTruthy();
    expect(data.headings).toHaveLength(1);
    titles.add(data.title);
    descriptions.add(data.description ?? "");
    for (const link of data.links) expect(stations.has(link ?? "")).toBe(true);
    const entries = stations.get(path);
    if (entries) {
      const { name, country } = entries[0].station;
      expect(data.headings[0]).toBe(name);
      expect(data.title).toContain(name);
      // Names such as "United States" need an article in a sentence, so they stay in brackets.
      if (country) expect(data.description).toContain(`${name} (${regions.of(country)}) broadcasts in`);
      expect(data.page.mainEntity).toMatchObject({ "@type": "RadioStation", name });
      expect(data.streams).toEqual(entries.map((e) => e.stream.url));
      const { genres, network } = entries[0].station;
      const likeness = (other: string) => {
        const station = stations.get(other)?.[0].station;
        const shared = station?.genres.filter((genre) => genres.includes(genre)).length ?? 0;
        const all = new Set([...genres, ...(station?.genres ?? [])]).size;
        return shared / (all || 1) + (network && station?.network === network ? 0.1 : 0);
      };
      const best = [...stations.keys()]
        .filter((other) => other !== path && likeness(other))
        .map(likeness)
        .sort((a, b) => b - a)
        .slice(0, 5);
      const shown = data.links.map((link) => likeness(link ?? ""));
      expect(shown, `Stations related to ${path}`).toEqual(best);
    } else {
      expect(new Set(data.links)).toEqual(new Set(stations.keys()));
      expect(data.page.mainEntity.itemListElement.map((item: { url: string }) => item.url)).toEqual(
        urls.slice(1),
      );
    }
  }
  expect(titles.size).toBe(paths.length);
  expect(descriptions.size).toBe(paths.length);
});

test("filtered results lead to a usable standalone station page", async ({ page, baseURL }) => {
  const entry = catalog.find(({ stream: s }) => s.url.startsWith("https:") && !s.redirectsToHttp);
  if (!entry) return;
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === baseURL
      ? route.continue()
      : route.fulfill({ path: "tests/fixtures/silence.flac", contentType: "audio/flac" }),
  );
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto(`/?q=${encodeURIComponent(entry.station.name)}`);
  await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", `${site}/`);
  const selector = `article[data-id="${entry.stream.id}"]`;
  await page.locator(`${selector} .station-link`).click();
  await expect(page.locator("h1")).toHaveText(entry.station.name);
  // Hold station scripts until the static page has rendered.
  const gate = Promise.withResolvers<void>();
  await page.route("**/_astro/*_script_*.js", async (route) => {
    await gate.promise;
    await route.fallback();
  });
  await page.reload({ waitUntil: "commit" });
  try {
    await expect(page.locator("h1")).toHaveText(entry.station.name);
    await expect(page.locator(`${selector} .listen`)).toBeDisabled();
  } finally {
    gate.resolve();
  }
  await expect(page.locator(`${selector} .listen`)).toBeEnabled();
  await expect(page.locator(`${selector} .details`)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.locator(`${selector} .listen`).click();
  await expect(page.locator("#playing-state")).toContainText("Live");
  await page.locator("#stop").click();
  await page.locator(".back").click();
  await expect(page.getByRole("searchbox")).toBeVisible();
});

test("the active preset stands out in high contrast mode", async ({ page, browserName }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/?preset=24");
  const inactive = page.locator('[data-preset="all"]');
  const color = await inactive.evaluate((el) => getComputedStyle(el).backgroundColor);
  const active = page.locator('[data-preset="24"]');
  await expect(active).not.toHaveCSS("background-color", color);
  // Without this, Chromium hides the text behind a box in the page color.
  if (browserName !== "webkit") await expect(active).toHaveCSS("forced-color-adjust", "none");
});

test("Clear all keeps focus out of the search box", async ({ page }) => {
  await page.goto("/?preset=24");
  await page.locator("#filters").click();
  const clear = page.locator("#options .clear");
  await clear.click();
  await expect(clear).toBeFocused();
  const depths = page.getByRole("group", { name: "Bit depth" });
  await depths.getByRole("checkbox", { name: "24-bit", exact: true }).check();
  await page.locator("#chips .clear").click();
  await expect(page.locator("#filters")).toBeFocused();
});

test("search still filters when the browser refuses another address change", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    history.replaceState = () => {
      throw new DOMException("Too many calls", "SecurityError");
    };
  });
  await page.getByRole("searchbox").fill("no-results-here");
  await expect(page.locator("#count")).toHaveText("0 streams");
  await expect(page.locator("article:visible")).toHaveCount(0);
});

test("unknown and withdrawn addresses lead back to the directory", async ({ page }) => {
  const response = await page.goto("/stations/withdrawn-station/");
  expect(response?.status()).toBe(404);
  await expect(page.locator("meta[name=robots]")).toHaveAttribute("content", "noindex");
  await expect(page.locator("link[rel=canonical]")).toHaveCount(0);
  await page.getByRole("link", { name: "All radio stations" }).click();
  await expect(page.getByRole("searchbox")).toBeVisible();
});

test("search results and link previews get a square raster image", async ({ page, request }) => {
  await page.goto("/");
  const icon = await page.locator("link[rel=icon][type='image/png']").getAttribute("href");
  await expect(page.locator("link[rel=apple-touch-icon]")).toHaveAttribute("href", icon ?? "");
  await expect(page.locator("meta[property='og:image']")).toHaveAttribute("content", `${site}${icon}`);
  const response = await request.get(icon ?? "");
  expect(response.headers()["content-type"]).toBe("image/png");
  const png = await response.body();
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([512, 512]);
});
