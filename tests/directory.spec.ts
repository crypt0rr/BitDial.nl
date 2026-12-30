import { expect, type Page, test } from "@playwright/test";
import { readCatalog } from "../scripts/catalog.ts";
import { otherName, playlistTitle, presets } from "../src/lib/catalog.ts";
import { cover } from "../src/lib/cover.ts";
import { fold } from "../src/lib/text.ts";

const entries = readCatalog();
// Mirror the search box, which covers more than the station name.
const found = (word: string) =>
  entries.filter(({ station: s, stream }) =>
    fold([s.name, s.network, otherName(stream.note), ...s.genres].join(" ")).includes(word),
  );
test("each published row and every downloadable M3U agree with Git", async ({ page, request }) => {
  await page.goto("/");
  expect(await page.locator("article code").allTextContents()).toEqual(entries.map((e) => e.stream.url));
  const covers = page.locator("article .cover");
  expect(await covers.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.color))).toEqual(
    entries.map((e) => String(cover(e.station).color)),
  );
  await expect(covers.locator("svg.lucide")).toHaveCount(entries.length);
  const files = new Map(presets.map((p) => [p.file, entries.filter((e) => p.matches(e.stream))]));
  for (const e of entries) files.set(e.stream.id, [e]);
  const links = await page
    .locator("a[download]")
    .evaluateAll((els) => els.map((e) => e.getAttribute("href")));
  expect(links.sort()).toEqual([...files.keys()].map((file) => `/playlists/${file}.m3u`).sort());
  for (const [name, items] of files) {
    const response = await request.get(`/playlists/${name}.m3u`);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(/^audio\/x-mpegurl/i);
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");
    expect(response.headers()["content-disposition"]).toBe("attachment");
    expect(response.headers()["x-robots-tag"]).toBe("noindex");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await response.body());
    const lines = text.trimEnd().split(/\r?\n/);
    expect(lines.shift()).toBe("#EXTM3U");
    expect(lines.length).toBe(items.length * 2);
    for (const entry of items) {
      expect(lines.shift()).toBe(`#EXTINF:-1,${playlistTitle(entry)}`);
      expect(lines.shift()).toBe(entry.stream.url);
    }
  }
});

test("format evidence, verification dates and HTTP redirects match the catalog", async ({ page }) => {
  await page.goto("/");
  const rendered = await page.locator("#rows article").evaluateAll((articles) =>
    articles.map((article) => ({
      id: article.getAttribute("data-id"),
      details: article.querySelector(".details")?.textContent ?? "",
      redirectsToHttp: Array.from(article.querySelectorAll(".warnings span")).some((warning) =>
        warning.textContent?.startsWith("Redirects to HTTP"),
      ),
    })),
  );
  expect(rendered.map(({ id }) => id)).toEqual(entries.map(({ stream }) => stream.id));

  for (const [index, { stream }] of entries.entries()) {
    const row = rendered[index];
    if (!row) throw new Error(`Missing rendered row for ${stream.id}`);
    expect(row.details).toContain(stream.source.verified ?? "Unverified");
    expect(row.details).toContain(stream.source.reference);
    if (stream.container) expect(row.details).toContain(stream.container);
    expect(row.redirectsToHttp).toBe(Boolean(stream.redirectsToHttp));
  }
});

