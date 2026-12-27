import type { APIRoute } from "astro";
import { type Entry, playlist, presets } from "../../lib/catalog.ts";
import { directory } from "../../lib/directory.ts";
export async function getStaticPaths() {
  const entries = await directory();
  return [
    ...presets.map((p) => ({
      params: { name: p.file },
      props: { entries: entries.filter((e) => p.matches(e.stream)) },
    })),
    ...entries.map((entry) => ({ params: { name: entry.stream.id }, props: { entries: [entry] } })),
  ];
}
export const GET: APIRoute<{ entries: Entry[] }> = ({ props }) =>
  new Response(playlist(props.entries), {
    headers: { "Content-Type": "audio/x-mpegurl; charset=utf-8", "Content-Disposition": "attachment" },
  });
