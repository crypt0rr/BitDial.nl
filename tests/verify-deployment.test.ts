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
