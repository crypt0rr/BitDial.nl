import assert from "node:assert/strict";
import test from "node:test";
import { hasSitemap, verifyAsset } from "../scripts/verify-deployment.ts";

test("retry the fetch and byte comparison when a successful response is stale", async () => {
  const expected = Buffer.from([0, 255, 1]);
  const waits: number[] = [];
  let calls = 0;
  await verifyAsset(
    "/",
    expected,
    async (url, init) => {
      assert.equal(String(url), "https://bitdial.nl/");
      assert(init?.signal);
      return new Response(++calls <= 4 ? Buffer.from([0, 254, 1]) : expected);
    },
    async (ms) => {
      waits.push(ms);
    },
  );
  assert.equal(calls, 5);
  assert.deepEqual(waits, [2000, 4000, 8000, 16000]);
});

test("accept additional managed robots directives only with the exact sitemap line", () => {
  assert(hasSitemap(Buffer.from("User-agent: *\r\nSitemap: https://bitdial.nl/sitemap.xml\r\n")));
  assert(!hasSitemap(Buffer.from("# Sitemap: https://bitdial.nl/sitemap.xml")));
  assert(!hasSitemap(Buffer.from("Sitemap: https://bitdial.nl/sitemap.xml.old")));
});

for (const mode of ["wrong bytes", "missing sitemap", "transfer error", "HTTP error"]) {
  test(`bounded deployment verification for ${mode}`, async () => {
    let attempts = 0;
    const waits: number[] = [];
    const robots = mode === "missing sitemap";
    await assert.rejects(
      verifyAsset(
        robots ? "/robots.txt" : "/sitemap.xml",
        robots ? hasSitemap : Buffer.from("expected"),
        async () => {
          attempts++;
          if (mode === "transfer error") throw new Error("network unavailable");
          return mode === "HTTP error"
            ? new Response("expected", { status: 503 })
            : new Response("unexpected");
        },
        async (ms) => {
          waits.push(ms);
        },
      ),
      /after 7 attempts/,
    );
    assert.equal(attempts, 7);
    assert.deepEqual(waits, [2000, 4000, 8000, 16000, 30000, 30000]);
  });
}

test("mismatch diagnostics identify the edge and byte offset without printing page contents", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  let calls = 0;
  await verifyAsset(
    "/",
    Buffer.from("abc"),
    async () =>
      new Response(++calls === 1 ? "abx" : "abc", {
        headers: { "cf-ray": "test-AMS", "cf-cache-status": "HIT", etag: "test-tag" },
      }),
    async () => {},
  );
  const message = String(warn.mock.calls[0].arguments[0]);
  assert.match(message, /attempt 1.*byte 3.*test-AMS.*HIT.*test-tag/);
  assert.doesNotMatch(message, /abx/);
});

test("only one exact Search for Agents block in the head of the homepage is optional", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "log", () => {});
  const head = "<html><head><title>Hi–Res</title>";
  const tail = '<link rel="canonical" href="https://bitdial.nl/"></head><body>69 stations</body></html>';
  const tags = [
    '<meta name="agent:instructions" content="Use this search API to find relevant content across this site with keywords or natural-language queries, instead of crawling individual pages. Results are returned in Markdown.">',
    '<meta name="agent:endpoint" content="https://bitdial.nl/.well-known/search?q={query}">',
    '<meta name="agent:method" content="GET">',
    '<meta name="agent:documentation" content="https://developers.cloudflare.com/ai-search/how-to/search-for-agents/">',
  ].join("");
  const original = head + tail;
  const injected = head + tags + tail;
  const check = (html: string, path = "/") =>
    verifyAsset(
      path,
      Buffer.from(original),
      async () => new Response(html),
      async () => {},
    );
  await check(original);
  await check(injected);
  // Cloudflare picks the place. It moved when the head got a script.
  await check(original.replace("<title>", `${tags}<title>`));
  for (const changed of [
    injected.replace("GET", "POST"),
    injected.replace("bitdial.nl/.well-known", "example.org/.well-known"),
    injected.replace(/<meta name="agent:method"[^>]+>/, ""),
    head + tags + tags + tail,
    original + tags,
    original.replace("<body>", `<body>${tags}`),
    injected.replace("<title>", `${tags}<title>`),
    injected.replace("69 stations", "47 stations"),
    injected.replace("Hi–Res", "Changed"),
    `${head}<meta name="agent:other" content="extra">${tags}${tail}`,
  ])
    await assert.rejects(check(changed), /Could not verify/);
  for (const path of ["/sitemap.xml", "/playlists/Lossless-Radio.m3u"])
    await assert.rejects(check(injected, path), /Could not verify/);
});
