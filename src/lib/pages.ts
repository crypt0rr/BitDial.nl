import { get, notify } from "./page.ts";

// Opens the pages of this site in the current document, so that the player plays on. Only the main element and
// what the head says about the page change. Browsers without the Navigation API load each page as usual.

type Page = {
  main: HTMLElement;
  about: Element[];
  /** The home page has a script of its own. */
  script?: string;
  /** Back returns to the link that the listener followed. */
  focus?: HTMLElement;
};
const about =
  "title, [name=description], [name=robots], [property], [rel=canonical], [type='application/ld+json']";
const read = (from: Document): Page => ({
  main: get("main", from),
  about: Array.from(from.head.querySelectorAll(about)),
  script: from.querySelector<HTMLScriptElement>("main + script")?.src,
});
/** The names of the shared files change with their content. Leave out the style sheet in the noscript element. */
const version = (of: Document) =>
  [
    of.querySelector<HTMLLinkElement>("head > [rel=stylesheet]")?.href,
    Array.from(of.scripts).at(-1)?.src,
  ].join();

let shown = read(document);
// Pages stay as they were when the listener left them. A list that is out of sight still sets what Next plays.
const pages = new Map([[location.pathname, shown]]);
const setups: ((main: HTMLElement) => void)[] = [];

/** Prepares the page that is open and each page that opens later. */
export function onPage(setup: (main: HTMLElement) => void) {
  setups.push(setup);
  for (const { main } of pages.values()) setup(main);
}

/** Finds a stream on all pages that were opened. */
export const articles = (id = "") =>
  Array.from(pages.values(), ({ main }) =>
    Array.from(main.querySelectorAll<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)),
  ).flat();

export async function load(path: string, signal?: AbortSignal) {
  let page = pages.get(path);
  if (page) return page;
  const response = await fetch(path, { signal });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  const next = new DOMParser().parseFromString(await response.text(), "text/html");
  if (version(next) !== version(document)) throw new Error("There is a new release");
  // After a refresh, the player and the Back button can both ask for the list.
  page = pages.get(path);
  if (page) return page;
  page = read(next);
  pages.set(path, page);
  for (const setup of setups) setup(page.main);
  return page;
}

async function open(path: string, event: NavigateEvent) {
  const slow = window.setTimeout(() => notify("Opening the page…"), 1000);
  try {
    const page = await load(path, event.signal);
    if (event.signal.aborted) return;
    const focused = document.activeElement as HTMLElement;
    if (shown.main.contains(focused)) shown.focus = focused;
    if (page !== shown) {
      shown.main.replaceWith(page.main);
      for (const el of shown.about) el.remove();
      document.head.append(...page.about);
      shown = page;
    }
    if (event.navigationType === "traverse") {
      if (document.activeElement === document.body) (page.focus ?? get("h1")).focus({ preventScroll: true });
    } else {
      // The list reads its filters from the address.
      window.dispatchEvent(new PopStateEvent("popstate"));
      event.scroll();
      // Screen readers continue here, as they do on a page that loads.
      get("h1").focus({ preventScroll: true });
    }
    if (page.script) await import(/* @vite-ignore */ page.script);
  } catch {
    // The address has changed already, so this loads the page. The player then resumes if the browser allows it.
    if (!event.signal.aborted) location.reload();
  } finally {
    window.clearTimeout(slow);
  }
}

if ("navigation" in window)
  navigation.addEventListener("navigate", (event) => {
    if (!event.canIntercept || event.downloadRequest !== null || event.navigationType === "reload") return;
    const { pathname } = new URL(event.destination.url);
    const stays = event.destination.sameDocument
      ? // Filters and links within the page.
        pages.get(pathname) === shown
      : // Playlists and other files.
        pathname !== "/" && !pathname.startsWith("/stations/");
    if (!stays) event.intercept({ focusReset: "manual", handler: () => open(pathname, event) });
  });
