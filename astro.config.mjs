import { defineConfig } from "astro/config";
export default defineConfig({
  site: "https://bitdial.nl",
  devToolbar: { enabled: false },
  build: { inlineStylesheets: "never" },
});
