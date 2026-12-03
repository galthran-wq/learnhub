// Port of ../norm.py (keep in sync). Works on UTF-16 code units, which is
// what pdf.js strings and DOM Ranges index by. Returns the normalized string
// and, per output char, the source UTF-16 index.
const FOLD = {
  "\u2018": "'", "\u2019": "'", "\u201a": "'", "\u201b": "'", "\u2032": "'",
  "\u201c": '"', "\u201d": '"', "\u201e": '"', "\u2033": '"',
  "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2013": "-", "\u2014": "-",
  "\u2212": "-",
};
const DROP = new Set(["\u00ad", "\u200b", "\u200c", "\u200d", "\ufeff"]);
const LINEBREAKS = new Set(["\n", "\r", "\u2028", "\u2029"]);
const isSpace = (c) => /\s/u.test(c);
const isLower = (c) => c !== c.toUpperCase() && c === c.toLowerCase();
const isAlpha = (c) => /\p{L}/u.test(c);

export function normalizeWithMap(s, nospace = false) {
  const out = [];
  const idx = [];
  let pendingSpace = -1;
  let i = 0;
  const n = s.length;
  while (i < n) {
    const cp = s.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const step = ch.length;
    if (ch === "-" || FOLD[ch] === "-") {
      let j = i + step;
      let sawBreak = false;
      while (j < n && (isSpace(s[j]) || DROP.has(s[j]))) {
        sawBreak ||= LINEBREAKS.has(s[j]);
        j++;
      }
      if (sawBreak && j < n && isLower(s[j]) && i > 0 && isAlpha(s[i - 1])) {
        i = j;
        continue;
      }
    }
    if (DROP.has(ch)) { i += step; continue; }
    if (isSpace(ch)) {
      if (out.length && pendingSpace < 0) pendingSpace = i;
      i += step;
      continue;
    }
    let piece = FOLD[ch] ?? ch.normalize("NFKC");
    piece = [...piece].map((c) => FOLD[c] ?? c).join("");
    if (pendingSpace >= 0) {
      if (!nospace) { out.push(" "); idx.push(pendingSpace); }
      pendingSpace = -1;
    }
    for (const c of piece) {
      if (isSpace(c)) continue;
      for (let k = 0; k < c.length; k++) { out.push(c[k]); idx.push(i); }
    }
    i += step;
  }
  return [out.join(""), idx];
}

export const normalize = (s, nospace = false) => normalizeWithMap(s, nospace)[0];

// Find a normalized quote in raw page text: level "collapsed" then "nospace".
// Returns {level, start, end} as source UTF-16 indices [start, end) or null.
export function findQuote(pageText, exact) {
  for (const level of ["collapsed", "nospace"]) {
    const nospace = level === "nospace";
    const [norm, map] = normalizeWithMap(pageText, nospace);
    const q = normalize(exact, nospace);
    const at = norm.indexOf(q);
    if (at >= 0) {
      const last = map[at + q.length - 1];
      // extend end over the whole source code point
      const cp = pageText.codePointAt(last);
      return { level, start: map[at], end: last + String.fromCodePoint(cp).length };
    }
  }
  return null;
}
