import { defineConfig } from "astro/config";
export default defineConfig({
  site: "https://bitdial.nl",
  devToolbar: { enabled: false },
  build: { inlineStylesheets: "never" },
  // The Content Security Policy blocks inline scripts, so never inline small ones.
  vite: { build: { assetsInlineLimit: 0 } },
});
