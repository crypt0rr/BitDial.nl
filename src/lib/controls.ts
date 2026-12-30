import { canRead, readStream } from "./live.ts";
import { get, notify } from "./page.ts";
import "./saved.ts";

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
for (const el of document.querySelectorAll("article")) {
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
const track = get("#playing-track");
let bufferingTimer: number;
let active:
  | { audio: HTMLAudioElement; button: HTMLButtonElement; name: string; reading?: AbortController }
  | undefined;
// The station shown in the player, including one that is blocked or has failed.
let current: HTMLButtonElement | undefined;

function showControls(mode: "playing" | "resumable" | "failed") {
  stopButton.hidden = mute.hidden = volume.hidden = mode !== "playing";
  resume.hidden = mode !== "resumable";
  dismiss.hidden = mode === "playing";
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

function disconnect() {
  if (!active) return;
  const { audio, button, name, reading } = active;
  active = undefined;
  reading?.abort();
  window.clearTimeout(bufferingTimer);
  button.classList.remove("playing");
  button.setAttribute("aria-label", `Play ${name}`);
  button.title = "Play in browser";
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  audio.remove();
  showTrack(name);
}

function hidePlayer() {
  disconnect();
  current = undefined;
  player.hidden = true;
}
function closePlayer() {
  const button = current;
  hidePlayer();
  // Filters can hide the station that is playing. Keep the focus in the directory either way.
  const target = button?.offsetParent ? button : document.querySelector<HTMLElement>("#filters");
  target?.focus({ preventScroll: true });
}
stopButton.onclick = dismiss.onclick = closePlayer;
resume.onclick = () => {
  current?.click();
  stopButton.focus();
};
function savePlayer() {
  // Firefox aborts the stream before pagehide, so the audio may already be gone.
  const id = current?.closest("article")?.dataset.id;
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
  if (active) {
    active.audio.volume = volume.valueAsNumber;
    active.audio.muted = muted;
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

for (const el of document.querySelectorAll("article")) {
  const button = el.querySelector<HTMLButtonElement>(".listen");
  if (!button) continue;
  button.onclick = () => {
    if (active?.button === button) return closePlayer();
    disconnect();
    current = button;
    const name = el.dataset.name ?? "";
    const audio = new Audio();
    active = { audio, button, name };
    player.append(audio);
    player.hidden = false;
    showControls("playing");
    get("#playing-name").textContent = name;
    showTrack(name);
    button.classList.add("playing");
    button.setAttribute("aria-label", `Stop ${name}`);
    button.title = "Stop playback";
    setVolume(mute.getAttribute("aria-pressed") === "true");

    const url = get("code", el).textContent ?? "";
    function play() {
      audio.play().catch((error) => {
        // A pause from outside the page while the stream still connects also ends up here.
        if (error.name === "AbortError") return;
        if (active?.audio !== audio || error.name !== "NotAllowedError") return fail();
        // Browsers can refuse sound after a refresh until the listener interacts with the page.
        disconnect();
        state.textContent = "Your browser blocked autoplay.";
        showControls("resumable");
      });
    }
    // Let the browser connect on its own. That works for every stream, but can take longer to start.
    function connect() {
      if (!active) return;
      active.reading?.abort();
      active.reading = undefined;
      const wanted = !audio.paused || audio.ended;
      audio.src = url;
      if (!wanted) return;
      waitForAudio();
      play();
    }
    let started = false;
    // A previous stream can reject play() after the listener switches stations.
    const fail = () => {
      if (active?.audio !== audio) return;
      started ||= audio.currentTime > 0;
      // The page cannot read this stream, or a connection of the browser itself ended after a while.
      if (active.reading ? !started : audio.currentTime > 10) return connect();
      const focused = player.contains(document.activeElement);
      disconnect();
      state.textContent = started
        ? "The stream stopped."
        : "Can’t play here. Try Copy URL in your own player.";
      showControls(started ? "resumable" : "failed");
      if (focused) (started ? resume : dismiss).focus();
    };
    let waitingAt = 0;
    let slow = false;
    function waitForAudio() {
      if (active?.audio !== audio) return;
      waitingAt = audio.currentTime;
      window.clearTimeout(bufferingTimer);
      const starting = !audio.currentTime;
      state.textContent = !starting
        ? "Buffering…"
        : slow
          ? "Still connecting. This can take a minute."
          : "Connecting…";
      // Chromium 161 reads 5 MB of a live Ogg FLAC stream when it connects itself, up to a minute at CD quality.
      const limit = starting && slow ? 70000 : 20000;
      bufferingTimer = window.setTimeout(() => {
        if (slow || audio.currentTime) return fail();
        slow = true;
        if (active?.reading) connect();
        waitForAudio();
      }, limit);
    }
    audio.onerror = audio.onended = fail;
    const live = () => {
      if (active?.audio !== audio || audio.paused) return;
      window.clearTimeout(bufferingTimer);
      // Firefox sends no waiting event when a live stream goes silent. Check that the position keeps moving.
      const position = audio.currentTime;
      bufferingTimer = window.setTimeout(() => {
        if (audio.currentTime > position + 1) live();
        else waitForAudio();
      }, 3000);
      const label = `Live · ${el.dataset.depth} / ${el.dataset.rate}`;
      if (state.textContent !== label) state.textContent = label;
    };
    audio.onplaying = live;
    audio.ontimeupdate = () => {
      if (audio.currentTime > waitingAt + 0.25) live();
    };
    audio.onwaiting = waitForAudio;
    // Media keys, headsets and lock screens pause the element without using the page.
    audio.onpause = () => {
      if (active?.audio !== audio || audio.ended) return;
      window.clearTimeout(bufferingTimer);
      state.textContent = "Paused";
    };
    waitForAudio();
    if (canRead(audio)) {
      const reading = new AbortController();
      active.reading = reading;
      readStream(audio, url, reading.signal, (title) => showTrack(name, title)).catch(() => {
        if (!reading.signal.aborted) fail();
      });
    } else audio.src = url;
    play();
  };
  button.disabled = false;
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
const id = readPlayer();
const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
if (id && navigation?.type === "reload")
  document.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"] .listen`)?.click();

get("#help").onclick = () => get<HTMLDialogElement>("dialog").showModal();
