import type { Station } from "./catalog.ts";

// Checked in order for each genre, so "Jazz Rock" counts as jazz and "Ambient Techno" as calm.
const symbols = [
  ["classical", /classical|opera|orchestr|symphon|baroque|choral|soundtrack/],
  ["jazz", /jazz|blues|swing|\bsoul\b|\bfunk\b|r&b|hip[ -]?hop|\brap\b/],
  ["calm", /ambient|chill|lounge|downtempo|new age|easy listening|adult contemporary|soundscape/],
  ["rock", /rock|metal|punk|grunge|indie|alternative|country|folk|americana/],
  [
    "electronic",
    /electr|dance\b|trance|techno|house\b|disco|eurobeat|drum & bass|darkwave|industrial|\b[ei][db]m\b/,
  ],
  ["world", /world|latin|reggae|salsa|afro|celtic/],
  ["pop", /pop\b|top 40|\bhits\b|ballad|oldies|retro|\d0s\b/],
  ["mixed", /eclectic|variety|mixed/],
] as const;
export type CoverSymbol = (typeof symbols)[number][0];
const colors = 10; // Matches the .cover[data-color] gradients in main.css.

/** The first recognized genre picks the symbol. Channels of one network share a color. */
export function cover({ name, network, genres }: Pick<Station, "name" | "network" | "genres">) {
  const match = (genre: string) => symbols.find(([, pattern]) => pattern.test(genre.toLowerCase()))?.[0];
  const symbol: CoverSymbol = genres.map(match).find(Boolean) ?? "mixed";
  const hash = Array.from(network ?? name).reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0);
  return { symbol, color: hash % colors };
}
