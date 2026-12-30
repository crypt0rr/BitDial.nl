import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { readCatalog } from "../scripts/catalog.ts";

const entries = readCatalog();
const playable = entries.filter(({ stream }) => stream.url.startsWith("https:") && !stream.redirectsToHttp);
const url = (entry: (typeof entries)[number]) => new URL(entry.stream.url).href;
const track = await readFile("tests/fixtures/silence.ogg");
type Answer = "play" | "refuse" | "wait";

/** Answers every broadcaster and returns the requests. */
async function serve(page: Page, answer: (url: string) => Answer = () => "play") {
  const requests: string[] = [];
  await page.route(/^https:/, (route) => {
    const url = route.request().url();
    requests.push(url);
    const reply = answer(url);
    if (reply === "refuse") return route.abort();
    if (reply === "play") return route.fulfill({ contentType: "audio/ogg", body: track });
  });
  return requests;
}
/** Keeps the handlers of media keys and lock screens, which a test cannot press. */
const recordKeys = (page: Page) =>
  page.addInitScript(() => {
    const keys: Record<string, unknown> = {};
    Object.assign(window, { keys });
    navigator.mediaSession.setActionHandler = (action, handler) => {
      keys[action] = handler;
    };
  });
const press = (page: Page, action: string) =>
  page.evaluate((name) => {
    (window as unknown as { keys: Record<string, () => void> }).keys[name]();
  }, action);
const name = (page: Page) => page.locator("#playing-name");
const state = (page: Page) => page.locator("#playing-state");
const listen = (page: Page, entry: (typeof entries)[number]) =>
  page.locator(`article[data-id="${entry.stream.id}"] .listen`);
const position = (page: Page, index = 0) =>
  page
    .locator("#player audio")
    .nth(index)
    .evaluate((el: HTMLAudioElement) => el.currentTime);
async function start(page: Page, entry: (typeof entries)[number]) {
  await listen(page, entry).click();
  await expect(name(page)).toHaveText(entry.station.name);
  await expect(state(page)).toContainText("Live");
  // The first sound can follow a moment later.
  await expect.poll(() => position(page)).toBeGreaterThan(0);
}

test("Next and Previous turn through the playable stations of the list", async ({ page }) => {
  await recordKeys(page);
  const requests = await serve(page);
  await page.goto("/?sort=za");
  const order = [...playable].reverse();
  await start(page, order[0]);
  await page.locator("#next").click();
  await expect(name(page)).toHaveText(order[1].station.name);
  await expect(state(page)).toContainText("Live");
  await expect(listen(page, order[1])).toHaveAccessibleName(`Stop ${order[1].station.name}`);
  await expect(listen(page, order[0])).toHaveAccessibleName(`Play ${order[0].station.name}`);
  // Headsets, keyboards and lock screens do the same.
  await press(page, "nexttrack");
  await expect(name(page)).toHaveText(order[2].station.name);
  await expect(state(page)).toContainText("Live");
  await press(page, "previoustrack");
  await expect(name(page)).toHaveText(order[1].station.name);
  await expect(state(page)).toContainText("Live");
  expect(new Set(requests)).toEqual(new Set(order.slice(0, 3).map(url)));

  // The list starts again after the last station, and the page moves along.
  await page.locator("#previous").click();
  await expect(name(page)).toHaveText(order[0].station.name);
  await expect(state(page)).toContainText("Live");
  await page.locator("#previous").click();
  const last = order[order.length - 1];
  await expect(name(page)).toHaveText(last.station.name);
  await expect(listen(page, last)).toBeInViewport();
  await expect(page.locator("#previous")).toBeFocused();
});

