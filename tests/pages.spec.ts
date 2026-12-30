import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { readCatalog } from "../scripts/catalog.ts";

const entries = readCatalog();
const playable = entries.filter(({ stream }) => stream.url.startsWith("https:") && !stream.redirectsToHttp);
const track = await readFile("tests/fixtures/silence.ogg");
// A filter that leaves some stations, so that the order of the whole list differs.
const jazz = playable.filter(({ station }) => station.genres.includes("Jazz"));

/** Answers every broadcaster and returns the requests. */
async function serve(page: Page) {
  const requests: string[] = [];
  await page.route(/^https:/, (route) => {
    requests.push(route.request().url());
    return route.fulfill({ contentType: "audio/ogg", body: track });
  });
  return requests;
}
/** Counts the documents that the browser loads. */
function countLoads(page: Page) {
  const loads: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) loads.push(new URL(request.url()).pathname);
  });
  return loads;
}
const name = (page: Page) => page.locator("#playing-name");
const state = (page: Page) => page.locator("#playing-state");
const article = (page: Page, entry: (typeof entries)[number]) =>
  page.locator(`article[data-id="${entry.stream.id}"]`);
const position = (page: Page) =>
  page.locator("#player audio").evaluate((el: HTMLAudioElement) => el.currentTime);
async function start(page: Page, entry: (typeof entries)[number]) {
  await article(page, entry).locator(".listen").click();
  await expect(name(page)).toHaveText(entry.station.name);
  await expect(state(page)).toContainText("Live");
  await expect.poll(() => position(page)).toBeGreaterThan(0);
  // A new element would start again at zero.
  await page.locator("#player audio").evaluate((el) => el.setAttribute("data-first", ""));
}
async function playsOn(page: Page) {
  await expect(page.locator("#player audio")).toHaveCount(1);
  await expect(page.locator("#player audio")).toHaveAttribute("data-first");
  const before = await position(page);
  await expect.poll(() => position(page)).toBeGreaterThan(before);
  await expect(state(page)).toContainText("Live");
}
const heading = (page: Page) => page.getByRole("heading", { level: 1 });

test("the station plays on while other pages open, and Back returns to the same list", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  const loads = countLoads(page);
  await serve(page);
  await page.goto("/?genre=Jazz&sort=za");
  const [first] = jazz;
  const row = article(page, first);
  await start(page, first);
  await row.locator(".expand").click();
  // Playwright can scroll before it clicks.
  await page.evaluate(() => {
    document.addEventListener("click", () => Object.assign(window, { left: scrollY }), { once: true });
  });
  await row.locator(".station-link").click();
  await expect(heading(page)).toHaveText(first.station.name);
  await expect(page).toHaveURL(/\/stations\/[^/]+\/$/);
  await expect(page).toHaveTitle(new RegExp(`^${RegExp.escape(first.station.name)} – `));
  await expect(page.locator("title, [rel=canonical], [name=description]")).toHaveCount(3);
  expect(await page.locator("[rel=canonical]").getAttribute("href")).toBe(
    `https://bitdial.nl${new URL(page.url()).pathname}`,
  );
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await expect(heading(page)).toBeFocused();
  await expect(row.locator(".listen")).toHaveAccessibleName(`Stop ${first.station.name}`);
  await playsOn(page);

  // Another station page and the home page.
  const link = page.locator(".station-page section .links a").first();
  const other = ((await link.textContent()) ?? "").trim();
  await link.click();
  await expect(heading(page)).toHaveText(other);
  await expect(page.locator("main")).toHaveCount(1);
  await playsOn(page);
  await page.locator(".back").click();
  await expect(page.locator("#count")).toHaveText(`${entries.length} streams`);
  await expect(page).toHaveURL(/:\d+\/$/);
  await playsOn(page);

  await page.goBack();
  await expect(heading(page)).toHaveText(other);
  await page.goBack();
  await expect(heading(page)).toHaveText(first.station.name);
  await page.goBack();
  await expect(page).toHaveURL(/\/\?genre=Jazz&sort=za$/);
  await expect(page.locator("#badge")).toHaveText("1");
  await expect(page.locator("#sort")).toHaveValue("za");
  await expect(row.locator(".details")).toBeVisible();
  const scroll = await page.evaluate(() => (window as unknown as { left: number }).left);
  expect(scroll).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(scroll, -1);
  await expect(row.locator(".listen")).toHaveAccessibleName(`Stop ${first.station.name}`);
  await playsOn(page);
  await page.goForward();
  await expect(heading(page)).toHaveText(first.station.name);
  await playsOn(page);
  expect(loads).toEqual(["/"]);

  // The button on the page of the station stops it.
  await row.locator(".listen").click();
  await expect(page.locator("#player")).toBeHidden();
  await expect(row.locator(".listen")).toBeFocused();
  await page.goBack();
  await expect(row.locator(".listen")).toHaveAccessibleName(`Play ${first.station.name}`);
  expect(problems).toEqual([]);
});

