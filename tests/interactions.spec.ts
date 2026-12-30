import { expect, type Page, test } from "@playwright/test";
import { readCatalog } from "../scripts/catalog.ts";
import { presets } from "../src/lib/catalog.ts";

const regions = new Intl.DisplayNames(["en"], { type: "region" });
const entries = readCatalog().map((e) => ({
  ...e,
  country: e.station.country ? (regions.of(e.station.country) ?? "Unknown") : "Unknown",
}));
const ids = (list: typeof entries) => list.map((e) => e.stream.id);
const shown = (page: Page) =>
  page.locator("article:visible").evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.id));

test("a shared link combines filters, and chips, Back and Clear all update the results", async ({ page }) => {
  const deep = entries.filter((e) => e.stream.bitDepth === 24);
  const [first, second] = new Set(deep.flatMap((e) => e.station.genres));
  const either = deep.filter(({ station: s }) => s.genres.includes(first) || s.genres.includes(second));
  const query = new URLSearchParams([
    ["preset", "24"],
    ["genre", first],
    ["genre", second],
  ]);
  await page.goto(`/?${query}`);
  expect(await shown(page)).toEqual(ids(either));
  await expect(page.locator('[data-preset="24"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-preset="all"]')).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#count")).toHaveText(new RegExp(`^${either.length} streams?$`));
  await expect(page.locator("#badge")).toHaveText("2");

  const chip = page.getByRole("button", { name: `Remove ${second}`, exact: true });
  await chip.click();
  expect(await shown(page)).toEqual(ids(deep.filter((e) => e.station.genres.includes(first))));
  await page.goBack();
  await expect(chip).toBeVisible();
  expect(await shown(page)).toEqual(ids(either));

  await page.locator("#chips .clear").click();
  expect(await shown(page)).toEqual(ids(entries));
  await page.locator('[data-preset="hi"]').click();
  expect(await shown(page)).toEqual(ids(entries.filter((e) => presets[2].matches(e.stream))));
  expect(new URL(page.url()).search).toBe("?preset=hi");
});

test("names, genres, networks and countries are searchable, and every order applies", async ({ page }) => {
  await page.goto("/");
  const search = page.getByRole("searchbox");
  for (const value of ["name", "genre", "network", "country"] as const) {
    const texts = entries.map(({ station: s, country }) => ({
      name: s.name,
      genre: s.genres.join(" "),
      network: s.network ?? "",
      country,
    }));
    // Another order, case and spacing must not matter. Search can cover more text than these four.
    const text = texts.find((t) => t[value])?.[value] ?? "";
    await search.fill(`  ${text.toUpperCase().split(" ").reverse().join("  ")} `);
    const results = await shown(page);
    expect(results).toEqual(expect.arrayContaining(ids(entries.filter((_, i) => texts[i][value] === text))));
    expect(results.length, value).toBeLessThan(entries.length);
  }
  await search.fill("");
  const quality = ({ stream: s }: (typeof entries)[number]) => s.bitDepth * 1e6 + s.sampleRate;
  for (const [order, expected] of [
    ["quality", entries.toSorted((a, b) => quality(b) - quality(a))],
    ["country", entries.toSorted((a, b) => a.country.localeCompare(b.country, "en"))],
    ["za", entries.toReversed()],
    ["az", entries],
  ] as const) {
    await page.locator("#sort").selectOption(order);
    expect(await shown(page), order).toEqual(ids(expected));
  }
});

test("each row shows the country, the quality, the limits and the links of its stream", async ({ page }) => {
  await page.goto("/");
  const rows = await page.locator("article").evaluateAll((articles) =>
    articles.map((row) => {
      const link = (text: string) =>
        Array.from(row.querySelectorAll("a")).find((a) => a.textContent?.includes(text))?.href;
      return {
        place: row.querySelector(".country")?.textContent?.trim(),
        quality: row.querySelector(".quality")?.textContent?.replace(/\s+/g, " "),
        warnings: Array.from(row.querySelectorAll(".warnings span"), (el) => el.textContent),
        website: link("Station website"),
        report: link("Report a problem") ?? "",
      };
    }),
  );
  expect(rows).toHaveLength(entries.length);
  for (const [i, { station, stream: s, country }] of entries.entries()) {
    const { place, quality, warnings, website, report } = rows[i];
    expect(place, s.id).toBe(country);
    expect(quality, s.id).toContain(s.codec);
    expect(quality, s.id).toContain(`${s.bitDepth}-bit / ${s.sampleRate / 1000} kHz`);
    expect(quality?.match(/uses (\d+) bits/)?.[1], s.id).toBe(s.bitsUsed?.bits.toString());
    expect(warnings, s.id).toEqual([
      ...(s.url.startsWith("http:") ? ["HTTP · External player only"] : []),
      ...(s.redirectsToHttp ? ["Redirects to HTTP · External player only"] : []),
      ...(s.restriction ? [s.restriction] : []),
    ]);
    expect(website, s.id).toBe(station.website ? new URL(station.website).href : undefined);
    expect(new URL(report).searchParams.get("body"), s.id).toContain(`Stream ID: ${s.id}\n`);
  }
});

test("dark mode applies at once and stays after a reload", async ({ page }) => {
  await page.goto("/");
  const root = page.locator("html");
  await expect(root).not.toHaveClass(/dark/);
  await page.locator("#theme").click();
  await expect(root).toHaveClass(/dark/);
  await page.reload();
  await expect(root).toHaveClass(/dark/);
  await expect(page.locator("#theme")).toHaveAttribute("aria-pressed", "true");
});

test("playback continues after the time limit for connecting", async ({ page, baseURL }) => {
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === baseURL
      ? route.continue()
      : route.fulfill({ path: "tests/fixtures/silence.flac", contentType: "audio/flac" }),
  );
  await page.clock.install();
  await page.goto("/");
  await page.locator(".listen").first().click();
  const state = page.locator("#playing-state");
  await expect(state).toContainText("Live");
  // Let the position follow the simulated clock.
  await page.locator("#player audio").evaluate((el) => {
    Object.defineProperty(el, "currentTime", { get: () => performance.now() / 1000 });
  });
  await page.clock.runFor(120_000);
  await expect(state).toContainText("Live");
  await expect(page.locator("audio")).toHaveCount(1);
});

test("Escape returns the focus, and a click elsewhere closes the download menu", async ({ page }) => {
  await page.goto("/");
  const menu = page.locator(".download");
  await menu.locator("summary").click();
  await expect(menu).toHaveAttribute("open", "");
  await page.keyboard.press("Escape");
  await expect(menu).not.toHaveAttribute("open");
  await expect(menu.locator("summary")).toBeFocused();
  await menu.locator("summary").click();
  await page.locator("h1").click();
  await expect(menu).not.toHaveAttribute("open");
  const filters = page.locator("#filters");
  await filters.click();
  await expect(filters).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator("#options")).toBeHidden();
  await expect(filters).toBeFocused();
  await expect(filters).toHaveAttribute("aria-expanded", "false");
});