for (const width of [390, 1280]) {
  test(`directory at ${width}px works offline from broadcasters`, async ({
    page,
    context,
    baseURL,
    browserName,
  }) => {
    const external: string[] = [];
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (new URL(url).origin === baseURL) return route.continue();
      external.push(url);
      return route.abort();
    });
    await page.setViewportSize({ width, height: 850 });
    // Firefox and WebKit allow the write after a click and reject this permission name.
    if (browserName === "chromium") await context.grantPermissions(["clipboard-write"]);
    await page.goto("/");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(page.locator("audio,video")).toHaveCount(0);
    const search = page.getByRole("searchbox");
    await page.keyboard.press("/");
    await expect(search).toBeFocused();
    await search.fill("frequence");
    await expect(page.locator("article:visible")).toHaveCount(found("frequence").length);
    await search.fill("");
    await page.locator('[data-preset="hi"]').click();
    await expect(page.locator("article:visible")).toHaveCount(
      entries.filter((e) => presets[2].matches(e.stream)).length,
    );
    await search.fill("Retro");
    await page.reload();
    await expect(search).toHaveValue("Retro");
    await expect(page.locator("article:visible")).toHaveCount(
      found("retro").filter((e) => presets[2].matches(e.stream)).length,
    );
    await search.fill("no-results-here");
    await page.locator("#empty button").click();
    await expect(page.locator("#options")).toBeHidden();
    await page.locator("#filters").click();
    await expect(page.locator("#options")).toBeVisible();
    const genre = entries.flatMap((e) => e.station.genres)[0];
    const option = (group: string, name: string) =>
      page.getByRole("group", { name: group }).getByRole("checkbox", { name, exact: true });
    const box = option("Genre", genre);
    await box.check();
    await option("Bit depth", "24-bit").check();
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
    // Verify a user-initiated paste without giving the site clipboard read access.
    await search.press("ControlOrMeta+v");
    await expect(search).toHaveValue(entries.at(-1)?.stream.url ?? "");
    await search.fill("");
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
test("search finds everyday country names and the other names of a station", async ({ page }) => {
  await page.goto("/");
  const search = page.getByRole("searchbox");
  const visible = () =>
    page.locator("article:visible").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.id));
  for (const [country, typed] of [
    ["CZ", "Czech Republic"],
    ["GB", "UK"],
    ["NL", "Holland"],
    ["TR", "Turkey"],
    ["US", "USA"],
  ]) {
    await search.fill(typed);
    expect(await visible(), typed).toEqual(
      expect.arrayContaining(entries.filter((e) => e.station.country === country).map((e) => e.stream.id)),
    );
  }
  for (const { stream } of entries.filter((e) => otherName(e.stream.note))) {
    await search.fill(otherName(stream.note));
    expect(await visible(), stream.note).toContain(stream.id);
  }
});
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
  await expect(page.locator(".listen:visible")).toHaveCount(0);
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
    expect(destination.searchParams.get("title")).toContain(entries[i].station.name);
    expect(destination.searchParams.get("station")).toBe(entries[i].station.name);
    expect(destination.searchParams.get("replaces")).toBe(entries[i].stream.id);
    expect(destination.searchParams.has("stream")).toBe(false);
  }
});

test("live player switches streams, survives filtering and disconnects on stop", async ({
  page,
  baseURL,
}) => {
  // Exercise the real browser decoder with 20 seconds of locally generated FLAC silence.
  const requests: string[] = [];
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (new URL(url).origin === baseURL) return route.continue();
    requests.push(url);
    return url === requests[0]
      ? route.fulfill({ path: "tests/fixtures/silence.ogg", contentType: "audio/ogg" })
      : route.fulfill({ path: "tests/fixtures/silence.flac", contentType: "audio/flac" });
  });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/");
  const playable = entries.filter(({ stream }) => stream.url.startsWith("https:") && !stream.redirectsToHttp);
  // The browser drops a default port and lowercases the host.
  const requested = playable.map(({ stream }) => new URL(stream.url).href);
  const buttons = page.locator(".listen");
  expect(await page.locator("article:has(.listen) code").allTextContents()).toEqual(
    playable.map(({ stream }) => stream.url),
  );
  expect(requests).toEqual([]);
  const audio = page.locator("#player audio");
  await buttons.first().press("Enter");
  await expect(page.locator("#playing-state")).toContainText("Live");
  expect(requests[0]).toBe(requested[0]);
  await page.locator("#mute").click();
  await expect(audio).toHaveJSProperty("muted", true);
  await page.locator("#volume").press("ArrowLeft");
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.volume)).toBeCloseTo(0.99);
  await expect(audio).toHaveJSProperty("muted", false);
  const first = await audio.elementHandle();
  await buttons.nth(1).click();
  await expect(page.locator("#playing-name")).toHaveText(playable[1].station.name);
  expect(await page.evaluate(() => navigator.mediaSession.metadata?.title)).toBe(playable[1].station.name);
  await expect(page.locator("#playing-state")).toContainText("Live");
  await expect(audio).toHaveCount(1);
  expect(await first?.getAttribute("src")).toBeNull();
  expect(requests).toContain(requested[1]);
  await page.getByRole("searchbox").fill("no station matches this");
  await expect(page.locator("#player")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.locator("#stop").click();
  await expect(audio).toHaveCount(0);
  await expect(page.locator("#player")).toBeHidden();
});

