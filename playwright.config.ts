import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4546";
export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  // WebKit needs several times longer than Chromium, above all on a busy machine or with a larger catalog.
  timeout: 60_000,
  use: { baseURL, trace: "retain-on-failure" },
  // Let the refresh test resume on its own. The blocked case simulates the refusal.
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] },
      },
    },
    {
      name: "firefox",
      use: { browserName: "firefox", launchOptions: { firefoxUserPrefs: { "media.autoplay.default": 0 } } },
    },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  webServer: {
    command: "wrangler dev --local --ip 127.0.0.1 --port 4546 --show-interactive-dev-session=false",
    url: baseURL,
    env: { WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
  },
});
