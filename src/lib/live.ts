import { bitsUsed, OggFlac } from "./ogg-flac.ts";

const type = 'audio/mp4; codecs="fLaC"';
// iPhones only have this variant.
const { ManagedMediaSource: Managed } = window as { ManagedMediaSource?: typeof MediaSource };
const Source = Managed ?? window.MediaSource;
const seconds = 2;
const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

/** The format that the station sends, with the bits in use and the bitrate of the last ten seconds. */
export type Quality = { depth: number; rate: number; bits: number; kbps: number };

/** Safari keeps its own player for Ogg FLAC, except in versions that have none. */
export const canRead = (audio: HTMLAudioElement) =>
  Boolean(Source?.isTypeSupported(type)) && !(Managed && audio.canPlayType('audio/ogg; codecs="flac"'));

/**
 * Reads the stream in the page and plays it as soon as there is some audio. Chromium itself first collects
 * 5 MB. Connects again when the connection ends, until the signal aborts. Rejects when the page may not read
 * the stream or the browser cannot play it this way. Calls `onTrack` when the listener hears a new track, and
 * `onQuality` every two seconds.
 */
export async function readStream(
  audio: HTMLAudioElement,
  url: string,
  signal: AbortSignal,
  onTrack: (name: string) => void,
  onQuality: (quality: Quality) => void,
) {
  const source = new Source();
  const opened = new Promise((resolve) => source.addEventListener("sourceopen", resolve, { once: true }));
  // A managed source does not open while the audio can move to another device.
  if (Managed) audio.disableRemotePlayback = true;
  const address = URL.createObjectURL(source);
  audio.src = address;
  await opened;
  URL.revokeObjectURL(address);

  const buffer = source.addSourceBuffer(type);
  const change = async (start: () => void) => {
    signal.throwIfAborted();
    const done = new Promise((resolve) => buffer.addEventListener("updateend", resolve, { once: true }));
    start();
    await done;
  };
  const ahead = () => {
    const { buffered } = buffer;
    return buffered.length ? buffered.end(buffered.length - 1) - audio.currentTime : 0;
  };
  async function append(segment: Uint8Array<ArrayBuffer>) {
    for (;;) {
      const { buffered } = buffer;
      const played = audio.currentTime - 10;
      // Drop what has been played, or an hour of radio would stay in memory.
      if (buffered.length && buffered.start(0) < played - 20) await change(() => buffer.remove(0, played));
      try {
        return await change(() => buffer.appendBuffer(segment));
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "QuotaExceededError")) throw error;
        // The buffer fills up during a pause. Stop reading until there is room again.
        await sleep(1000);
      }
    }
  }

  const flac = new OggFlac();
  const showTrack = () => {
    const { tracks } = flac;
    const heard = tracks.filter(({ start }) => start <= audio.currentTime).length;
    const track = tracks.splice(0, heard).at(-1);
    if (track) onTrack(track.name);
  };
  audio.addEventListener("timeupdate", showTrack, { signal });
  let next = 1;
  const measure = () => {
    const now = audio.currentTime;
    if (now < next) return;
    next = now + 2;
    flac.frames = flac.frames.filter(({ start }) => start > now - 10);
    const heard = flac.frames.filter(({ start }) => start <= now);
    const last = heard.at(-1);
    if (!last) return;
    const { depth, rate } = last;
    const sum = (key: "bytes" | "seconds") => heard.reduce((total, frame) => total + frame[key], 0);
    onQuality({
      depth,
      rate,
      bits: bitsUsed(heard.filter((frame) => frame.depth === depth)),
      kbps: Math.round((sum("bytes") * 8) / sum("seconds") / 1000),
    });
  };
  audio.addEventListener("timeupdate", measure, { signal });
  async function readConnection() {
    const response = await fetch(url, { signal, credentials: "omit", cache: "no-store" });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    const reader = response.body.getReader();
    for (;;) {
      // A lost connection does not always close. At the start, the browser takes over from a silent station.
      const timer = buffer.buffered.length ? window.setTimeout(() => reader.cancel(), 5000) : 0;
      const { done, value } = await reader.read().finally(() => window.clearTimeout(timer));
      if (done) return;
      flac.push(value);
      // Collect a little at the start and after a hiccup, so that playback does not stutter.
      if (ahead() < 0.2 && flac.ready < seconds) continue;
      for (const segment of flac.take()) await append(segment);
    }
  }
  for (;;) {
    const start = Date.now();
    const error = await readConnection().catch((reason) => reason);
    signal.throwIfAborted();
    if (!buffer.buffered.length) throw error ?? new Error("No audio");
    flac.reconnect();
    // Do not flood a station that is down or that keeps closing the connection.
    if (Date.now() - start < 10_000) await sleep(2000);
    // During a pause, or with plenty left to play, a new connection can wait.
    while (audio.paused || ahead() > 30) {
      signal.throwIfAborted();
      await sleep(500);
    }
  }
}
