import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { readCatalog } from "../scripts/catalog.ts";
import { playlist } from "../src/lib/catalog.ts";

const entries = readCatalog();
const picks = [entries[2], entries[5], entries[9]];
const ids = (list: typeof entries) => list.map((e) => e.stream.id);
const star = (page: Page, entry: (typeof entries)[number]) =>
  page.locator(`article[data-id="${entry.stream.id}"] .save`);
const shown = (page: Page) =>
  page.locator("article:visible").evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.id));
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("stations") ?? "[]"));
const mine = '[data-preset="mine"]';
const link = (list: string[]) => `/?stations=${list.join(".")}`;

// The page may only write to the clipboard, so record what it writes.
const recordClipboard = (page: Page) =>
  page.addInitScript(() => {
    navigator.clipboard.writeText = async (text) => {
      document.documentElement.dataset.copied = text;
    };
  });

async function download(page: Page) {
  const event = page.waitForEvent("download");
  await page.locator("#download-shown").click();
  const file = await event;
  return { name: file.suggestedFilename(), text: await readFile(await file.path(), "utf8") };
}

test("saved stations stay after a reload, and the last one leaves an explanation", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#selection")).toBeHidden();
  for (const entry of picks) await star(page, entry).click();
  await expect(page.locator("#toast")).toHaveText("Saved to My stations");
  await page.locator(mine).click();
  expect(new URL(page.url()).search).toBe("?preset=mine");
  await page.reload();
  expect(await shown(page)).toEqual(ids(picks));
  await expect(page.locator(`${mine} span`)).toHaveText("3");
  await expect(page.locator("#count")).toHaveText("3 streams");
  await expect(star(page, picks[0])).toHaveAttribute("aria-pressed", "true");

  // Filters narrow the saved stations too.
  await page.getByRole("searchbox").fill(picks[1].station.name);
  expect(await shown(page)).toContain(picks[1].stream.id);
  expect((await shown(page)).length).toBeLessThan(3);
  await page.getByRole("searchbox").fill("");

  // The row disappears, so the focus moves to a neighbor and stays in the list.
  await star(page, picks[1]).press("Enter");
  expect(await shown(page)).toEqual(ids([picks[0], picks[2]]));
  await expect(star(page, picks[2])).toBeFocused();
  await star(page, picks[2]).press("Enter");
  await expect(star(page, picks[0])).toBeFocused();
  await star(page, picks[0]).press("Enter");
  await expect(page.locator(mine)).toBeFocused();
  await expect(page.locator("#empty h2")).toHaveText("No saved stations yet");
  await expect(page.locator("#selection")).toBeHidden();
  expect(await stored(page)).toEqual([]);

  await page.locator("#empty .clear").click();
  expect(await shown(page)).toEqual(ids(entries));
  await page.getByRole("searchbox").fill("no-results-here");
  await expect(page.locator("#empty h2")).toHaveText("No streams found");
});

test("the list downloads as one M3U in the format of the other playlists", async ({ page }) => {
  await page.goto("/");
  for (const entry of picks) await star(page, entry).click();
  await page.locator(mine).click();
  expect(await download(page)).toEqual({ name: "BitDial-My-Stations.m3u", text: playlist(picks) });

  const genre = entries.flatMap((e) => e.station.genres)[0];
  await page.goto(`/?genre=${encodeURIComponent(genre)}&sort=za`);
  const matches = entries.filter((e) => e.station.genres.includes(genre)).reverse();
  expect(await download(page)).toEqual({ name: "BitDial-Selection.m3u", text: playlist(matches) });
});

test("a copied link opens the same stations for someone else and keeps their own list", async ({
  page,
  browser,
  baseURL,
}) => {
  await recordClipboard(page);
  await page.goto("/");
  for (const entry of picks) await star(page, entry).click();
  await page.locator(mine).click();
  await page.locator("#copy-link").click();
  await expect(page.locator("#toast")).toHaveText("Link copied");
  const copied = await page.evaluate(() => document.documentElement.dataset.copied);
  expect(copied).toBe(baseURL + link(ids(picks)));

  const context = await browser.newContext({ baseURL });
  try {
    const other = await context.newPage();
    await recordClipboard(other);
    await other.goto("/");
    await star(other, entries[0]).click();
    await star(other, picks[0]).click();
    await other.goto(copied ?? "");
    expect(await shown(other)).toEqual(ids(picks));
    await expect(other.locator("#selection")).toContainText("Shared with you.");
    expect(await stored(other)).toEqual(ids([entries[0], picks[0]]));

    // A filter in the shared list ends up in the address, and Back returns to the full list.
    const depth = `${picks[0].stream.bitDepth}-bit`;
    await other.goto(`${link(ids(picks))}&depth=${depth}`);
    expect(await shown(other)).toEqual(ids(picks.filter((e) => `${e.stream.bitDepth}-bit` === depth)));
    await other.locator("#chips .clear").click();
    expect(await shown(other)).toEqual(ids(entries));
    await other.locator('[data-preset="shared"]').click();
    expect(new URL(other.url()).search).toBe(link(ids(picks)).slice(1));
    await other.locator('[data-preset="24"]').click();
    await other.goBack();
    expect(await shown(other)).toEqual(ids(picks));
    await other.locator("#copy-link").click();
    await expect(other.locator("html")).toHaveAttribute("data-copied", copied ?? "");

    await other.locator("#save-shown").click();
    await expect(other.locator("#toast")).toHaveText("Saved 2 stations");
    await expect(other.locator("#save-shown")).toBeHidden();
    await expect(other.locator(mine)).toBeFocused();
    expect(await stored(other)).toEqual(ids([entries[0], picks[0], picks[1], picks[2]]));
  } finally {
    await context.close();
  }
});