async function serveAudio(page: Page) {
  const requests: string[] = [];
  await page.route(/^https:/, (route) => {
    requests.push(route.request().url());
    return route.fulfill({ path: "tests/fixtures/silence.flac", contentType: "audio/flac" });
  });
  return requests;
}

test("a refresh resumes the station, volume and mute until playback is stopped", async ({
  page,
  browserName,
}) => {
  test.skip(browserName === "webkit", "WebKit has no setting to allow sound after a refresh.");
  const requests = await serveAudio(page);
  await page.goto("/");
  const row = page.locator("article:has(.listen)").nth(1);
  // Requests use the normalized address, without a default port or capitals in the host.
  const url = new URL((await row.locator("code").textContent()) ?? "").href;
  const audio = page.locator("#player audio");
  const state = page.locator("#playing-state");
  await row.locator(".listen").click();
  await page.locator("#volume").press("ArrowLeft");
  await expect(state).toContainText("Live");
  await page.reload();
  await expect(state).toContainText("Live");
  await expect(page.locator("#playing-name")).toHaveText((await row.getAttribute("data-name")) ?? "");
  await expect(row.locator(".listen")).toHaveAccessibleName(/^Stop /);
  await expect(audio).toHaveJSProperty("volume", 0.99);
  await expect(audio).toHaveJSProperty("muted", false);
  await page.locator("#mute").click();
  await page.reload();
  await expect(state).toContainText("Live");
  await expect(audio).toHaveJSProperty("muted", true);

  // Firefox aborts the stream and reports an error before it unloads the page.
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(0);
  await audio.dispatchEvent("error");
  await expect(state).toHaveText("The stream stopped.");
  await page.reload();
  await expect(state).toContainText("Live");
  expect(new Set(requests)).toEqual(new Set([url]));

  // Opening another page ends playback, and a later refresh there must not bring it back.
  await row.locator(".station-link").click();
  await expect(page.locator(".station-page")).toBeVisible();
  await expect(page.locator("#player")).toBeHidden();
  // The page forgets the station when its script runs, so let that happen before the refresh.
  await expect(page.locator(".listen").first()).toBeEnabled();
  await page.reload();
  await expect(page.locator(".listen").first()).toBeEnabled();
  await expect(page.locator("#player")).toBeHidden();

  await page.locator(".listen").first().click();
  await expect(state).toContainText("Live");
  await page.locator("#stop").click();
  const count = requests.length;
  await page.reload();
  await expect(page.locator(".listen").first()).toBeEnabled();
  await expect(page.locator("#player")).toBeHidden();
  expect(requests).toHaveLength(count);
});

