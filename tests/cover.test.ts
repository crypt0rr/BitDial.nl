import assert from "node:assert/strict";
import test from "node:test";
import { cover } from "../src/lib/cover.ts";

const symbol = (...genres: string[]) => cover({ name: "Example", genres }).symbol;

test("genres pick a fitting symbol", () => {
  for (const [expected, genres] of Object.entries({
    classical: ["Classical", "Neoclassical", "Opera"],
    jazz: ["Smooth Jazz", "Jazz Rock", "Acid Jazz", "Blues Rock", "Funk", "R&B", "Hip-Hop"],
    calm: ["Ambient", "Chill", "Easy Listening", "Ambient Techno"],
    rock: ["Rock", "Classic Rock", "METAL", "Alternative", "Country", "Pop Rock"],
    electronic: ["Electronic", "Dance", "Uplifting Trance", "Eurobeat", "Italo Disco", "EDM", "Funky House"],
    world: ["World", "Latin Pop"],
    pop: ["Pop", "Synthpop", "Top 40", "Oldies", "80s", "00s"],
    mixed: ["Eclectic", "Something new"],
  })) {
    for (const genre of genres) assert.equal(symbol(genre), expected, genre);
  }
});

test("the first recognized genre wins and unknown genres stay neutral", () => {
  assert.equal(symbol("Eclectic", "Rock", "Pop"), "mixed");
  assert.equal(symbol("Something new", "Jazz", "Rock"), "jazz");
  assert.equal(symbol(), "mixed");
});

test("channels of one network share a color", () => {
  const color = (name: string, network?: string) => cover({ name, network, genres: [] }).color;
  assert.equal(color("Example Jazz", "Example"), color("Example Rock", "Example"));
  assert.notEqual(color("Example A"), color("Example B"));
});