test("Next follows the list that the listener left", async ({ page }) => {
  await serve(page);
  await page.goto("/?genre=Jazz");
  await start(page, jazz[0]);
  await article(page, jazz[0]).locator(".station-link").click();
  await expect(heading(page)).toHaveText(jazz[0].station.name);
  await page.locator("#next").click();
  await expect(name(page)).toHaveText(jazz[1].station.name);
  await expect(state(page)).toContainText("Live");
  await expect(heading(page)).toHaveText(jazz[0].station.name);
  await expect(article(page, jazz[0]).locator(".listen")).toHaveAccessibleName(
    `Play ${jazz[0].station.name}`,
  );
  // This page has no button of the station that plays, so the focus goes to the top of the page.
  await page.locator("#stop").click();
  await expect(page.locator("#player")).toBeHidden();
  await expect(heading(page)).toBeFocused();
});

test("the list works when the visit starts on a station page", async ({ page }) => {
  const loads = countLoads(page);
  await serve(page);
  const [first] = playable;
  await page.goto("/");
  const path = (await article(page, first).locator(".station-link").getAttribute("href")) ?? "";
  await page.goto(path);
  await start(page, first);
  await article(page, first).locator(".save").click();
  await expect(page.locator("#next")).toBeHidden();
  await page.locator(".back").click();
  await expect(page).toHaveTitle(/^Lossless Internet Radio/);
  await expect(article(page, first).locator(".listen")).toHaveAccessibleName(`Stop ${first.station.name}`);
  await playsOn(page);
  await expect(page.locator("[data-preset=mine] span")).toHaveText("1");
  await page.keyboard.press("/");
  await expect(page.locator("#query")).toBeFocused();
  await page.locator("#query").fill(playable[1].station.name);
  await expect(article(page, playable[1])).toBeVisible();
  await expect(article(page, first)).toBeHidden();
  await page.locator("#query").fill("");
  await page.locator("#next").click();
  await expect(name(page)).toHaveText(playable[1].station.name);
  await page.goBack();
  await expect(heading(page)).toHaveText(first.station.name);
  // The search box is out of sight, so its shortcut does nothing.
  await page.keyboard.press("/");
  await page.goForward();
  await expect(page.locator("#query")).toBeEnabled();
  expect(loads).toEqual(["/", path]);
});

test("a refresh on another page resumes the station, and Back still returns to the list", async ({
  page,
  browserName,
}) => {
  test.skip(browserName === "webkit", "WebKit has no setting to allow sound after a refresh.");
  await serve(page);
  await page.goto("/?genre=Jazz");
  await start(page, jazz[0]);
  await article(page, jazz[1]).locator(".station-link").click();
  await expect(heading(page)).toHaveText(jazz[1].station.name);
  await page.reload();
  await expect(heading(page)).toHaveText(jazz[1].station.name);
  await expect(name(page)).toHaveText(jazz[0].station.name);
  await expect(state(page)).toContainText("Live");
  await page.goBack();
  await expect(article(page, jazz[0]).locator(".listen")).toHaveAccessibleName(
    `Stop ${jazz[0].station.name}`,
  );
  await expect(page.locator("#badge")).toHaveText("1");
  await expect(state(page)).toContainText("Live");
});

test("a page that cannot open in place loads as usual", async ({ page }) => {
  const loads = countLoads(page);
  await page.goto("/");
  const links = page.locator(".station-link");
  const path = async (index: number) => (await links.nth(index).getAttribute("href")) ?? "";
  const [released, broken] = [await path(0), await path(3)];
  // A release changes the names of the scripts.
  await page.route(`**${released}`, async (route) => {
    if (route.request().isNavigationRequest()) return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replaceAll(".js", ".new.js") });
  });
  await links.first().click();
  await expect(page.locator(".station-page")).toBeVisible();
  await expect.poll(() => loads).toEqual(["/", released]);
  await page.goto("/");
  await page.route(`**${broken}`, (route) =>
    route.request().isNavigationRequest() ? route.continue() : route.abort(),
  );
  await links.nth(3).click();
  await expect(page.locator(".station-page")).toBeVisible();
  await expect.poll(() => loads).toEqual(["/", released, "/", broken]);
});

test("the list stays usable while a page loads slowly", async ({ page }) => {
  await page.goto("/");
  const link = page.locator(".station-link").first();
  await page.route(`**${await link.getAttribute("href")}`, () => {});
  await link.click();
  await expect(page.locator("#toast")).toHaveText("Opening the page…");
  await page.locator("#query").fill("jazz");
  await expect(page).toHaveURL(/:\d+\/\?q=jazz$/);
  await expect(page.locator("#query")).toHaveValue("jazz");
  await expect(page.locator(".station-page")).toHaveCount(0);
  await page.goBack({ waitUntil: "commit" });
  await expect(page).toHaveURL(/:\d+\/$/);
  await expect(page.locator("#query")).toHaveValue("");
});

test("browsers without the Navigation API load every page", async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, "navigation");
    Reflect.deleteProperty(Window.prototype, "navigation");
  });
  const loads = countLoads(page);
  await serve(page);
  await page.goto("/");
  await start(page, playable[0]);
  await article(page, playable[0]).locator(".station-link").click();
  await expect(heading(page)).toHaveText(playable[0].station.name);
  await expect(page.locator("#player")).toBeHidden();
  expect(loads).toHaveLength(2);
  await page.goBack();
  await expect(page.locator("#query")).toBeEnabled();
});