test("the dial follows the filters and My stations", async ({ page }) => {
  await serve(page);
  const jazz = playable.filter(({ station }) => station.genres.includes("Jazz"));
  await page.goto("/?genre=Jazz");
  await start(page, jazz[jazz.length - 1]);
  await page.locator("#next").click();
  await expect(name(page)).toHaveText(jazz[0].station.name);
  await expect(state(page)).toContainText("Live");

  // The star in the player saves what the listener hears.
  const star = page.getByRole("button", { name: `Save ${jazz[0].station.name}`, exact: true }).last();
  await expect(page.locator("#keep")).toHaveAttribute("aria-pressed", "false");
  await star.press("Enter");
  await expect(page.locator("#keep")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(`article[data-id="${jazz[0].stream.id}"] .save`)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.locator("#next").click();
  await expect(name(page)).toHaveText(jazz[1].station.name);
  await expect(page.locator("#keep")).toHaveAttribute("aria-pressed", "false");
  await expect(state(page)).toContainText("Live");
  await page.locator('[data-preset="mine"]').click();
  await page.locator("#next").click();
  await expect(name(page)).toHaveText(jazz[0].station.name);
  await expect(state(page)).toContainText("Live");
  await page.locator("#next").click();
  await expect(page.locator("#toast")).toHaveText("No other station in this list plays in the browser.");
  await expect(name(page)).toHaveText(jazz[0].station.name);
  // The row leaves the list, but the focus stays in the player.
  await page.locator("#keep").press("Enter");
  await expect(page.locator("#keep")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#keep")).toBeFocused();
  await expect(page.locator("#empty")).toBeVisible();
});

test("the old station plays on until the new one has sound", async ({ page }) => {
  let online = false;
  const [first, second] = playable;
  const gate = Promise.withResolvers<void>();
  await page.route(/^https:/, async (route) => {
    if (route.request().url() === url(second) && !online) await gate.promise;
    await route.fulfill({ contentType: "audio/ogg", body: track }).catch(() => {});
  });
  await page.goto("/");
  await start(page, first);
  await page.locator("#player audio").evaluate((el) => {
    el.dataset.first = "";
  });
  await page.locator("#next").click();
  await expect(name(page)).toHaveText(second.station.name);
  await expect(state(page)).toHaveText("Connecting…");
  await expect(page.locator("#player audio")).toHaveCount(2);
  const before = await position(page);
  await expect.poll(() => position(page)).toBeGreaterThan(before + 0.5);
  // Mute also counts for the station that is still audible.
  await page.locator("#mute").click();
  for (const audio of await page.locator("#player audio").all())
    await expect(audio).toHaveJSProperty("muted", true);

  // Previous returns to the same audio, without a new start.
  await page.locator("#previous").click();
  await expect(name(page)).toHaveText(first.station.name);
  await expect(state(page)).toContainText("Live");
  await expect(page.locator("#player audio")).toHaveCount(1);
  expect(await position(page)).toBeGreaterThan(before);
  await expect(page.locator("#player audio")).toHaveAttribute("data-first");

  await page.locator("#next").click();
  await expect(page.locator("#player audio")).toHaveCount(2);
  online = true;
  gate.resolve();
  await expect(page.locator("#player audio")).toHaveCount(1);
  await expect(state(page)).toContainText("Live");
  await expect(name(page)).toHaveText(second.station.name);
  await page.locator("#stop").click();
  await expect(page.locator("audio")).toHaveCount(0);
  await expect(page.locator("#player")).toBeHidden();
});

test("quick presses connect only to the last station", async ({ page }) => {
  const requests = await serve(page);
  await page.goto("/");
  await start(page, playable[0]);
  await page.locator("#next").evaluate((el: HTMLElement) => {
    for (let i = 0; i < 4; i++) el.click();
  });
  await expect(name(page)).toHaveText(playable[4].station.name);
  await expect(state(page)).toContainText("Live");
  await expect(page.locator("#player audio")).toHaveCount(1);
  expect(new Set(requests)).toEqual(new Set([url(playable[0]), url(playable[4])]));
});

test("the dial passes stations that do not start", async ({ page }) => {
  const [first, down, silent, next] = playable;
  const answers: Record<string, Answer> = { [url(down)]: "refuse", [url(silent)]: "wait" };
  await page.clock.install();
  await serve(page, (request) => answers[request] ?? "play");
  await page.goto("/");
  await start(page, first);
  await page.locator("#next").click();
  await page.clock.runFor(400);
  await expect(page.locator("#toast")).toHaveText(
    `${down.station.name} did not start. Trying another station.`,
  );
  await expect(name(page)).toHaveText(silent.station.name);
  await page.clock.runFor(11_000);
  await expect(name(page)).toHaveText(next.station.name);
  await page.clock.runFor(400);
  await expect(state(page)).toContainText("Live");
  await expect(page.locator("#player audio")).toHaveCount(1);
});

test("the music goes on when no other station starts", async ({ page }) => {
  let online = true;
  // The first station keeps its connection, so that the test sound cannot run out in the meantime.
  const all = await serve(page, (request) => (online || request === url(playable[0]) ? "play" : "refuse"));
  const others = () => new Set(all.splice(0).filter((request) => request !== url(playable[0])));
  await page.goto("/");
  await start(page, playable[0]);
  online = false;
  await page.locator("#next").click();
  await expect(page.locator("#toast")).toHaveText(
    `${playable[4].station.name} can’t play here. Try Copy URL in your own player.`,
    { timeout: 20_000 }, // Firefox takes a second for every refusal.
  );
  await expect(name(page)).toHaveText(playable[0].station.name);
  await expect(state(page)).toContainText("Live");
  await expect(listen(page, playable[0])).toHaveAccessibleName(/^Stop /);
  expect(others()).toEqual(new Set(playable.slice(1, 5).map(url)));
  // The same goes for a station that the listener picks, but then the player tries no other one.
  await listen(page, playable[9]).click();
  await expect(page.locator("#toast")).toContainText(`${playable[9].station.name} can’t play here.`);
  await expect(name(page)).toHaveText(playable[0].station.name);
  expect(others()).toEqual(new Set([url(playable[9])]));

  // Without music there is nothing to return to.
  await page.locator("#stop").click();
  await listen(page, playable[9]).click();
  await expect(state(page)).toHaveText("Can’t play here. Try Copy URL in your own player.");
  online = true;
  await page.locator("#next").click();
  await expect(name(page)).toHaveText(playable[10].station.name);
  await expect(state(page)).toContainText("Live");
});

test("Surprise me plays every station of the list once before it repeats one", async ({ page }) => {
  await serve(page);
  const jazz = playable.filter(({ station }) => station.genres.includes("Jazz")).slice(0, 4);
  const names = jazz.map(({ station }) => station.name);
  await page.goto(`/?stations=${jazz.map(({ stream }) => stream.id).join(".")}`);
  const heard: (string | null)[] = [];
  for (const _ of names) {
    await page.locator("#surprise").click();
    await expect(state(page)).toContainText("Live");
    await expect(page.locator("#player audio")).toHaveCount(1);
    heard.push(await name(page).textContent());
  }
  expect(heard.toSorted()).toEqual(names.toSorted());
  await page.locator("#surprise").click();
  await expect(name(page)).not.toHaveText(heard[3] ?? "");
  await page.getByRole("searchbox").fill("no station matches this");
  await page.locator("#surprise").click();
  await expect(page.locator("#toast")).toHaveText("No other station in this list plays in the browser.");
});

test("a visit that starts on a station page has a star in the player, but no list to turn through", async ({
  page,
}) => {
  await recordKeys(page);
  await serve(page);
  const [{ station }] = playable;
  await page.goto("/");
  const link = page.getByRole("link", { name: station.name, exact: true }).first();
  await page.goto((await link.getAttribute("href")) ?? "");
  await page.locator(".listen").first().click();
  await expect(state(page)).toContainText("Live");
  await expect(page.locator("#next")).toBeHidden();
  await expect(page.locator("#previous")).toBeHidden();
  expect(await page.evaluate(() => Object.keys((window as unknown as { keys: object }).keys))).toEqual([]);
  await page.locator("#keep").click();
  await expect(page.locator("article .save").first()).toHaveAttribute("aria-pressed", "true");
});

for (const width of [320, 390, 620, 1280])
  test(`the player fits at ${width} pixels`, async ({ page }) => {
    await serve(page);
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await start(page, playable[0]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const player = await page.locator("#player").boundingBox();
    const boxes = [];
    for (const id of ["#keep", "#previous", "#stop", "#next", "#mute", "#volume"]) {
      const box = await page.locator(id).boundingBox();
      if (!box || !player) throw new Error(`${id} is not visible`);
      expect(box.x).toBeGreaterThanOrEqual(player.x);
      expect(box.x + box.width).toBeLessThanOrEqual(player.x + player.width);
      boxes.push(box);
    }
    // Buttons that overlap would take each other's clicks.
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y).toBe(true);
    // The name keeps enough room to recognize the station.
    expect((await name(page).boundingBox())?.width).toBeGreaterThan(130);
  });
