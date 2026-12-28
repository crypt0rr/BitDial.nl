import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4546";
export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  use: {
    baseURL,
    trace: "retain-on-failure",
    // Let the refresh test resume on its own. The blocked case simulates the refusal.
    launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] },
  },
  webServer: {
    command: "wrangler dev --local --ip 127.0.0.1 --port 4546 --show-interactive-dev-session=false",
    url: baseURL,
    env: { WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
  },
});