test("a refresh offers Resume when the browser blocks autoplay", async ({ page }) => {
  await serveAudio(page);
  // Browsers can refuse sound until the listener interacts with the refreshed page.
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      return navigator.userActivation.isActive
        ? play.call(this)
        : Promise.reject(new DOMException("Blocked", "NotAllowedError"));
    };
  });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/");
  const resume = page.getByRole("button", { name: "Resume" });
  const state = page.locator("#playing-state");
  await page.locator(".listen").first().click();
  await expect(state).toContainText("Live");
  await expect(resume).toBeHidden();
  for (let refresh = 0; refresh < 2; refresh++) {
    await page.reload();
    await expect(resume).toBeVisible();
    await expect(page.locator("audio")).toHaveCount(0);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await resume.press("Enter");
  await expect(state).toContainText("Live");
  await expect(resume).toBeHidden();
  await expect(page.locator("#stop")).toBeFocused();
  await page.reload();
  await page.locator("#dismiss").click();
  await expect(page.locator("#player")).toBeHidden();
  await page.reload();
  await expect(page.locator(".listen").first()).toBeEnabled();
  await expect(page.locator("#player")).toBeHidden();
});

test("playback errors leave copy and download available", async ({ page, baseURL }) => {
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
  );
  await page.goto("/");
  const row = page.locator("article:has(.listen)").first();
  await row.locator(".listen").click();
  await expect(page.locator("#playing-state")).toContainText("Copy URL");
  await expect(row.locator(".listen")).toHaveAccessibleName(/^Play /);
  await expect(page.locator("audio")).toHaveCount(0);
  await page.locator("#dismiss").click();
  await expect(row.locator(".copy")).toBeVisible();
  await row.locator(".expand").click();
  await expect(row.locator("a[download]")).toBeVisible();
});

test("a slow start keeps connecting before the player gives up", async ({ page, baseURL }) => {
  await page.clock.install();
  // Leave the stream request unanswered, like a browser that is still buffering.
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === baseURL) return route.continue();
  });
  await page.goto("/");
  await page.locator(".listen").first().click();
  const state = page.locator("#playing-state");
  await expect(state).toHaveText("Connecting…");
  await page.clock.runFor(75_000);
  await expect(state).toContainText("Still connecting");
  await expect(page.locator("audio")).toHaveCount(1);
  await page.clock.runFor(20_000);
  await expect(state).toContainText("Copy URL");
  await expect(page.locator("audio")).toHaveCount(0);
});

test("the player notices a silent stream and a pause from outside the page", async ({ page, baseURL }) => {
  let answer = true;
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === baseURL) return route.continue();
    if (answer) return route.fulfill({ path: "tests/fixtures/silence.flac", contentType: "audio/flac" });
  });
  await page.goto("/");
  await page.locator(".listen").first().click();
  const state = page.locator("#playing-state");
  const audio = page.locator("#player audio");
  await expect(state).toContainText("Live");
  // The first sound can follow a moment later. Until then the player rightly says "Connecting…".
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(0);
  // Firefox leaves a silent stream "playing" and sends no waiting event. A zero rate behaves the same way here.
  await audio.evaluate((el: HTMLAudioElement) => {
    el.playbackRate = 0;
  });
  await expect(state).toHaveText("Buffering…");
  await audio.evaluate((el: HTMLAudioElement) => {
    el.playbackRate = 1;
  });
  await expect(state).toContainText("Live");
  // Media keys and lock screens pause the element directly.
  await audio.evaluate((el: HTMLAudioElement) => el.pause());
  await expect(state).toHaveText("Paused");
  await audio.evaluate((el: HTMLAudioElement) => el.play());
  await expect(state).toContainText("Live");
  // The pause can also arrive while the next stream still connects.
  answer = false;
  await page.locator(".listen").nth(1).click();
  await expect(state).toHaveText("Connecting…");
  // Until then the first station plays on.
  await audio.last().evaluate((el: HTMLAudioElement) => el.pause());
  await expect(state).toHaveText("Paused");
  await page.waitForTimeout(300);
  await expect(state).toHaveText("Paused");
});

