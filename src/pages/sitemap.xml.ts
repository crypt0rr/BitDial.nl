import type { APIRoute } from "astro";
import { stationPages } from "../lib/directory.ts";

export const GET: APIRoute = async ({ site }) => {
  const paths = ["/", ...(await stationPages()).map((page) => page.path)];
  const urls = paths.map((path) => `<url><loc>${new URL(path, site).href}</loc></url>`).join("\n");
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>`,
    { headers: { "Content-Type": "application/xml; charset=utf-8" } },
  );
};
