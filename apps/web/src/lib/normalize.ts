// TypeScript port of the S3 quote verifier (spikes/s3-quote-verification/extract.py + verify.py),
// reduced to what a reader needs: resolve a quote on the hinted page (+-3 pages), never guess.
//
// Matching key ("skeleton"): per source char NFKC + casefold, only letters/digits kept, so
// whitespace, line breaks, punctuation, quotes, dashes, soft hyphens, hyphenated line breaks and
// ligatures compare equal. Matches must start at a word start and end at a word end. Quotes with a
// skeleton under 16 chars must also match a punctuation-preserving strict key.
//
// Differences from the server version (by design, 0005 "each reader needs only a simpler resolver"):
//   - no whole-document search and no page-break crossing (the server does those and stores `continued`);
//   - prefix/suffix break ties between several matches on a page (as in S4);
//   - the matched span is widened over the quote's own leading/trailing punctuation when the page has
//     it right there, so "…computing 6!." highlights the "!." too (S2 rects include it).

export const HOLE = "﷐";
const NEARBY = 3;
const MIN_SKEL = 4;
const STRICT_BELOW = 16;
const MIN_OFFPAGE_SKEL = 20;
const MIN_OFFPAGE_WORDS = 4;
const ELLIPSIS_PART_MIN = 8;
const ELLIPSIS_PART_WORDS = 2;
const ELLIPSIS_WINDOW = 1500;

const ALNUM = /^[\p{L}\p{N}]$/u;
const isAlnum = (c: string) => c === HOLE || ALNUM.test(c);

/** NFKC + casefold of one source char (may expand: U+FB01 -> "fi"). Python casefold ~ toLowerCase + ß/ς. */
export function normChars(c: string): string {
  if (c === "­") return "";
  if (c === HOLE) return HOLE;
  return c.normalize("NFKC").toLowerCase().replace(/ß/g, "ss").replace(/ς/g, "σ");
}

export interface Skeleton {
  skel: string; // only alphanumerics; JS string of the same length as map (all BMP after NFKC in practice)
  map: number[]; // skel index -> raw UTF-16 index
  wstart: boolean[];
  wend: boolean[];
}

/** Skeleton of page text. `breaks`: raw indices where a word boundary is allowed (font size / baseline change). */
export function skeletonize(raw: string, breaks?: Set<number>, dropStrayNumbers = true): Skeleton {
  const drop = new Set<number>();
  if (dropStrayNumbers) {
    const lines: [number, number][] = [];
    let s = 0;
    for (let i = 0; i <= raw.length; i++) {
      if (i === raw.length || raw[i] === "\n") { if (i > s) lines.push([s, i]); s = i + 1; }
    }
    for (const [a, b] of [...lines.slice(0, 2), ...lines.slice(-2)]) {
      if (/^\s*(\d{1,4}|[ivxlcdm]{1,7})\s*$/i.test(raw.slice(a, b))) for (let i = a; i < b; i++) drop.add(i);
    }
  }
  const skel: string[] = [], map: number[] = [], wstart: boolean[] = [];
  let prevSep = true;
  for (let i = 0; i < raw.length;) {
    const cp = raw.codePointAt(i)!;
    const c = String.fromCodePoint(cp);
    const step = c.length;
    if (breaks?.has(i)) prevSep = true;
    if (drop.has(i)) { prevSep = true; i += step; continue; }
    const n = [...normChars(c)];
    if (!n.length) { i += step; continue; }
    const al = n.filter(isAlnum);
    if (!al.length || al.length !== n.length) {
      for (const x of al) { pushChar(x, i); }
      prevSep = true;
    } else {
      for (const x of al) pushChar(x, i);
    }
    i += step;
  }
  function pushChar(x: string, i: number) {
    // keep skel indices == map indices: astral alnums are rare; store one placeholder unit
    skel.push(x.length === 1 ? x : "￾");
    map.push(i);
    wstart.push(prevSep);
    prevSep = false;
  }
  const wend = wstart.map((_, k) => (k + 1 < wstart.length ? wstart[k + 1] : true));
  return { skel: skel.join(""), map, wstart, wend };
}

class Q {
  skel: string;
  wstart: boolean[];
  words: number;
  constructor(public text: string) {
    const s = skeletonize(text, undefined, false);
    this.skel = s.skel;
    this.wstart = s.wstart;
    this.words = s.wstart.filter(Boolean).length;
  }
}

const QUOTES: Record<string, string> = {};
for (const c of "‘’‚‛′`´") QUOTES[c] = "'";
for (const c of "“”„‟″«»") QUOTES[c] = '"';
for (const c of "‐‑‒–—―−﹣－⁃") QUOTES[c] = "-";

