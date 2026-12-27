function get<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
}
const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const query = get<HTMLInputElement>("#query");
const sort = get<HTMLSelectElement>("#sort");
const options = get("#options");
const filters = get("#filters");
const apply = get("#apply");
const boxes = Array.from(options.querySelectorAll("input"));
const presets = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-preset]"));
const list = get("#rows");
const rows = Array.from(list.querySelectorAll("article"), (el) => {
  const { name, genre = "", country = "", network = "", depth = "", rate = "", presets = "" } = el.dataset;
  return {
    el,
    country,
    depth: parseInt(depth, 10),
    rate: parseFloat(rate),
    presets: presets.split(" "),
    search: normalize([name, genre, country, network].join(" ")),
  };
});
let preset = "all";
let previousSort = "az";
function update(historyMode: "push" | "replace" | "none" = "push") {
  const params = new URLSearchParams();
  if (query.value) params.set("q", query.value);
  if (preset !== "all") params.set("preset", preset);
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
  if (historyMode !== "none") {
    const url = location.pathname + (params.size ? `?${params}` : "");
    if (url !== location.pathname + location.search)
      history[historyMode === "replace" ? "replaceState" : "pushState"](null, "", url);
  }
  const words = normalize(query.value.trim()).split(/\s+/);
  let count = 0;
  for (const row of rows) {
    row.el.hidden =
      !row.presets.includes(preset) ||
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
  get("#empty").hidden = count > 0;
  const countText = count + (count === 1 ? " stream" : " streams");
  get("#count").textContent = countText;
  apply.textContent = count ? `Show ${countText}` : "Close filters";
}
function readURL() {
  const params = new URLSearchParams(location.search);
  query.value = params.get("q") ?? "";
  preset = presets.find((b) => b.dataset.preset === params.get("preset"))?.dataset.preset ?? "all";
  sort.value = params.get("sort") ?? "az";
  if (!sort.value) sort.value = "az";
  for (const box of boxes) box.checked = params.getAll(box.name).includes(box.value);
  update("none");
}
function clear() {
  for (const box of boxes) box.checked = false;
  query.value = "";
  preset = "all";
  update();
  query.focus();
}
for (const button of document.querySelectorAll(".clear")) button.addEventListener("click", clear);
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
window.onpopstate = readURL;
readURL();

const dialog = get<HTMLDialogElement>("dialog");
get("#help").onclick = () => dialog.showModal();
const download = get<HTMLDetailsElement>(".download");
document.addEventListener("click", (event) => {
  if (event.target instanceof Element && (!download.contains(event.target) || event.target.closest("a")))
    download.open = false;
});
document.addEventListener("keydown", (event) => {
  if (dialog.open) return;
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
const theme = get("#theme");
function applyTheme(dark: boolean) {
  document.documentElement.classList.toggle("dark", dark);
  theme.setAttribute("aria-pressed", String(dark));
}
try {
  applyTheme(localStorage.getItem("theme") === "dark");
} catch {
  /* Storage is optional. */
}
theme.onclick = () => {
  const dark = !document.documentElement.classList.contains("dark");
  applyTheme(dark);
  try {
    localStorage.setItem("theme", dark ? "dark" : "light");
  } catch {
    /* Keep the current tab usable. */
  }
};
const toast = get("#toast");
let timer: number;
for (const { el } of rows) {
  const expand = get(".expand", el),
    details = get(".details", el);
  details.hidden = true;
  expand.onclick = () => {
    details.hidden = !details.hidden;
    expand.setAttribute("aria-expanded", String(!details.hidden));
  };
  const code = get("code", el),
    copy = get(".copy", el);
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(code.textContent ?? "");
      toast.textContent = "Stream URL copied";
      copy.classList.add("copied");
      window.setTimeout(() => copy.classList.remove("copied"), 2000);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      toast.textContent = "URL selected. Use your device’s Copy command.";
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      toast.textContent = "";
    }, 3500);
  };
}

const player = get("#player");
const stopButton = get("#stop");
const dismiss = get("#dismiss");
const mute = get("#mute");
const volume = get<HTMLInputElement>("#volume");
const state = get("#playing-state");
let bufferingTimer: number;
let active: { audio: HTMLAudioElement; button: HTMLButtonElement; name: string } | undefined;

function disconnect() {
  if (!active) return;
  const { audio, button, name } = active;
  active = undefined;
  window.clearTimeout(bufferingTimer);
  button.classList.remove("playing");
  button.setAttribute("aria-label", `Play ${name}`);
  button.title = "Play in browser";
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  audio.remove();
}

function closePlayer() {
  const button = active?.button;
  disconnect();
  player.hidden = true;
  if (button?.offsetParent) button.focus({ preventScroll: true });
}
stopButton.onclick = dismiss.onclick = closePlayer;
window.addEventListener("pagehide", closePlayer);

function setVolume(muted: boolean) {
  mute.setAttribute("aria-pressed", String(muted));
  mute.title = muted ? "Unmute" : "Mute";
  if (active) {
    active.audio.volume = volume.valueAsNumber;
    active.audio.muted = muted;
  }
}
mute.onclick = () => {
  if (volume.valueAsNumber === 0) volume.value = "1";
  setVolume(!active?.audio.muted);
};
volume.oninput = () => setVolume(volume.valueAsNumber === 0);

for (const { el } of rows) {
  const button = el.querySelector<HTMLButtonElement>(".listen");
  if (!button) continue;
  button.onclick = () => {
    if (active?.button === button) return closePlayer();
    disconnect();
    const name = get("h2", el).textContent;
    const audio = new Audio();
    active = { audio, button, name };
    player.append(audio);
    player.hidden = false;
    dismiss.hidden = true;
    stopButton.hidden = mute.hidden = volume.hidden = false;
    get("#playing-name").textContent = name;
    button.classList.add("playing");
    button.setAttribute("aria-label", `Stop ${name}`);
    button.title = "Stop playback";
    setVolume(mute.getAttribute("aria-pressed") === "true");

    // A previous stream can reject play() after the listener switches stations.
    const fail = () => {
      if (active?.audio !== audio) return;
      disconnect();
      state.textContent = "Can’t play here. Try Copy URL in your own player.";
      stopButton.hidden = mute.hidden = volume.hidden = true;
      dismiss.hidden = false;
    };
    function waitForAudio() {
      if (active?.audio !== audio) return;
      window.clearTimeout(bufferingTimer);
      bufferingTimer = window.setTimeout(fail, 20000);
      state.textContent = audio.currentTime ? "Buffering…" : "Connecting…";
    }
    audio.onerror = audio.onended = fail;
    audio.onplaying = () => {
      if (active?.audio !== audio) return;
      window.clearTimeout(bufferingTimer);
      state.textContent = `Live · ${el.dataset.depth} / ${el.dataset.rate}`;
    };
    audio.onwaiting = waitForAudio;
    waitForAudio();
    audio.src = get("code", el).textContent;
    audio.play().catch(fail);
  };
}
