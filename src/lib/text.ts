// Unicode normalization leaves these letters whole.
const latin = new Map(
  Object.entries({ ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i" }),
);

/** Lowercase text without accents. Letters from other scripts stay as they are. */
export const letters = (value: string) =>
  value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{M}\p{Lm}\p{Cf}]/gu, "")
    .replace(/\p{L}/gu, (letter) => latin.get(letter) ?? letter);

/** Text for searching and comparing, so that every apostrophe, hyphen and "&" matches how people type it. */
export const fold = (value: string) => letters(value).replaceAll("&", "and").replace(/\p{P}/gu, "");

/** Equal for two spellings of one tag, such as "hip hop" and "Hip-Hop". */
export const tagKey = (tag: string) => fold(tag).replace(/\s/g, "") || tag;
