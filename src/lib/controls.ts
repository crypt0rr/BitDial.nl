import { canRead, type Quality, readStream } from "./live.ts";
import { get, notify } from "./page.ts";
import { articles, load, onPage } from "./pages.ts";
import { showSaved } from "./saved.ts";

const theme = get("#theme");
function applyTheme(dark: boolean) {
  document.documentElement.classList.toggle("dark", dark);
  theme.setAttribute("aria-pressed", String(dark));
}
function readTheme() {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem("theme");
  } catch {
    /* Storage is optional. */
  }
  // Keep this rule equal to the one in theme.js, which runs before the first paint.
  applyTheme(saved ? saved === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);
}
readTheme();
// The system can switch while the page is open, for example at sunset.
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", readTheme);
// Back and Forward can restore a page as it was before the theme or the volume changed elsewhere.
window.addEventListener("pageshow", (event) => {
  if (!event.persisted) return;
  readTheme();
  readPlayer();
});
theme.onclick = () => {
  const dark = !document.documentElement.classList.contains("dark");
  applyTheme(dark);
  try {
    localStorage.setItem("theme", dark ? "dark" : "light");
  } catch {
    /* Keep the current tab usable. */
  }
};
onPage((main) => {
  for (const el of main.querySelectorAll("article")) addCopy(el);
});
function addCopy(el: HTMLElement) {
  const code = get("code", el),
    copy = get(".copy", el);
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(code.textContent ?? "");
      notify("Stream URL copied");
      copy.classList.add("copied");
      window.setTimeout(() => copy.classList.remove("copied"), 2000);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      notify("URL selected. Use your device’s Copy command.");
    }
  };
}

const player = get("#player");
const stopButton = get("#stop");
const resume = get("#resume");
const dismiss = get("#dismiss");
const mute = get("#mute");
const volume = get<HTMLInputElement>("#volume");
const state = get("#playing-state");
const measured = get("#playing-quality");
const track = get("#playing-track");
type Station = {
  audio: HTMLAudioElement;
  id: string;
  name: string;
  title: string;
  /** What the station really sends, when the page can read it. */
  quality?: Quality;
  reading?: AbortController;
  /** Puts this station in the player. */
  show: () => void;
};
let bufferingTimer: number;
let active: Station | undefined;
// Plays on until the station that the listener chose after it has sound.
let leaving: Station | undefined;
// The station shown in the player, including one that is blocked or has failed.
let current: HTMLElement | undefined;
/** The buttons of one stream, which can be on several pages. */
const buttons = (id?: string) => articles(id).map((el) => get<HTMLButtonElement>(".listen", el));

function showControls(mode: "playing" | "resumable" | "failed") {
  stopButton.hidden = mute.hidden = volume.hidden = mode !== "playing";
  resume.hidden = mode !== "resumable";
  dismiss.hidden = mode === "playing";
}

function showState(text: string, quality = "") {
  // Screen readers announce every change of the state.
  if (state.textContent !== text) state.textContent = text;
  if (measured.textContent !== quality) measured.textContent = quality;
}

/** Shows what the station plays, or only the station when that is unknown. */
function showTrack(station: string, name = "") {
  // Some stations send their own name as the title, or a text that they never filled in.
  if (station.toLowerCase().startsWith(name.toLowerCase()) || /^now playing info/i.test(name)) name = "";
  track.textContent = track.title = name;
  track.hidden = !name;
  // Lock screens and media keys otherwise show the page title.
  if ("mediaSession" in navigator)
    navigator.mediaSession.metadata = new MediaMetadata(
      name ? { title: name, artist: station } : { title: station },
    );
}

function mark({ id, name }: Station, playing: boolean) {
  for (const button of buttons(id)) {
    button.classList.toggle("playing", playing);
    button.setAttribute("aria-label", `${playing ? "Stop" : "Play"} ${name}`);
    button.title = playing ? "Stop playback" : "Play in browser";
  }
}
function close({ audio, reading }: Station) {
  reading?.abort();
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  audio.remove();
}
function disconnect() {
  window.clearTimeout(bufferingTimer);
  if (leaving) close(leaving);
  leaving = undefined;
  if (!active) return;
  mark(active, false);
  close(active);
  showTrack(active.name);
  active = undefined;
}
/** Returns to the station that plays on while another one connects. */
function goBack() {
  if (!leaving || leaving.audio.paused) return false;
  if (active) {
    mark(active, false);
    close(active);
  }
  active = leaving;
  leaving = undefined;
  active.show();
  return true;
}

function hidePlayer() {
  disconnect();
  current = undefined;
  player.hidden = true;
}
function closePlayer() {
  const button = buttons(current?.dataset.id).find((el) => el.offsetParent);
  hidePlayer();
  // Filters can hide the station that is playing, and another page can be open. Keep the focus in the page.
  const target = button ?? document.querySelector<HTMLElement>("#filters") ?? get("h1");
  target.focus({ preventScroll: true });
}
stopButton.onclick = dismiss.onclick = closePlayer;
resume.onclick = () => {
  if (current) tune(current);
  stopButton.focus();
};
function savePlayer() {
  // Firefox aborts the stream before pagehide, so the audio may already be gone.
  const id = current?.dataset.id;
  const muted = mute.getAttribute("aria-pressed") === "true";
  try {
    sessionStorage.setItem("player", JSON.stringify({ id, volume: volume.value, muted, audible }));
  } catch {
    /* Resuming is optional. */
  }
}
window.addEventListener("pagehide", () => {
  savePlayer();
  // Back can restore this page. Leave the focus on the link that the listener followed.
  hidePlayer();
});

