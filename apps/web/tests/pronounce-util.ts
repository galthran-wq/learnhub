// Helpers for the pronunciation player tests: a short WAV for the mocked /api/tts, a spy on audio plays and a stub
// speechSynthesis (the fallback).
import type { Page } from "@playwright/test";

/** 0.25 s of silence as a WAV (every browser plays it). */
export function wav(seconds = 0.25, rate = 8000) {
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  return b;
}

/** Records audio plays (src, rate, pitch kept) and stubs speechSynthesis (`speech: false`: the browser has none). */
export async function spyAudio(page: Page, speech = true) {
  await page.addInitScript((speech) => {
    const w = window as any;
    w.__plays = [];
    w.__spoken = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      w.__plays.push({ src: this.src, rate: this.playbackRate, pitch: (this as any).preservesPitch ?? (this as any).webkitPreservesPitch });
      return play.call(this);
    };
    const fake = speech ? {
      speak(u: SpeechSynthesisUtterance) { w.__spoken.push({ text: u.text, lang: u.lang, rate: u.rate }); setTimeout(() => u.onstart?.(new Event("start") as any), 10); setTimeout(() => u.onend?.(new Event("end") as any), 300); },
      cancel() {}, getVoices: () => [], speaking: false, pending: false, paused: false,
    } : undefined;
    Object.defineProperty(window, "speechSynthesis", { configurable: true, get: () => fake });
    if (!speech) Object.defineProperty(window, "SpeechSynthesisUtterance", { configurable: true, value: undefined });
  }, speech);
}

/** /api/tts answers with a WAV (or fails with `status`); the requests are kept. */
export async function mockTts(page: Page, status = 200) {
  const seen: URL[] = [];
  await page.route(/\/api\/tts\?/, (r) => {
    seen.push(new URL(r.request().url()));
    return status === 200 ? r.fulfill({ body: wav(), contentType: "audio/wav", headers: { "Cache-Control": "private, max-age=31536000" } }) : r.fulfill({ status, json: { detail: "the speech service failed" } });
  });
  return seen;
}
