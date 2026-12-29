/** The text of an M3U file. Browsers load this too, so keep the catalog schema out of here. */
export function playlistText(items: { title: string; url: string }[]) {
  const lines = ["#EXTM3U"];
  for (const { title, url } of items) lines.push(`#EXTINF:-1,${title}`, url);
  return `${lines.join("\r\n")}\r\n`;
}
