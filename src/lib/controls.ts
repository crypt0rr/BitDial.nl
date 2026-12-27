export function get<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
}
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
for (const el of document.querySelectorAll("article")) {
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

for (const el of document.querySelectorAll("article")) {
  const button = el.querySelector<HTMLButtonElement>(".listen");
  if (!button) continue;
  button.onclick = () => {
    if (active?.button === button) return closePlayer();
    disconnect();
    const name = el.dataset.name ?? "";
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
  button.disabled = false;
}

get("#help").onclick = () => get<HTMLDialogElement>("dialog").showModal();
