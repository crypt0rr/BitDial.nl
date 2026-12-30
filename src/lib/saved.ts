import { get, notify } from "./page.ts";
import { onPage } from "./pages.ts";
import { playlistText } from "./playlist.ts";

// Saved stations stay in this browser. Stream IDs do not change when a broadcaster moves to another address.
const key = "stations";
let saved: string[] = [];
// The star in the player belongs to the station that plays.
const playing = { id: "", star: get("#keep") };
const stars = [playing];
const shown = () => Array.from(document.querySelectorAll<HTMLElement>("article:not([hidden])"));
const shownIds = () => shown().map((el) => el.dataset.id ?? "");

function showStar({ id, star }: typeof playing) {
  const on = saved.includes(id);
  star.setAttribute("aria-pressed", String(on));
  star.title = on ? "Remove from My stations" : "Save to My stations";
}
/** Shows in the player whether this station is saved. */
export function showSaved(id: string, name: string) {
  playing.id = id;
  playing.star.setAttribute("aria-label", `Save ${name}`);
  showStar(playing);
}
function show() {
  for (const entry of stars) showStar(entry);
  // browser.ts is a separate file on the home page and filters the list.
  document.dispatchEvent(new CustomEvent("saved", { detail: saved }));
}
function read() {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    saved = Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
  } catch {
    /* Keep the list of this page. */
  }
  show();
}
function save(ids: string[], message: string) {
  saved = ids;
  show();
  try {
    localStorage.setItem(key, JSON.stringify(ids));
    notify(message);
  } catch {
    notify("Your browser blocks storage, so this lasts until you leave the page.");
  }
}

function addStar(entry: typeof playing) {
  entry.star.onclick = () => {
    const { id, star } = entry;
    const rows = shown();
    const index = rows.findIndex((el) => el.contains(star));
    if (!saved.includes(id)) return save([...saved, id], "Saved to My stations");
    save(
      saved.filter((other) => other !== id),
      "Removed from My stations",
    );
    if (star.offsetParent) return;
    // My stations hides the row at once. Keep the focus in the list.
    const next = rows[index + 1] ?? rows[index - 1];
    (next ? get(".save", next) : get("[data-preset=mine]")).focus();
  };
}
addStar(playing);
onPage((main) => {
  for (const el of main.querySelectorAll("article")) {
    const entry = { id: el.dataset.id ?? "", star: get(".save", el) };
    stars.push(entry);
    addStar(entry);
    showStar(entry);
  }
  if (main.querySelector("#selection")) addActions(main);
});

/** The buttons above the list on the home page. */
function addActions(main: HTMLElement) {
  get("#download-shown", main).onclick = () => {
    const mine = new URLSearchParams(location.search).get("preset") === "mine";
    const text = playlistText(
      shown().map((el) => ({ title: el.dataset.title ?? "", url: get("code", el).textContent ?? "" })),
    );
    const link = document.createElement("a");
    link.download = mine ? "BitDial-My-Stations.m3u" : "BitDial-Selection.m3u";
    link.href = URL.createObjectURL(new Blob([text], { type: "audio/x-mpegurl" }));
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  };
  get("#copy-link", main).onclick = async () => {
    const link = new URL(location.href);
    link.hash = "";
    // Everybody has other saved stations, so name them. IDs have no dots, and a dot needs no encoding.
    if (link.searchParams.get("preset") === "mine") link.search = `?stations=${shownIds().join(".")}`;
    try {
      await navigator.clipboard.writeText(link.href);
      notify("Link copied");
    } catch {
      if (link.href !== location.href) {
        history.pushState(null, "", link);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }
      notify("Copy the address of this page to share it.");
    }
  };
  get("#save-shown", main).onclick = () => {
    const added = shownIds().filter((id) => !saved.includes(id));
    save([...saved, ...added], `Saved ${added.length} ${added.length === 1 ? "station" : "stations"}`);
    get("[data-preset=mine]").focus();
  };
  get("#forget", main).onclick = () => {
    save(
      saved.filter((id) => stars.some((other) => other.id === id)),
      "Removed from My stations",
    );
    get("[data-preset=mine]").focus();
  };
}

read();
document.addEventListener("directory", show);
window.addEventListener("storage", (event) => {
  // The key is null when a visitor clears all data of the site.
  if (event.key === key || event.key === null) read();
});
// Back can restore a page as it was before the list changed elsewhere.
window.addEventListener("pageshow", (event) => {
  if (event.persisted) read();
});
