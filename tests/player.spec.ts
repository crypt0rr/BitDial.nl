import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

// 20 seconds of silence, as one Ogg stream.
const track = await readFile("tests/fixtures/silence.ogg");
/** The same audio as another Ogg stream. */
const nextTrack = Buffer.from(track);
for (let page = 0; page >= 0; page = nextTrack.indexOf("OggS", page + 1)) nextTrack[page + 14]++;
/** The same audio with these tags, which are in the second page. The player does not verify checksums. */
function tagged(data: Buffer, ...tags: string[]) {
  const number = (value: number) => Buffer.from(Uint32Array.of(value).buffer);
  const text = (value: string) => [number(Buffer.byteLength(value)), Buffer.from(value)];
  const block = Buffer.concat([number(0x84), ...text("test"), number(tags.length), ...tags.flatMap(text)]);
  const second = data.indexOf("OggS", 1);
  const page = Buffer.from([...data.subarray(second, second + 26), 1, block.length, ...block]);
  return Buffer.concat([data.subarray(0, second), page, data.subarray(data.indexOf("OggS", second + 1))]);
}
/** Eight seconds in 24-bit / 48 kHz that use 10 bits. */
const padded = await readFile("tests/fixtures/padded.ogg");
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
const faster = (page: Page) =>
  audio(page).evaluate((el: HTMLAudioElement) => {
    el.playbackRate = 8;
  });
const play = (page: Page) => page.locator(".listen").first().click();

test("the page reads an Ogg stream over one connection until playback is stopped", async ({ page }) => {
  await withoutOgg(page);
  const requests = await serve(page, () => ({ body: Buffer.concat([track, nextTrack]) }));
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
  await serve(page, () => ({ body: Buffer.concat([track, nextTrack]) }));
  await page.goto("/");
  await play(page);
  await expect(state(page)).toContainText("Live");
  await faster(page);
  await expect.poll(() => position(page), { timeout: 20_000 }).toBeGreaterThan(22);
  await expect(state(page)).toContainText("Live");
});

test("the artist and title change when the listener hears the next track", async ({ page }) => {
  await withoutOgg(page);
  const first = tagged(track, "ARTIST=Sigur Rós", "TITLE=<b>Hoppípolla</b>");
  const second = tagged(nextTrack, "title=Elton John - Your Song");
  await serve(page, (request) => (request === 1 ? { body: Buffer.concat([first, second]) } : "wait"));
  await page.goto("/");
  await play(page);
  const name = (await page.locator("#playing-name").textContent()) ?? "";
  const shown = page.locator("#playing-track");
  await expect(shown).toHaveText("Sigur Rós - <b>Hoppípolla</b>");
  // The next track has arrived, but plays later.
  await expect.poll(() => audio(page).evaluate((el: HTMLAudioElement) => el.buffered.end(0))).toBeCloseTo(40);
  await expect(shown).toHaveText("Sigur Rós - <b>Hoppípolla</b>");
  const metadata = () =>
    page.evaluate(() => [navigator.mediaSession.metadata?.title, navigator.mediaSession.metadata?.artist]);
  expect(await metadata()).toEqual(["Sigur Rós - <b>Hoppípolla</b>", name]);
  await faster(page);
  await expect(shown).toHaveText("Elton John - Your Song", { timeout: 20_000 });
  expect(await position(page)).toBeGreaterThanOrEqual(20);
  expect(await metadata()).toEqual(["Elton John - Your Song", name]);
  // The next station starts without the title of this one.
  await page.locator(".listen").nth(1).click();
  await expect(shown).toBeHidden();
  expect(await metadata()).toEqual([await page.locator("#playing-name").textContent(), ""]);
});