/** Punctuation-preserving key (verify.py strict_key). */
export function strictKey(text: string): string {
  let t = text.replace(/­/g, "").normalize("NFKC").toLowerCase();
  t = [...t].map((c) => QUOTES[c] ?? c).join("").replace(/\.\.\./g, "…");
  t = t.replace(/-\s*\n\s*/g, "").replace(/\s+/g, "");
  t = [...t].filter((c) => !/^\p{C}$/u.test(c) && c !== HOLE).join("");
  return t.replace(/^[.,;:!?"'()[\]{}…-]+|[.,;:!?"'()[\]{}…-]+$/g, "");
}

const WRAP = "\"'“”‘’«»„‚`";
export function cleanQuote(quote: string): string {
  let q = quote.trim();
  while (q.length >= 2 && WRAP.includes(q[0]) && WRAP.includes(q[q.length - 1])) q = q.slice(1, -1).trim();
  q = q.replace(/^(?:\[\s*)?(?:…|\.\s*\.\s*\.)(?:\s*\])?\s*/, "");
  q = q.replace(/\s*(?:\[\s*)?(?:…|\.\s*\.\s*\.)(?:\s*\])?$/, "");
  return q.trim();
}
const ELLIPSIS = /\s*(?:\[\s*(?:\.\s*){3}\]|\[\s*…\s*\]|…|\.\s*\.\s*\.(?:\s*\.)*)\s*/;

export interface PageModel {
  raw: string;
  sk: Skeleton;
}
export function pageModel(raw: string, breaks?: Set<number>): PageModel {
  return { raw, sk: skeletonize(raw, breaks) };
}

function pageMatches(pt: PageModel, qs: string, strict?: string | null, exact = ""): [number, number][] {
  const out: [number, number][] = [];
  if (!qs) return out;
  let i = pt.sk.skel.indexOf(qs);
  while (i !== -1) {
    const j = i + qs.length;
    if (pt.sk.wstart[i] && pt.sk.wend[j - 1]) {
      // strict key over the span widened by the quote's own outer punctuation (">>> print(cat)")
      if (!strict || strictKey(pt.raw.slice(...widen(pt.raw, pt.sk.map[i], pt.sk.map[j - 1] + 1, exact))) === strict) out.push([i, j]);
    }
    i = pt.sk.skel.indexOf(qs, i + 1);
  }
  return out;
}

function chains(pt: PageModel, parts: Q[]): [number, number][] {
  const out: [number, number][] = [];
  for (const [i, j] of pageMatches(pt, parts[0].skel)) {
    let end = j, ok = true;
    for (const q of parts.slice(1)) {
      const nxt = pageMatches(pt, q.skel).filter((m) => end <= m[0] && m[0] <= end + ELLIPSIS_WINDOW);
      if (!nxt.length) { ok = false; break; }
      end = nxt[0][1];
    }
    if (ok) out.push([i, end]);
  }
  return out;
}

export interface Quote { exact: string; prefix?: string; suffix?: string }
export type Status = "ok" | "corrected" | "ambiguous" | "not_found";
export interface Resolution {
  status: Status;
  page: number | null; // 1-based
  occurrence: number | null;
  start: number | null; // raw UTF-16 offsets into the page text
  end: number | null;
  corrected_from?: number;
  candidates?: { page: number; count: number }[];
  method?: string;
  reason: string;
}

const res = (status: Status, reason: string, kw: Partial<Resolution> = {}): Resolution =>
  ({ status, page: null, occurrence: null, start: null, end: null, reason, ...kw });

/** Longest common run between the end of a and the end of b (both skeletons). */
function commonSuffix(a: string, b: string) { let k = 0; while (k < a.length && k < b.length && a[a.length - 1 - k] === b[b.length - 1 - k]) k++; return k; }
function commonPrefix(a: string, b: string) { let k = 0; while (k < a.length && k < b.length && a[k] === b[k]) k++; return k; }

function tieBreak(pt: PageModel, ms: [number, number][], quote: Quote): number | null {
  if (!quote.prefix && !quote.suffix) return null;
  const pre = quote.prefix ? new Q(quote.prefix).skel : "";
  const suf = quote.suffix ? new Q(quote.suffix).skel : "";
  const scores = ms.map(([i, j]) =>
    (pre ? commonSuffix(pt.sk.skel.slice(Math.max(0, i - pre.length), i), pre) : 0) +
    (suf ? commonPrefix(pt.sk.skel.slice(j, j + suf.length), suf) : 0));
  const best = Math.max(...scores);
  if (best <= 0 || scores.filter((s) => s === best).length > 1) return null;
  return scores.indexOf(best);
}

/** Widen [a,b) over the quote's own leading/trailing punctuation (whitespace-insensitive) if the page has it right there. */
const pkey = (s: string) => [...s.replace(/­/g, "").normalize("NFKC").toLowerCase()]
  .map((c) => QUOTES[c] ?? c).filter((c) => !/^[\s\p{C}]$/u.test(c) && c !== HOLE).join("");
function widen(raw: string, a: number, b: number, exact: string): [number, number] {
  const tk = pkey(exact.match(/[^\p{L}\p{N}]+$/u)?.[0] ?? "");
  if (tk) {
    let k = b, got = "";
    while (k < raw.length && got.length < tk.length) {
      if (/\s/.test(raw[k])) { k++; continue; }
      got += pkey(raw[k]);
      if (!tk.startsWith(got)) break;
      k++;
    }
    if (got === tk) b = k;
  }
  const lk = pkey(exact.match(/^[^\p{L}\p{N}]+/u)?.[0] ?? "");
  if (lk) {
    let k = a, got = "";
    while (k > 0 && got.length < lk.length) {
      if (/\s/.test(raw[k - 1])) { k--; continue; }
      got = pkey(raw[k - 1]) + got;
      if (!lk.endsWith(got)) break;
      k--;
    }
    if (got === lk) a = k;
  }
  return [a, b];
}

/**
 * Resolve a quote. getPage(p) returns the page model for a 1-based page, or null if out of range.
 * Search order: hinted page, then +-3 pages (only for specific quotes), as in verify.py.
 */
export async function resolveQuote(
  getPage: (p: number) => Promise<PageModel | null>,
  quote: Quote,
  pageHint: number,
  occurrence?: number,
): Promise<Resolution> {
  const text = cleanQuote(quote.exact || "");
  const q = new Q(text);
  if (q.skel.length < MIN_SKEL) return res("not_found", "quote too short to anchor");
  const strict = q.skel.length < STRICT_BELOW ? strictKey(text) : null;
  const specific = q.skel.length >= MIN_OFFPAGE_SKEL && q.words >= MIN_OFFPAGE_WORDS;
  const parts = text.split(ELLIPSIS).filter((t) => t.trim()).map((t) => new Q(t));

  const finders: [string, (pt: PageModel) => [number, number][], boolean][] = [
    ["normalized", (pt) => pageMatches(pt, q.skel, strict, text), specific],
  ];
  if (parts.length >= 2) {
    if (parts.some((p) => p.skel.length < ELLIPSIS_PART_MIN || p.words < ELLIPSIS_PART_WORDS)) {
      finders.push(["ellipsis", () => [], false]);
    } else {
      finders.push(["ellipsis", (pt) => chains(pt, parts), parts.reduce((s, p) => s + p.skel.length, 0) >= MIN_OFFPAGE_SKEL]);
    }
  }
  for (const [label, find, spec] of finders) {
    const pages = [pageHint];
    if (spec) for (let d = 1; d <= NEARBY; d++) pages.push(pageHint - d, pageHint + d);
    // hinted page first; nearby pages together (several pages with a match -> ambiguous)
    const hint = await getPage(pageHint);
    if (hint) {
      const ms = find(hint);
      if (ms.length) return decide(hint, pageHint, pageHint, ms, label + "/page");
    }
    if (!spec) continue;
    const hits: [number, PageModel, [number, number][]][] = [];
    for (const p of pages.slice(1).sort((a, b) => a - b)) {
      const pt = await getPage(p);
      if (!pt) continue;
      const ms = find(pt);
      if (ms.length) hits.push([p, pt, ms]);
    }
    if (hits.length > 1) return res("ambiguous", `${label}/nearby: matches on pages ${hits.map((h) => h[0])}`,
      { candidates: hits.map(([p, , ms]) => ({ page: p, count: ms.length })) });
    if (hits.length === 1) return decide(hits[0][1], hits[0][0], pageHint, hits[0][2], label + "/nearby");
  }
  return res("not_found", "no normalized match on the hinted or nearby pages");

  function decide(pt: PageModel, p: number, hintP: number, ms: [number, number][], method: string): Resolution {
    let k: number;
    if (ms.length === 1) {
      if (occurrence !== undefined && occurrence !== 1) return res("ambiguous", `${method}: occurrence ${occurrence} requested but page ${p} has 1 match`);
      k = 0;
    } else if (occurrence !== undefined) {
      if (occurrence < 1 || occurrence > ms.length) return res("ambiguous", `${method}: occurrence ${occurrence} out of range (page ${p} has ${ms.length})`);
      k = occurrence - 1;
    } else {
      const t = tieBreak(pt, ms, quote);
      if (t === null) return res("ambiguous", `${method}: ${ms.length} matches on page ${p}; pass occurrence or prefix/suffix`, { candidates: [{ page: p, count: ms.length }] });
      k = t;
    }
    const [i, j] = ms[k];
    const [a, b] = widen(pt.raw, pt.sk.map[i], pt.sk.map[j - 1] + 1, text);
    return res(p === hintP ? "ok" : "corrected", ms.length === 1 ? `${method}: unique match` : `${method}: occurrence ${k + 1} of ${ms.length}`,
      { page: p, occurrence: k + 1, start: a, end: b, method, ...(p !== hintP ? { corrected_from: hintP } : {}) });
  }
}

/** Build {exact, prefix, suffix} from a selection [start,end) in page text (32-char context, whitespace collapsed). */
export function quoteFromSelection(raw: string, start: number, end: number): Quote {
  const ws = (s: string) => s.replace(/\s+/g, " ");
  return {
    exact: ws(raw.slice(start, end)).trim(),
    prefix: ws(raw.slice(Math.max(0, start - 48), start)).slice(-32),
    suffix: ws(raw.slice(end, end + 48)).slice(0, 32),
  };
}
