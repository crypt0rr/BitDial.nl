import { fold } from "./text.ts";

// The list stays in memory while a station page is open.
const main = document.querySelector("main") as HTMLElement;
// Importing this from page.ts would create a shared chunk and an extra round trip before search works.
function get<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = main): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
}

const query = get<HTMLInputElement>("#query");
const sort = get<HTMLSelectElement>("#sort");
const options = get("#options");
const filters = get("#filters");
const apply = get("#apply");
const boxes = Array.from(options.querySelectorAll("input"));
const presets = Array.from(main.querySelectorAll<HTMLButtonElement>("[data-preset]"));
const list = get("#rows");
const rows = Array.from(list.querySelectorAll("article"), (el) => {
  const {
    name,
    genre = "",
    country = "",
    network = "",
    also = "",
    depth = "",
    rate = "",
    presets = "",
  } = el.dataset;
  return {
    el,
    id: el.dataset.id ?? "",
    country,
    depth: parseInt(depth, 10),
    rate: parseFloat(rate),
    presets: presets.split(" "),
    search: fold([name, genre, country, network, also].join(" ")),
  };
});
const known = new Set(rows.map((row) => row.id));
const mine = get("[data-preset=mine]");
const sharedList = get("[data-preset=shared]");
// saved.ts sends the saved stations once it has loaded. A link can hold the stations of someone else.
let loaded = false;
let saved: string[] = [];
let shared: string[] = [];
let preset = "all";
let previousSort = "az";
function update(historyMode: "push" | "replace" | "none" = "push") {
  const params = new URLSearchParams();
  if (query.value) params.set("q", query.value);
  if (preset === "shared") params.set("stations", shared.join("."));
  else if (preset !== "all") params.set("preset", preset);
  if (sort.value !== "az") params.set("sort", sort.value);
  const chips = get("#chips");
  chips.replaceChildren();
  const selected = new Map<string, string[]>();
  for (const box of boxes.filter((b) => b.checked)) {
    params.append(box.name, box.value);
    selected.set(box.name, [...(selected.get(box.name) ?? []), box.value]);
    const chip = document.createElement("button");
    chip.textContent = `${box.value} ×`;
    chip.setAttribute("aria-label", `Remove ${box.value}`);
    chip.onclick = () => {
      box.checked = false;
      update();
      (chips.querySelector("button") ?? filters).focus();
    };
    chips.append(chip);
  }
  const badge = get("#badge");
  badge.hidden = !chips.childElementCount;
  badge.textContent = String(chips.childElementCount);
  if (chips.childElementCount) {
    const reset = document.createElement("button");
    reset.textContent = "Clear all";
    reset.className = "clear";
    reset.onclick = clear;
    chips.append(reset);
  }
  const words = fold(query.value.trim()).split(/\s+/);
  const picked = preset === "mine" ? saved : preset === "shared" ? shared : undefined;
  let count = 0;
  for (const row of rows) {
    row.el.hidden =
      !(picked ? picked.includes(row.id) : row.presets.includes(preset)) ||
      !words.every((w) => row.search.includes(w)) ||
      [...selected].some(([key, values]) => !values.some((v) => row.el.dataset[key]?.split("|").includes(v)));
    if (!row.el.hidden) count++;
  }
  if (previousSort !== sort.value) {
    const sorted = [...rows];
    if (sort.value === "country") sorted.sort((a, b) => a.country.localeCompare(b.country));
    if (sort.value === "quality") sorted.sort((a, b) => b.depth - a.depth || b.rate - a.rate);
    if (sort.value === "za") sorted.reverse();
    list.append(...sorted.map((row) => row.el));
    previousSort = sort.value;
  }
  for (const button of presets) button.setAttribute("aria-pressed", String(button.dataset.preset === preset));
  get("#empty").hidden = count > 0 || (preset === "mine" && !loaded);
  const starting = preset === "mine" && !saved.length;
  get("#empty h2").textContent = starting ? "No saved stations yet" : "No streams found";
  get("#empty p").textContent = starting
    ? "Choose the star next to a station to keep it here."
    : "Try a different search or remove a filter.";
  const countText = count + (count === 1 ? " stream" : " streams");
  // Screen readers announce every change here, also to the same text.
  if (get("#count").textContent !== countText) get("#count").textContent = countText;
  showSelection(count, picked);
  apply.textContent = count ? `Show ${countText}` : "Close filters";
  // Last, because Safari throws after 100 address changes in 10 seconds.
  if (historyMode !== "none") {
    // The address is that of the next page while that page loads.
    const url = `/${params.size ? `?${params}` : ""}`;
    if (url !== location.pathname + location.search)
      history[historyMode === "replace" ? "replaceState" : "pushState"](null, "", url);
  }
}
function showSelection(count: number, picked: string[] = []) {
  const listed = (ids: string[]) => ids.filter((id) => known.has(id));
  get("span", mine).textContent = String(listed(saved).length);
  get("span", sharedList).textContent = String(listed(shared).length);
  const gone = picked.length - listed(picked).length;
  get("#selection").hidden = !gone && (!count || (count === rows.length && preset === "all"));
  get("#download-shown").hidden = get("#copy-link").hidden = !count;
  get("#save-shown").hidden =
    preset !== "shared" || !rows.some((row) => !row.el.hidden && !saved.includes(row.id));
  get("#forget").hidden = preset !== "mine" || !gone;
  const notes = [];
  if (preset === "mine") notes.push("Saved in this browser.");
  if (preset === "shared") notes.push("Shared with you.");
  if (gone) notes.push(`${gone} ${gone === 1 ? "station is" : "stations are"} no longer listed.`);
  get("#selection span").textContent = notes.join(" ");
}
function readURL() {
  const params = new URLSearchParams(location.search);
  query.value = params.get("q") ?? "";
  const ids = new Set(params.get("stations")?.split(".").filter(Boolean));
  if (ids.size) shared = [...ids];
  sharedList.hidden = !shared.length;
  preset = ids.size
    ? "shared"
    : (presets.find((b) => !b.hidden && b.dataset.preset === params.get("preset"))?.dataset.preset ?? "all");
  sort.value = params.get("sort") ?? "az";
  if (!sort.value) sort.value = "az";
  for (const box of boxes) box.checked = params.getAll(box.name).includes(box.value);
  update("none");
}
function clear(event: Event) {
  for (const box of boxes) box.checked = false;
  query.value = "";
  preset = "all";
  update();
  // The button inside the panel stays in place. Focusing the search box would open a phone's keyboard.
  if (!options.contains(event.currentTarget as Node)) filters.focus();
}
for (const button of main.querySelectorAll(".clear")) button.addEventListener("click", clear);
for (const button of presets)
  button.onclick = () => {
    preset = button.dataset.preset ?? "all";
    update();
  };
