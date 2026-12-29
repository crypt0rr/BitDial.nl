import type { APIRoute } from "astro";
import { directory } from "../../lib/directory.ts";
import { countryFlag } from "../../lib/flag.ts";
// One file per listed country. Some flags exceed 80 KB, too much to repeat inside every row.
export async function getStaticPaths() {
  const countries = new Set((await directory()).map(({ station }) => station.country));
  return Array.from(countries).flatMap((country) => {
    const svg = countryFlag(country);
    return country && svg ? [{ params: { code: country.toLowerCase() }, props: { svg } }] : [];
  });
}
export const GET: APIRoute<{ svg: string }> = ({ props }) =>
  new Response(props.svg, { headers: { "Content-Type": "image/svg+xml" } });
