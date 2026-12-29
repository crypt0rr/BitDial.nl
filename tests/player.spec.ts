import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

// 20 seconds of silence, as one Ogg stream.
const track = await readFile("tests/fixtures/silence.ogg");
type Answer = { body: Buffer; headers?: Record<string, string> } | "refuse" | "wait";

/** Answers every broadcaster and returns the requests. Playwright lets the page read a reply without headers. */
async function serve(page: Page, answer: (request: number) => Answer) {
  const requests: string[] = [];
  await page.route(/^https:/, (route) => {
    const reply = answer(requests.push(route.request().url()));
    if (reply === "refuse") return route.abort();
    if (reply !== "wait") return route.fulfill({ contentType: "audio/ogg", ...reply });
  });
  return requests;
}
/** Safari plays Ogg FLAC itself. This turns every browser into one that cannot, like an older iPhone. */
const withoutOgg = (page: Page) =>
  page.addInitScript(() => {
    HTMLMediaElement.prototype.canPlayType = () => "";
  });
const state = (page: Page) => page.locator("#playing-state");
const audio = (page: Page) => page.locator("#player audio");
const position = (page: Page) => audio(page).evaluate((el: HTMLAudioElement) => el.currentTime);
const play = (page: Page) => page.locator(".listen").first().click();

test("the page reads an Ogg stream over one connection until playback is stopped", async ({ page }) => {
  await withoutOgg(page);
  const requests = await serve(page, () => ({ body: track }));
  await page.goto("/");
  await play(page);
  await expect(state(page)).toContainText("Live");
  await expect.poll(() => position(page)).toBeGreaterThan(0.5);
  await expect(audio(page)).toHaveAttribute("src", /^blob:/);
  await page.locator("#stop").click();
  await expect(page.locator("audio")).toHaveCount(0);
  await expect(page.locator("#player")).toBeHidden();
  expect(requests).toHaveLength(1);
});

test("playback continues when the next track starts a new Ogg stream", async ({ page }) => {
  await withoutOgg(page);
  await serve(page, () => ({ body: Buffer.concat([track, track]) }));
  await page.goto("/");
  await play(page);
  await expect(state(page)).toContainText("Live");
  await audio(page).evaluate((el: HTMLAudioElement) => {
    el.playbackRate = 8;
  });
  await expect.poll(() => position(page), { timeout: 20_000 }).toBeGreaterThan(22);
  await expect(state(page)).toContainText("Live");
  // The connection ends after the second track.
  await expect(state(page)).toHaveText("The stream stopped.", { timeout: 20_000 });
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(state(page)).toContainText("Live");
});

test("the browser connects itself when the broadcaster keeps the stream closed to pages", async ({
  page,
}) => {
  await withoutOgg(page);
  const headers = { "access-control-allow-origin": "https://example.org" };
  const requests = await serve(page, () => ({ body: track, headers }));
  await page.goto("/");
  await play(page);
  await expect(state(page)).toContainText("Live");
  await expect(audio(page)).toHaveAttribute("src", /^https:/);
  expect(new Set(requests).size).toBe(1);
});

test("the browser connects itself when the page gets no sound for 20 seconds", async ({ page }) => {
  await withoutOgg(page);
  await page.clock.install();
  await serve(page, () => "wait");
  await page.goto("/");
  await play(page);
  await expect(audio(page)).toHaveAttribute("src", /^blob:/);
  await page.clock.runFor(21_000);
  await expect(audio(page)).toHaveAttribute("src", /^https:/);
  await expect(state(page)).toContainText("Still connecting");
});

test("a pause while connecting lasts when the browser has to connect itself", async ({ page }) => {
  await withoutOgg(page);
  const gate = Promise.withResolvers<void>();
  await page.route(/^https:/, async (route) => {
    await gate.promise;
    await route.abort();
  });
  await page.goto("/");
  await play(page);
  await audio(page).evaluate((el: HTMLAudioElement) => el.pause());
  await expect(state(page)).toHaveText("Paused");
  gate.resolve();
  await expect(state(page)).toContainText("Copy URL");
  await expect(page.locator("audio")).toHaveCount(0);
});

test("Safari keeps its own player for the streams that it supports", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { ManagedMediaSource: window.MediaSource });
    HTMLMediaElement.prototype.canPlayType = () => "probably";
  });
  const requests = await serve(page, () => ({ body: track }));
  await page.goto("/");
  await play(page);
  await expect(state(page)).toContainText("Live");
  await expect(audio(page)).toHaveAttribute("src", /^https:/);
  expect(new Set(requests).size).toBe(1);
});