function setVolume(muted: boolean) {
  mute.setAttribute("aria-pressed", String(muted));
  mute.title = muted ? "Unmute" : "Mute";
  for (const station of [active, leaving]) {
    if (!station) continue;
    station.audio.volume = volume.valueAsNumber;
    station.audio.muted = muted;
  }
}
// Unmute returns to this level.
let audible = "1";
mute.onclick = () => {
  if (volume.valueAsNumber === 0) volume.value = audible;
  setVolume(!active?.audio.muted);
  savePlayer();
};
volume.oninput = () => setVolume(volume.valueAsNumber === 0);
volume.onchange = () => {
  // Stepping down to zero with the arrow keys must not leave Unmute at one percent.
  if (volume.valueAsNumber >= 0.1) audible = volume.value;
  // A page that Back restores is shown before this page gets its pagehide event.
  savePlayer();
};

/** Picks the station to hear after the current one. */
type Pick = () => HTMLElement | undefined;

/**
 * Connects to a station. The one that plays goes on until this one has sound. With `pick`, another station
 * follows when this one does not start, for as long as `audios` lasts.
 */
function tune(el: HTMLElement, pick?: Pick, audios = [new Audio()]) {
  const { id = "", name = "" } = el.dataset;
  if (leaving?.id === id && goBack()) return;
  window.clearTimeout(bufferingTimer);
  if (active) {
    mark(active, false);
    if (!leaving && active.audio.currentTime && !active.audio.paused) leaving = active;
    else close(active);
  }
  const url = get("code", el).textContent ?? "";
  const audio = audios.shift() ?? new Audio();
  const station: Station = { audio, id, name, title: "", show };
  active = station;
  player.append(audio);
  setVolume(mute.getAttribute("aria-pressed") === "true");

  function show() {
    current = el;
    mark(station, true);
    player.hidden = false;
    showControls("playing");
    get("#playing-name").textContent = name;
    showTrack(name, station.title);
    showSaved(id, name);
    waitForAudio();
    live();
  }
  function play() {
    audio.play().catch((error) => {
      // A pause from outside the page while the stream still connects also ends up here.
      if (error.name === "AbortError" || active !== station) return;
      if (error.name !== "NotAllowedError") return fail();
      // Browsers can refuse sound after a refresh until the listener interacts with the page.
      disconnect();
      showState("Your browser blocked autoplay.");
      showControls("resumable");
    });
  }
  // Let the browser connect on its own. That works for every stream, but can take longer to start.
  function connect() {
    station.reading?.abort();
    station.reading = undefined;
    station.quality = undefined;
    const wanted = !audio.paused || audio.ended;
    audio.src = url;
    if (!wanted) return;
    waitForAudio();
    play();
  }
  let started = false;
  // A previous stream can reject play() after the listener switches stations.
  function fail() {
    if (active !== station) return;
    started ||= audio.currentTime > 0;
    // The page cannot read this stream, or a connection of the browser itself ended after a while.
    if (station.reading ? !started : audio.currentTime > 10) return connect();
    giveUp();
  }
  function giveUp() {
    const other = !started && audios.length ? pick?.() : undefined;
    if (other) {
      notify(`${name} did not start. Trying another station.`);
      return tune(other, pick, audios);
    }
    if (!started && goBack()) return notify(`${name} can’t play here. Try Copy URL in your own player.`);
    const focused = player.contains(document.activeElement);
    disconnect();
    showState(started ? "The stream stopped." : "Can’t play here. Try Copy URL in your own player.");
    showControls(started ? "resumable" : "failed");
    if (focused) (started ? resume : dismiss).focus();
  }
  let waitingAt = 0;
  let slow = false;
  function waitForAudio() {
    if (active !== station) return;
    waitingAt = audio.currentTime;
    window.clearTimeout(bufferingTimer);
    const starting = !audio.currentTime;
    showState(!starting ? "Buffering…" : slow ? "Still connecting. This can take a minute." : "Connecting…");
    // Chromium 161 reads 5 MB of a live Ogg FLAC stream when it connects itself, up to a minute at CD quality.
    // Somebody who turns the dial does not wait that long.
    const limit = starting && pick ? 10000 : starting && slow ? 70000 : 20000;
    bufferingTimer = window.setTimeout(() => {
      if (starting && pick && !audio.currentTime) return giveUp();
      if (slow || audio.currentTime) return fail();
      slow = true;
      if (station.reading) connect();
      waitForAudio();
    }, limit);
  }
  function live() {
    if (active !== station || audio.paused) return;
    if (leaving) {
      // Firefox says that it plays a moment before there is sound.
      if (!audio.currentTime) return;
      close(leaving);
      leaving = undefined;
    }
    window.clearTimeout(bufferingTimer);
    // Firefox sends no waiting event when a live stream goes silent. Check that the position keeps moving.
    const position = audio.currentTime;
    bufferingTimer = window.setTimeout(() => {
      if (audio.currentTime > position + 1) live();
      else waitForAudio();
    }, 3000);
    const { quality: q } = station;
    if (!q) return showState(`Live · ${el.dataset.depth} / ${el.dataset.rate}`);
    // The fixed spaces keep each number on the line of its unit.
    const used = q.bits && q.bits < q.depth ? ` · uses\u00a0${q.bits}\u00a0bits` : "";
    showState(`Live · ${q.depth}-bit / ${q.rate / 1000} kHz`, `${used} · ${q.kbps}\u00a0kbps`);
  }
  audio.onerror = audio.onended = fail;
  audio.onplaying = live;
  audio.ontimeupdate = () => {
    if (audio.currentTime > (leaving ? 0 : waitingAt + 0.25)) live();
  };
  audio.onwaiting = waitForAudio;
  // Media keys, headsets and lock screens pause the element without using the page.
  audio.onpause = () => {
    if (active !== station || audio.ended) return;
    window.clearTimeout(bufferingTimer);
    showState("Paused");
  };
  function start() {
    if (active !== station) return;
    if (canRead(audio)) {
      const reading = new AbortController();
      station.reading = reading;
      const onTrack = (title: string) => {
        station.title = title;
        if (active === station) showTrack(name, title);
      };
      const onQuality = (quality: Quality) => {
        station.quality = quality;
      };
      readStream(audio, url, reading.signal, onTrack, onQuality).catch(() => {
        if (!reading.signal.aborted) fail();
      });
    } else audio.src = url;
    play();
  }
  show();
  // Quick presses on Next pass several stations. Connect only to the one where the listener stops.
  if (pick) window.setTimeout(start, 300);
  else start();
}