filters.onclick = () => {
  options.hidden = !options.hidden;
  filters.setAttribute("aria-expanded", String(!options.hidden));
  apply.hidden = options.hidden;
};
apply.onclick = () => {
  filters.click();
  filters.focus();
  get("#directory").scrollIntoView();
};
query.oninput = () => update("replace");
sort.onchange = options.onchange = () => update();
window.onpopstate = () => {
  if (location.pathname === "/") readURL();
};
document.addEventListener("saved", (event) => {
  saved = (event as CustomEvent<string[]>).detail;
  loaded = true;
  update("none");
});
readURL();
document.dispatchEvent(new Event("directory"));
query.disabled = false;
sort.disabled = false;

const dialog = get<HTMLDialogElement>("dialog", document);

const download = get<HTMLDetailsElement>(".download");
document.addEventListener("click", (event) => {
  if (event.target instanceof Element && (!download.contains(event.target) || event.target.closest("a")))
    download.open = false;
});
document.addEventListener("keydown", (event) => {
  if (dialog.open || !main.isConnected) return;
  if (event.key === "/" && event.target !== query && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    query.focus();
  }
  if (event.key === "Escape" && download.open) {
    download.open = false;
    get("summary").focus();
  } else if (event.key === "Escape" && !options.hidden && event.target !== query) {
    filters.click();
    filters.focus();
  }
});
for (const { el } of rows) {
  const expand = get(".expand", el),
    details = get(".details", el);
  expand.onclick = () => {
    details.hidden = !details.hidden;
    expand.setAttribute("aria-expanded", String(!details.hidden));
  };
}
