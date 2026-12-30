import { expect, test } from "@playwright/test";

test("Workers serves the directory with restrictive browser policies", async ({ page, request }) => {
  const violations: string[] = [];
  page.on("console", (message) => {
    if (/content security policy|permissions policy/i.test(message.text())) violations.push(message.text());
  });
  const response = await page.goto("/");
  const headers = response?.headers() ?? {};
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["referrer-policy"]).toBe("no-referrer");
  expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
  const permissions = headers["permissions-policy"].split(/,\s*/);
  for (const feature of ["microphone", "camera", "geolocation", "clipboard-read"]) {
    expect(permissions).toContain(`${feature}=()`);
  }
  expect(permissions).toContain("clipboard-write=(self)");
  const policy = headers["content-security-policy"].split(/;\s*/);
  for (const directive of ["default-src", "frame-ancestors", "object-src", "base-uri", "form-action"]) {
    expect(policy).toContain(`${directive} 'none'`);
  }
  for (const directive of ["script-src", "style-src", "img-src", "font-src"]) {
    expect(policy).toContain(`${directive} 'self'`);
  }
  // The player reads streams itself and hands the audio to the browser as a blob.
  expect(policy).toContain("media-src https: blob:");
  expect(policy).toContain("connect-src 'self' https:");
  await expect(
    page.locator("style, [style], script:not([src]):not([type='application/ld+json'])"),
  ).toHaveCount(0);
  await expect(page.locator(".cover").first()).toHaveCSS("background-image", /linear-gradient/);
  const script = await page
    .locator("script[src]")
    .first()
    .evaluate((el) => (el as HTMLScriptElement).src);
  const asset = await request.get(script);
  expect(asset.headers()["cross-origin-resource-policy"]).toBe("same-origin");
  expect(asset.headers()["cache-control"]).toBe("public, max-age=600");
  expect(headers["cache-control"]).toMatch(/max-age=0, must-revalidate/);
  await page.locator("#help").click();
  await expect(page.getByRole("dialog", { name: "How to listen" })).toBeVisible();
  await page.locator("dialog button").click();
  await expect(page.locator("dialog")).toBeHidden();
  expect(violations).toEqual([]);
});
