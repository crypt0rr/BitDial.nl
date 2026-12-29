import { OggFlac } from "./ogg-flac.ts";

const type = 'audio/mp4; codecs="fLaC"';
// iPhones only have this variant.
const { ManagedMediaSource: Managed } = window as { ManagedMediaSource?: typeof MediaSource };
const Source = Managed ?? window.MediaSource;
const seconds = 2;

/** Safari keeps its own player for Ogg FLAC, except in versions that have none. */
export const canRead = (audio: HTMLAudioElement) =>
  Boolean(Source?.isTypeSupported(type)) && !(Managed && audio.canPlayType('audio/ogg; codecs="flac"'));

/**
 * Reads the stream in the page and plays it as soon as there is some audio. Chromium itself first collects
 * 5 MB. Rejects when the page may not read the stream or the browser cannot play it this way.
 */
export async function readStream(audio: HTMLAudioElement, url: string, signal: AbortSignal) {
  const source = new Source();
  const opened = new Promise((resolve) => source.addEventListener("sourceopen", resolve, { once: true }));
  // A managed source does not open while the audio can move to another device.
  if (Managed) audio.disableRemotePlayback = true;
  const address = URL.createObjectURL(source);
  audio.src = address;
  const response = await fetch(url, { signal, credentials: "omit", cache: "no-store" });
  await opened;
  URL.revokeObjectURL(address);
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);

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
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
      }
    }
  }

  const reader = response.body.getReader();
  const flac = new OggFlac();
  for (;;) {
    // After a lost connection, the audio that is already here still plays.
    const { done, value } = await reader.read().catch((error) => {
      if (signal.aborted || !buffer.buffered.length) throw error;
      return { done: true, value: undefined };
    });
    if (value) flac.push(value);
    // Collect a little at the start and after a hiccup, so that playback does not stutter.
    if (!done && ahead() < 0.2 && flac.ready < seconds) continue;
    for (const segment of flac.take()) await append(segment);
    if (done) break;
  }
  if (!buffer.buffered.length) throw new Error("No audio");
  source.endOfStream();
}