test("search and sort wait for the URL state and handlers before accepting input", async ({ page }) => {
  const gate = Promise.withResolvers<void>();
  await page.route("**/_astro/*_script_*.js", async (route) => {
    await gate.promise;
    await route.continue();
  });
  const search = page.getByRole("searchbox");
  const sort = page.getByRole("combobox", { name: "Sort streams" });
  try {
    await page.goto("/?q=Jazz&sort=quality", { waitUntil: "commit" });
    await expect(search).toBeDisabled();
    await expect(sort).toBeDisabled();
  } finally {
    gate.resolve();
  }
  await expect(search).toBeEnabled();
  await expect(sort).toBeEnabled();
  await expect(search).toHaveValue("Jazz");
  await expect(sort).toHaveValue("quality");
  await search.fill("Retro");
  await sort.selectOption("za");
  await page.goBack();
  await expect(sort).toHaveValue("quality");
  await expect(search).toHaveValue("Retro");
  await page.goForward();
  await expect(sort).toHaveValue("za");
  await expect(search).toHaveValue("Retro");
});

test("a stream that drops connects again and can be resumed when that fails", async ({ page, baseURL }) => {
  let online = true;
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === baseURL) return route.continue();
    return online
      ? route.fulfill({ path: "tests/fixtures/silence.flac", contentType: "audio/flac" })
      : route.abort();
  });
  await page.goto("/");
  const listen = page.locator(".listen").first();
  await listen.click();
  const state = page.locator("#playing-state");
  await expect(state).toContainText("Live");
  // Run through the 20-second fixture until the response ends. A new connection plays at the normal speed.
  const audio = page.locator("#player audio");
  const finish = () =>
    audio.evaluate((el: HTMLAudioElement) => {
      el.playbackRate = 16;
    });
  await finish();
  await expect(audio).toHaveJSProperty("playbackRate", 1, { timeout: 20_000 });
  await expect(state).toContainText("Live");
  online = false;
  await finish();
  await expect(state).toHaveText("The stream stopped.", { timeout: 20_000 });
  online = true;
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(state).toContainText("Live");
  await expect(listen).toHaveAccessibleName(/^Stop /);
});

test("closing the player keeps keyboard focus in the directory", async ({ page, baseURL }) => {
  let online = true;
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === baseURL) return route.continue();
    return online
      ? route.fulfill({ path: "tests/fixtures/silence.flac", contentType: "audio/flac" })
      : route.abort();
  });
  await page.goto("/");
  const listen = page.locator(".listen").first();
  const state = page.locator("#playing-state");
  const dismiss = page.locator("#dismiss");
  await listen.press("Enter");
  await expect(state).toContainText("Live");
  // The stream ends for good while a player control has the focus.
  online = false;
  await page.locator("#mute").focus();
  await page.locator("#player audio").evaluate((el: HTMLAudioElement) => {
    el.playbackRate = 16;
  });
  // A busy machine cannot keep up with this speed.
  await expect(page.getByRole("button", { name: "Resume" })).toBeFocused({ timeout: 15_000 });
  online = true;
  await dismiss.press("Enter");
  await expect(listen).toBeFocused();
  // The row of the playing station is filtered out before Stop.
  await listen.press("Enter");
  await expect(state).toContainText("Live");
  await page.getByRole("searchbox").fill("no station matches this");
  await page.locator("#stop").press("Enter");
  await expect(page.locator("#player")).toBeHidden();
  await expect(page.locator("#filters")).toBeFocused();
  // Leaving the page keeps the focus on the link, for when Back restores the page.
  await page.getByRole("searchbox").fill("");
  await listen.press("Enter");
  await expect(state).toContainText("Live");
  const link = page.locator(".station-link").first();
  await link.focus();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  await expect(page.locator("#player")).toBeHidden();
  await expect(link).toBeFocused();
  // The stream never starts.
  online = false;
  await listen.press("Enter");
  await expect(state).toContainText("Copy URL");
  await dismiss.press("Enter");
  await expect(listen).toBeFocused();
});