test("the player shows what the station really sends", async ({ page }) => {
  await withoutOgg(page);
  await serve(page, (request) => ({ body: request === 1 ? padded : track }));
  await page.goto("/");
  const stations = page.locator('article[data-depth="16-bit"][data-rate="44.1 kHz"] .listen');
  const numbers = page.locator("#playing-quality");
  await stations.first().click();
  await expect(numbers).toHaveText(/^\s*· uses\s10\sbits · \d+\skbps$/, { timeout: 15_000 });
  const kbps = Number((await numbers.textContent())?.match(/(\d+)\skbps/)?.[1]);
  expect(Math.abs(kbps / ((padded.length * 8) / 8 / 1000) - 1)).toBeLessThan(0.1);
  // The list says 16-bit / 44.1 kHz.
  await expect(state(page)).toHaveText("Live · 24-bit / 48 kHz");
  // Screen readers would announce every new number over the music.
  await expect(page.locator("[role=status] #playing-quality")).toHaveCount(0);
  await expect(page.locator("[role=status] #playing-state")).toHaveCount(1);
  // The next station starts without the numbers of this one. Silence fills no bits, which is not a fault.
  await stations.nth(1).click();
  await expect(numbers).toHaveText(/^\s*· \d+\skbps$/, { timeout: 15_000 });
});

test("the name of the station and placeholders are not shown as a title", async ({ page }) => {
  await withoutOgg(page);
  await page.goto("/");
  const name = await page.locator("article:has(.listen)").first().getAttribute("data-name");
  let title = "";
  await serve(page, () => ({ body: tagged(track, `TITLE=${title}`) }));
  for (const [i, text] of [name?.toUpperCase() ?? "", "Now Playing info goes here"].entries()) {
    title = text;
    await page.locator(".listen").nth(i).click();
    await expect(state(page)).toContainText("Live");
    await expect.poll(() => position(page)).toBeGreaterThan(0.5);
    await expect(page.locator("#playing-track")).toBeHidden();
  }
});

test("a new connection replaces one that ended and skips the audio that is already there", async ({
  page,
}) => {
  await withoutOgg(page);
  const answers: Answer[] = [{ body: track }, { body: Buffer.concat([track, nextTrack]) }];
  const requests = await serve(page, (request) => answers[request - 1] ?? "wait");
  await page.goto("/");
  await play(page);
  await expect(state(page)).toContainText("Live");
  const received = () => audio(page).evaluate((el: HTMLAudioElement) => el.buffered.end(0));
  expect(await received()).toBeCloseTo(20);
  // Both tracks, and not the first one twice.
  await expect.poll(received, { timeout: 20_000 }).toBeGreaterThan(21);
  expect(await received()).toBeCloseTo(40);
  expect(requests).toHaveLength(2);
  await expect(state(page)).toContainText("Live");
});

test("a station that stays away can be resumed later", async ({ page }) => {
  await withoutOgg(page);
  await page.clock.install();
  let online = true;
  await serve(page, () => (online ? { body: track } : "refuse"));
  await page.goto("/");
  await play(page);
  await expect(state(page)).toContainText("Live");
  online = false;
  await faster(page);
  await expect.poll(() => position(page), { timeout: 20_000 }).toBeGreaterThan(19);
  // Firefox does not report the silence. At this speed the page needs two checks of 3 seconds to notice it.
  await expect(state(page)).toHaveText("Buffering…", { timeout: 15_000 });
  await page.clock.runFor(21_000);
  await expect(state(page)).toHaveText("The stream stopped.");
  online = true;
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(state(page)).toContainText("Live");
});

test("a lost connection is not replaced during a pause", async ({ page }) => {
  await withoutOgg(page);
  await page.clock.install();
  const requests = await serve(page, () => ({ body: track }));
  await page.goto("/");
  await play(page);
  await expect(state(page)).toContainText("Live");
  await audio(page).evaluate((el: HTMLAudioElement) => el.pause());
  await expect(state(page)).toHaveText("Paused");
  const before = requests.length;
  await page.clock.runFor(60_000);
  expect(requests).toHaveLength(before);
  await audio(page).evaluate((el: HTMLAudioElement) => el.play());
  await expect.poll(() => requests.length).toBeGreaterThan(before);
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
  const { depth, rate } = await page
    .locator("article:has(.listen)")
    .first()
    .evaluate((el) => ({ ...el.dataset }));
  await expect(state(page)).toHaveText(`Live · ${depth} / ${rate}`);
  // The page never sees the audio, so it has nothing to measure.
  await expect.poll(() => position(page)).toBeGreaterThan(1.5);
  await expect(page.locator("#playing-quality")).toBeEmpty();
  await expect(audio(page)).toHaveAttribute("src", /^https:/);
  expect(new Set(requests).size).toBe(1);
});