onPage((main) => {
  for (const el of main.querySelectorAll<HTMLElement>("article:has(.listen)")) {
    const button = get<HTMLButtonElement>(".listen", el);
    button.onclick = () => {
      if (active?.id === el.dataset.id) closePlayer();
      else tune(el);
    };
    button.disabled = false;
  }
  // This station can also be on the new page.
  if (active) mark(active, true);
  if (main.querySelector("#surprise")) addDial(main);
});

/** The home page has a list to turn through. It follows the filters, the sorting and My stations. */
function addDial(main: HTMLElement) {
  const surprise = get<HTMLButtonElement>("#surprise", main);
  const playable = () => Array.from(main.querySelectorAll<HTMLElement>("#rows article:has(.listen)"));
  const turn = (pick: Pick) => {
    const el = pick();
    if (!el) return notify("No other station in this list plays in the browser.");
    // One for this station and three for others when it does not start. Safari lets them play later because this
    // press loads them.
    const audios = Array.from({ length: 4 }, () => new Audio());
    for (const audio of audios) audio.load();
    tune(el, pick, audios);
  };
  const step = (by: 1 | -1) => () => {
    const rows = playable();
    const from = rows.findIndex((el) => el.dataset.id === current?.dataset.id);
    for (let i = 1; i < rows.length; i++) {
      const el = rows.at((from + by * i) % rows.length);
      if (!el || el.hidden) continue;
      el.scrollIntoView({ block: "nearest" });
      return el;
    }
  };
  const heard = new Set<HTMLElement>();
  const random = () => {
    const tuned = [active?.id, leaving?.id];
    const rows = playable().filter((el) => !el.hidden && !tuned.includes(el.dataset.id));
    if (rows.every((el) => heard.has(el))) heard.clear();
    const fresh = rows.filter((el) => !heard.has(el));
    const el = fresh[Math.floor(Math.random() * fresh.length)];
    if (el) heard.add(el);
    return el;
  };
  for (const [id, by, action] of [
    ["#previous", -1, "previoustrack"],
    ["#next", 1, "nexttrack"],
  ] as const) {
    const button = get(id);
    button.hidden = false;
    button.onclick = () => turn(step(by));
    // Headsets, keyboards and lock screens.
    if ("mediaSession" in navigator) navigator.mediaSession.setActionHandler(action, () => turn(step(by)));
  }
  surprise.onclick = () => turn(random);
  surprise.disabled = false;
}

function readPlayer(): string | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem("player") ?? "null");
    if (!saved) return;
    volume.value = saved.volume;
    audible = saved.audible ?? audible;
    setVolume(saved.muted);
    return saved.id;
  } catch {
    /* Start with a closed player. */
  }
}
async function resumeAfterReload(id: string) {
  // The page can be of another station. The home page has them all.
  if (!articles(id).length) await load("/");
  const [el] = articles(id);
  if (el && !current) tune(el);
}
const id = readPlayer();
const [visit] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
if (id && visit?.type === "reload")
  resumeAfterReload(id).catch(() => {
    /* The listener can press Play again. */
  });

get("#help").onclick = () => get<HTMLDialogElement>("dialog").showModal();
