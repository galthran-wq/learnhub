// Pronunciation players: a ```pronounce block (chats and notes) holds the text, then `lang: es` and optionally
// `ipa: /…/` on their own lines. Play fetches the server's audio (GET /api/tts, cached there and by the browser);
// Slow plays the same audio at 0.7x with the pitch kept. When the server can't give audio, the browser's own
// speechSynthesis reads the text in the block's language.

export interface PronounceBlock { text: string; lang?: string; ipa?: string }
export type PlayState = "idle" | "loading" | "playing" | "error";

export const SLOW = 0.7;

/** The block's source (between the fences) → its fields. Lines `lang:` / `ipa:` are fields; the rest is the text. */
export function parseBlock(src: string): PronounceBlock {
  const text: string[] = [];
  let lang: string | undefined, ipa: string | undefined;
  for (const line of src.split("\n")) {
    const m = /^\s*(lang|language|ipa)\s*:\s*(.*)$/i.exec(line);
    if (m) {
      const v = m[2].trim();
      if (m[1].toLowerCase() === "ipa") ipa = v || undefined; else lang = v || undefined;
    } else if (line.trim()) text.push(line.trim());
  }
  return { text: text.join(" "), lang, ipa };
}

export function blockSource(b: PronounceBlock): string {
  return [b.text, `lang: ${b.lang ?? ""}`, ...(b.ipa ? [`ipa: ${b.ipa}`] : [])].join("\n");
}
export const blockMarkdown = (src: string) => "```pronounce\n" + src.replace(/\n+$/, "") + "\n```";

/** The languages offered for a book (any other code the book already has is listed too). */
export const LANGS = ["en", "es", "fr", "de", "it", "pt", "pt-BR", "nl", "sv", "pl", "cs", "tr", "ru", "el", "he", "ar", "hi", "th", "ja", "ko", "zh"];
let names: Intl.DisplayNames | null = null;
/** "es" → "Spanish" (the code itself when the browser has no name for it). */
export function langName(code: string): string {
  try { names ??= new Intl.DisplayNames(["en"], { type: "language" }); return names.of(code) ?? code; } catch { return code; }
}

export const ttsUrl = (text: string, lang?: string) => `/api/tts?text=${encodeURIComponent(text)}${lang ? `&lang=${encodeURIComponent(lang)}` : ""}`;

const audios = new Map<string, HTMLAudioElement>();
let stopCurrent: (() => void) | null = null;

/** Play the text (one player at a time); `on` follows its state. Returns a stop function. */
export function play(b: PronounceBlock, slow: boolean, on: (s: PlayState, why?: string) => void): () => void {
  stopCurrent?.();
  const key = `${b.lang ?? ""}\u001f${b.text}`;
  let over = false, speaking = false;
  let a = audios.get(key);
  if (!a) { a = new Audio(ttsUrl(b.text, b.lang)); a.preload = "auto"; audios.set(key, a); }
  const audio = a;
  const rate = slow ? SLOW : 1;
  audio.defaultPlaybackRate = rate;
  audio.playbackRate = rate;
  const pitch = audio as HTMLAudioElement & { preservesPitch?: boolean; webkitPreservesPitch?: boolean };
  pitch.preservesPitch = true;
  pitch.webkitPreservesPitch = true;

  const off = () => {
    audio.removeEventListener("playing", onPlaying);
    audio.removeEventListener("ended", onEnded);
    audio.removeEventListener("error", onError);
  };
  const finish = (s: PlayState, why?: string) => {
    if (over) return;
    over = true;
    off();
    if (stopCurrent === stop) stopCurrent = null;
    on(s, why);
  };
  const onPlaying = () => { if (!over) on("playing"); };
  const onEnded = () => finish("idle");
  const onError = () => {
    if (over || speaking) return;
    off();
    audios.delete(key); // try the server again next time
    speaking = true;
    fallback(b, rate, (s, why) => (s === "playing" ? !over && on("playing") : finish(s, why)));
  };
  const stop = () => {
    if (over) return;
    audio.pause();
    if (speaking) window.speechSynthesis?.cancel();
    finish("idle");
  };
  stopCurrent = stop;
  audio.addEventListener("playing", onPlaying);
  audio.addEventListener("ended", onEnded);
  audio.addEventListener("error", onError);
  on("loading");
  try { audio.currentTime = 0; } catch { /* not loaded yet */ }
  audio.playbackRate = rate;
  audio.play().catch((e: unknown) => {
    if ((e as DOMException)?.name === "AbortError") return; // stopped, or a new play() of the same audio
    onError();
  });
  return stop;
}

/** The browser's own voice, in the block's language. */
function fallback(b: PronounceBlock, rate: number, on: (s: PlayState, why?: string) => void) {
  const ss = typeof window !== "undefined" ? window.speechSynthesis : undefined;
  if (!ss || typeof SpeechSynthesisUtterance === "undefined") { on("error", "No audio from the server, and this browser can't speak"); return; }
  try {
    ss.cancel();
    const u = new SpeechSynthesisUtterance(b.text);
    if (b.lang) {
      u.lang = b.lang;
      const want = b.lang.toLowerCase();
      const v = ss.getVoices().find((x) => x.lang.toLowerCase().replace("_", "-") === want) ?? ss.getVoices().find((x) => x.lang.toLowerCase().startsWith(want.split("-")[0]));
      if (v) u.voice = v;
    }
    u.rate = rate;
    u.onstart = () => on("playing");
    u.onend = () => on("idle");
    u.onerror = (e) => on(e.error === "interrupted" || e.error === "canceled" ? "idle" : "error", "Could not play the audio");
    ss.speak(u);
  } catch {
    on("error", "Could not play the audio");
  }
}

/** Copying a chat selection that holds players copies their blocks (as code blocks a note turns back into players). */
export function installCopy() {
  if (typeof document === "undefined" || (window as { __lhPronounceCopy?: boolean }).__lhPronounceCopy) return;
  (window as { __lhPronounceCopy?: boolean }).__lhPronounceCopy = true;
  document.addEventListener("copy", (e) => {
    const sel = document.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed || !e.clipboardData) return;
    const r = sel.getRangeAt(0);
    const anc = r.commonAncestorContainer;
    const el = anc.nodeType === 1 ? (anc as Element) : anc.parentElement;
    if (!el || el.closest("[contenteditable='true']")) return; // the note editor copies its own nodes
    const inside = el.closest<HTMLElement>("[data-pronounce-src]");
    const box = document.createElement("div");
    if (inside) box.append(inside.cloneNode(false));
    else box.append(r.cloneContents());
    const hosts = [...box.querySelectorAll<HTMLElement>("[data-pronounce-src]")];
    if (inside) hosts.push(box.firstElementChild as HTMLElement);
    if (!hosts.length) return;
    for (const h of hosts) {
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.className = "language-pronounce";
      code.textContent = h.getAttribute("data-pronounce-src") ?? "";
      pre.append(code);
      h.replaceWith(pre);
    }
    const html = box.innerHTML;
    for (const code of box.querySelectorAll("code.language-pronounce")) code.textContent = "\n" + blockMarkdown(code.textContent ?? "") + "\n";
    box.style.cssText = "position:fixed;left:-10000px;top:0;";
    document.body.append(box);
    const text = box.innerText.replace(/\n{3,}/g, "\n\n").trim();
    box.remove();
    e.clipboardData.setData("text/html", html);
    e.clipboardData.setData("text/plain", text);
    e.preventDefault();
  });
}