test("Unmute returns to the last audible volume, also on the next page", async ({ page, baseURL }) => {
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === baseURL
      ? route.continue()
      : route.fulfill({ path: "tests/fixtures/silence.ogg", contentType: "audio/ogg" }),
  );
  const { station } = entries.filter(({ stream: s }) => s.url.startsWith("https:") && !s.redirectsToHttp)[0];
  const play = page.getByRole("button", { name: `Play ${station.name}`, exact: true }).first();
  const audio = page.locator("audio");
  const level = () => audio.evaluate((el: HTMLAudioElement) => el.volume);
  await page.goto("/");
  await play.click();
  await expect(page.locator("#playing-state")).toContainText("Live");
  await page.locator("#volume").fill("0.3");
  await expect.poll(level).toBeCloseTo(0.3);
  await page.locator("#volume").fill("0");
  await expect(audio).toHaveJSProperty("muted", true);
  await page.locator("#mute").click();
  await expect(audio).toHaveJSProperty("muted", false);
  await expect.poll(level).toBeCloseTo(0.3);
  await page.locator("#volume").fill("0");
  await page.getByRole("link", { name: station.name, exact: true }).first().click();
  await expect(page).toHaveURL(/\/stations\//);
  await play.click();
  await expect(audio).toHaveJSProperty("muted", true);
  await page.locator("#mute").click();
  await expect.poll(level).toBeCloseTo(0.3);
});

test("a page restored by Back follows the theme and volume chosen on the next page", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem("theme", "dark");
    sessionStorage.setItem("player", JSON.stringify({ volume: "0.3", muted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator("#theme")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#volume")).toHaveValue("0.3");
  await expect(page.locator("#mute")).toHaveAttribute("aria-pressed", "true");
});

test("the Playlists button stays readable while hovered", async ({ page }) => {
  await page.goto("/");
  const button = page.locator(".download summary");
  await button.hover();
  await expect(button).toHaveCSS("background-color", "rgb(51, 65, 221)");
  await expect(button).toHaveCSS("color", "rgb(255, 255, 255)");
});

test("element IDs stay unique and each country shares one flag file", async ({ page, request }) => {
  await page.goto("/");
  const ids = await page.locator("[id]").evaluateAll((els) => els.map((el) => el.id));
  expect(ids).toEqual([...new Set(ids)]);
  const flags = await page.locator("img.flag").evaluateAll((els) => els.map((el) => el.getAttribute("src")));
  const listed = entries.flatMap(({ station: { country: c } }) => (c ? `/flags/${c.toLowerCase()}.svg` : []));
  expect(flags).toEqual(listed);
  for (const path of new Set(listed))
    expect((await request.get(path)).headers()["content-type"], path).toContain("image/svg+xml");
});

test("the first paint has the saved theme and closed rows", async ({ page }) => {
  await page.goto("/");
  await page.locator("#theme").click();
  const gate = Promise.withResolvers<void>();
  await page.route("**/_astro/*_script_*.js", async (route) => {
    await gate.promise;
    await route.continue();
  });
  try {
    await page.goto("/", { waitUntil: "commit" });
    await expect(page.locator("footer")).toBeVisible();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.locator(".details:visible")).toHaveCount(0);
  } finally {
    gate.resolve();
  }
  // The script enables the search box in the same task that makes the rows open.
  await expect(page.getByRole("searchbox")).toBeEnabled();
  await page.locator(".expand").first().click();
  await expect(page.locator(".details").first()).toBeVisible();
});

test("a first visit follows the system theme until the listener picks one", async ({ browser, baseURL }) => {
  const page = await browser.newPage({ colorScheme: "dark", baseURL });
  const html = page.locator("html");
  await page.goto("/");
  await expect(html).toHaveClass(/dark/);
  await expect(page.locator("#theme")).toHaveAttribute("aria-pressed", "true");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(html).not.toHaveClass(/dark/);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html).toHaveClass(/dark/);
  await page.locator("#theme").click();
  await page.reload();
  await expect(page.locator("#theme")).toHaveAttribute("aria-pressed", "false");
  await expect(html).not.toHaveClass(/dark/);
  await page.close();
});