test("the address becomes the link when the clipboard is unavailable", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException("Denied", "NotAllowedError"));
  });
  await page.goto("/");
  await star(page, picks[0]).click();
  await page.locator(mine).click();
  await page.locator("#copy-link").click();
  await expect(page.locator("#toast")).toHaveText("Copy the address of this page to share it.");
  expect(new URL(page.url()).search).toBe(link(ids([picks[0]])).slice(1));
  expect(await shown(page)).toEqual(ids([picks[0]]));
});

test("stations that are no longer listed are counted and can be removed", async ({ page }) => {
  const list = [picks[0].stream.id, "withdrawn-one", "withdrawn-two"];
  await page.goto(link(list));
  expect(await shown(page)).toEqual(ids([picks[0]]));
  await expect(page.locator("#selection span")).toHaveText(
    "Shared with you. 2 stations are no longer listed.",
  );
  await expect(page.locator("#forget")).toBeHidden();
  await page.locator("#save-shown").click();
  expect(await stored(page)).toEqual(ids([picks[0]]));

  // Text from a link or from storage never becomes part of the page.
  await page.goto(link(["<img src=x>", "%22%5D"]));
  await expect(page.locator("article:visible")).toHaveCount(0);
  await expect(page.locator("#selection span")).toHaveText(
    "Shared with you. 2 stations are no longer listed.",
  );
  await expect(page.locator("#download-shown")).toBeHidden();

  await page.evaluate((value) => localStorage.setItem("stations", JSON.stringify(value)), list.slice(0, 2));
  await page.goto("/?preset=mine");
  await expect(page.locator("#selection span")).toHaveText(
    "Saved in this browser. 1 station is no longer listed.",
  );
  await expect(page.locator(`${mine} span`)).toHaveText("1");
  await page.locator("#forget").click();
  await expect(page.locator("#forget")).toBeHidden();
  expect(await stored(page)).toEqual(ids([picks[0]]));
});

test("the star works on a station page, and open tabs follow", async ({ page, context }) => {
  await page.goto("/?preset=mine");
  const other = await context.newPage();
  await other.goto("/");
  await other.locator(`article[data-id="${picks[0].stream.id}"] .station-link`).click();
  await expect(other).toHaveURL(/\/stations\//);
  const saved = star(other, picks[0]);
  await saved.click();
  await expect(saved).toHaveAttribute("aria-pressed", "true");
  await expect(other.locator("#toast")).toHaveText("Saved to My stations");
  await expect.poll(() => shown(page)).toEqual(ids([picks[0]]));

  // Back can restore a page that missed the change.
  await page.evaluate((id) => {
    localStorage.setItem("stations", JSON.stringify([id]));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  }, picks[1].stream.id);
  expect(await shown(page)).toEqual(ids([picks[1]]));
});

test("a slow connection does not claim that there are no saved stations", async ({ page }) => {
  await page.goto("/");
  await star(page, picks[0]).click();
  const gate = Promise.withResolvers<void>();
  await page.route("**/_astro/Layout*_script_*.js", async (route) => {
    await gate.promise;
    await route.continue();
  });
  try {
    await page.goto("/?preset=mine", { waitUntil: "commit" });
    await expect(page.getByRole("searchbox")).toBeEnabled();
    await expect(page.locator("#empty")).toBeHidden();
  } finally {
    gate.resolve();
  }
  await expect.poll(() => shown(page)).toEqual(ids([picks[0]]));
});

test("the star works for one page when the browser blocks or damages storage", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("stations", "{broken"));
  await page.reload();
  await expect(page.locator(`${mine} span`)).toHaveText("0");
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Full", "QuotaExceededError");
    };
  });
  await star(page, picks[0]).click();
  await expect(page.locator("#toast")).toContainText("Your browser blocks storage");
  await page.locator(mine).click();
  expect(await shown(page)).toEqual(ids([picks[0]]));
});

for (const width of [320, 390, 768, 1024, 1280])
  test(`the lists, stars and actions fit at ${width} pixels`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto(link([...ids(picks), "withdrawn-one"]));
    await expect(page.locator("#selection")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    // Buttons that overlap would take each other's clicks.
    await star(page, picks[0]).click();
    await expect(star(page, picks[0])).toHaveAttribute("aria-pressed", "true");
    await page.locator(`article[data-id="${picks[0].stream.id}"] .expand`).click();
    await expect(page.locator(`#info-${picks[0].stream.id}`)).toBeVisible();
    await page.locator(mine).click();
    expect(await shown(page)).toEqual(ids([picks[0]]));
  });
