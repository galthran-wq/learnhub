"""Generate labelled AI-style quote cases for spike S3.

Usage: python -I gen_cases.py BOOKS_DIR OUT.jsonl [--seed N]
  BOOKS_DIR contains <name>/book.pdf for the five books in books.json.

Quotes are taken from two extraction engines, simulating an LLM that was shown
page text and then wrote a quote:
  - "mupdf":     page.get_text("words")  (what our canonical text is built from)
  - "pdftotext": poppler `pdftotext -bbox-layout` words (a different engine,
                 i.e. realistic drift in spacing, ligatures, ordering, math)
Ground truth is GEOMETRIC: the page plus the bounding boxes of the source
words. This keeps the labels independent of verify.py's text model.

Each case: {id, book, category, engine, quote, page_hint, occurrence,
            expect: match|refuse|ambiguous|match_or_refuse,
            truth: {page, boxes} | None, truth2 (page-break continuation) | None}
"""
import argparse
import html
import json
import os
import random
import re
import subprocess
import sys
import unicodedata

import pymupdf

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from extract import PUA_TABLES  # noqa: E402  (the LLM sees PUA-decoded canonical text)

BOOKS = ["sicp", "thinkpython", "mcs", "attention", "openstax-calc1"]
LIGS = {"ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st"}
MATHY = set("=+−<>≤≥∑∫√^∈→×·≠∀∃∞πθαβλ∂∆Δ⇒⇔∧∨¬⊆∪∩|/")
SYN = {"use": "employ", "uses": "employs", "show": "demonstrate", "shows": "demonstrates",
       "simple": "basic", "important": "crucial", "large": "big", "small": "little",
       "example": "instance", "different": "distinct", "method": "approach", "often": "frequently",
       "because": "since", "begin": "start", "means": "implies", "find": "discover",
       "number": "quantity", "called": "named", "first": "initial", "each": "every",
       "many": "numerous", "can": "may", "get": "obtain", "make": "create", "need": "require",
       "value": "amount", "values": "amounts", "function": "routine", "procedure": "routine",
       "general": "broad", "problem": "issue", "result": "outcome", "way": "manner",
       "this": "that", "these": "those", "also": "additionally", "the": "a"}
FAKE = [
    "The recursive procedure computes the answer by repeatedly halving the interval until it converges.",
    "In practice, most programmers prefer iteration because it avoids the overhead of the stack.",
    "This theorem was first proved by Euler in a letter to Goldbach in 1742.",
    "Notice that the derivative of a constant function is always equal to one.",
    "We will return to this example when we discuss object-oriented design in Chapter 12.",
    "The attention weights are normalized with a sigmoid so that they sum to one.",
    "A dictionary in Python preserves the order in which keys were deleted.",
    "Every bipartite graph with an odd cycle has chromatic number two.",
    "The limit of the sequence exists only when the function is differentiable everywhere.",
    "Our model was trained for twelve days on a single GPU with a batch size of 32.",
    "To evaluate a combination, the interpreter first applies the operator to itself.",
    "Integration by parts is simply the chain rule written backwards for quotients.",
    "Strings in Python are mutable, so you can change a character in place.",
    "The pigeonhole principle states that every function between finite sets is injective.",
    "Streams allow us to model state without ever computing any element of the sequence.",
]


def skel(s):
    return "".join(c for c in unicodedata.normalize("NFKC", s).casefold() if c.isalnum())


def lig_expand(s):
    return "".join(LIGS.get(c, c) for c in s)


# ------------------------------------------------------------------ sources
class Word:
    __slots__ = ("text", "box", "line", "block")

    def __init__(self, text, box, line, block):
        self.text, self.box, self.line, self.block = text, box, line, block


def mupdf_words(page, book):
    table = PUA_TABLES["LinLibertine"] if book == "sicp" else {}
    out = []
    for x0, y0, x1, y1, w, b, l, _ in page.get_text("words"):
        dec = []
        for c in w:
            o = ord(c)
            if 0xE000 <= o <= 0xF8FF or c == "�":
                if o not in table:
                    dec = None
                    break
                dec.append(table[o])
            else:
                dec.append(c)
        if dec is None:
            out.append(Word("\ufdd0", (x0, y0, x1, y1), (b, l), b))  # undecodable: never sampled
            continue
        out.append(Word("".join(dec), (x0, y0, x1, y1), (b, l), b))
    return out


_PT_CACHE = {}


def pdftotext_words(path, pno):
    key = (path, pno)
    if key in _PT_CACHE:
        return _PT_CACHE[key]
    x = subprocess.run(["pdftotext", "-q", "-f", str(pno + 1), "-l", str(pno + 1), "-bbox-layout", path, "-"],
                       capture_output=True, text=True, check=False).stdout
    out = []
    bi = li = 0
    for m in re.finditer(r"<block |<line |<word xMin=\"([\d.]+)\" yMin=\"([\d.]+)\" xMax=\"([\d.]+)\" yMax=\"([\d.]+)\">(.*?)</word>", x):
        if m.group(0).startswith("<block"):
            bi += 1
        elif m.group(0).startswith("<line"):
            li += 1
        else:
            out.append(Word(html.unescape(m.group(5)), tuple(float(m.group(k)) for k in range(1, 5)), (bi, li), bi))
    _PT_CACHE[key] = out
    return out


# ------------------------------------------------------------------ helpers
def join_words(ws, sep=" ", line_sep=" "):
    s = ""
    for k, w in enumerate(ws):
        if k:
            s += line_sep if ws[k - 1].line != w.line else sep
        s += w.text
    return s


def runs(words, n, same_block=True, cross_line=None):
    """All windows of n consecutive words (in reading order), optionally in one block,
    optionally required to cross (True) / not cross (False) a line break."""
    out = []
    for i in range(len(words) - n + 1):
        ws = words[i:i + n]
        if any(w.text == "\ufdd0" for w in ws):
            continue
        if same_block and ws[0].block != ws[-1].block:
            continue
        crosses = len({w.line for w in ws}) > 1
        if cross_line is not None and crosses != cross_line:
            continue
        out.append(ws)
    return out


def boxes(ws):
    return [[round(v, 2) for v in w.box] for w in ws]


class Book:
    def __init__(self, name, path):
        self.name, self.path = name, path
        self.doc = pymupdf.open(path)
        self.words = [mupdf_words(p, name) for p in self.doc]
        self.page_skels = [skel(" ".join(w.text for w in ws)) for ws in self.words]
        self.doc_skel = "\x00".join(self.page_skels)
        self.good_pages = [i for i, ws in enumerate(self.words) if len(ws) >= 150] or \
            [i for i, ws in enumerate(self.words) if len(ws) >= 60]

    def unique(self, quote):
        s = skel(quote)
        return len(s) >= 15 and self.doc_skel.count(s) == 1

    def page_words(self, pno, engine):
        return self.words[pno] if engine == "mupdf" else pdftotext_words(self.path, pno)


# ------------------------------------------------------------------ generator
class Gen:
    def __init__(self, books, seed):
        self.books = books
        self.rng = random.Random(seed)
        self.cases = []

    def add(self, book, category, engine, quote, page, ws, expect="match", hint=None, occurrence=None, truth2=None):
        self.cases.append({
            "id": f"{book.name}-{category}-{len(self.cases):03d}", "book": book.name, "category": category,
            "engine": engine, "quote": quote, "page_hint": (hint if hint is not None else page) + 1,
            "occurrence": occurrence, "expect": expect,
            "truth": {"page": page + 1, "boxes": boxes(ws)} if ws else None,
            "truth2": truth2})

    def pick(self, book, n_words, engine, pred=None, tries=400, same_block=True, cross_line=None, unique=True):
        """Random page + run satisfying pred; returns (page, words)."""
        for _ in range(tries):
            p = self.rng.choice(book.good_pages)
            ws = book.page_words(p, engine)
            n = self.rng.randint(*n_words) if isinstance(n_words, tuple) else n_words
            cands = runs(ws, n, same_block, cross_line)
            if pred:
                cands = [c for c in cands if pred(c)]
            if not cands:
                continue
            c = self.rng.choice(cands)
            if engine == "pdftotext" and not self.plausible_pt(book, p, c):
                continue
            if unique and not book.unique(join_words(c)):
                continue
            return p, c
        return None, None

    def plausible_pt(self, book, p, ws):
        """pdftotext drops undecodable glyphs silently ('After' -> 'Aer' in SICP); an
        LLM would not quote such mangled words, so skip spans whose words do not
        exist in the canonical (PyMuPDF, PUA-decoded) page text."""
        vocab = {skel(w.text) for w in book.words[p]}
        page_skel = skel(" ".join(w.text for w in book.words[p]))
        return all(skel(w.text) in vocab or skel(w.text) in page_skel for w in ws)

    def eng(self, k):
        return "mupdf" if k % 2 == 0 else "pdftotext"

    # ---- categories
    def exact(self, b, n):
        for k in range(n):
            p, ws = self.pick(b, (6, 18), "mupdf", cross_line=False if k % 2 else None)
            if ws:
                self.add(b, "exact", "mupdf", join_words(ws), p, ws)

    def exact_pt(self, b, n):
        for k in range(n):
            p, ws = self.pick(b, (6, 18), "pdftotext")
            if ws:
                self.add(b, "exact-pdftotext", "pdftotext", lig_expand(join_words(ws)), p, ws)

    def whitespace(self, b, n):
        for k in range(n):
            e = self.eng(k)
            p, ws = self.pick(b, (8, 18), e, cross_line=True)
            if not ws:
                continue
            q = ""
            for i, w in enumerate(ws):
                if i:
                    q += "\n" if ws[i - 1].line != w.line else self.rng.choice([" ", "  ", " \t", "\n", "   "])
                q += w.text
            self.add(b, "whitespace", e, lig_expand(q), p, ws)

    def quotes_dashes(self, b, n):
        has = lambda ws: any(re.search(r"[‘’“”'\"–—]|\w-\w", w.text) for w in ws)

        def mangle(s):
            s = s.replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"') if re.search("[‘’“”]", s) \
                else re.sub(r"\"(\w)", "“\\1", re.sub(r"(\w)\"", "\\1”", s)).replace("'", "’")
            s = s.replace("—", self.rng.choice(["--", " - ", "-"])).replace("–", "-")
            return re.sub(r"(\w)-(\w)", lambda m: m.group(1) + self.rng.choice(["‐", "–", "-"]) + m.group(2), s)
        for k in range(n):
            e = self.eng(k)
            p, ws = self.pick(b, (6, 16), e, pred=has)
            if ws:
                self.add(b, "quotes-dashes", e, lig_expand(mangle(join_words(ws))), p, ws)

    def ligature(self, b, n):
        has = lambda ws: any(re.search("ffi|ffl|ff|fi|fl|[ﬀ-ﬄ]", w.text) for w in ws)
        for k in range(n):
            e = self.eng(k)
            p, ws = self.pick(b, (5, 14), e, pred=has)
            if ws:
                self.add(b, "ligature", e, lig_expand(join_words(ws)), p, ws)

    def dehyphen(self, b, n):
        def has(ws):
            return any(ws[i].text.endswith("-") and ws[i].line != ws[i + 1].line and ws[i + 1].text[:1].islower()
                       and len(ws[i].text) > 2 for i in range(1, len(ws) - 2))

        def dehy(ws):
            out, i = [], 0
            while i < len(ws):
                w = ws[i].text
                if w.endswith("-") and i + 1 < len(ws) and ws[i].line != ws[i + 1].line and ws[i + 1].text[:1].islower():
                    out.append(w[:-1] + ws[i + 1].text)
                    i += 2
                else:
                    out.append(w)
                    i += 1
            return " ".join(out)
        for k in range(n):
            e = self.eng(k)
            p, ws = self.pick(b, (6, 16), e, pred=has, tries=1500)
            if ws:
                self.add(b, "dehyphenated", e, lig_expand(dehy(ws)), p, ws)

    def linebreak(self, b, n):
        for k in range(n):
            e = self.eng(k)
            p, ws = self.pick(b, (8, 20), e, cross_line=True)
            if ws:
                self.add(b, "line-break", e, lig_expand(join_words(ws)), p, ws)

    def wrong_hint(self, b, n, far):
        npg = len(b.doc)
        for k in range(n):
            e = self.eng(k)
            p, ws = self.pick(b, (8, 18), e)
            if not ws:
                continue
            if far:
                h = self.rng.choice([q for q in range(npg) if abs(q - p) > 10] or [0])
            else:
                h = min(max(p + self.rng.choice([-3, -2, -1, 1, 2, 3]), 0), npg - 1)
                if h == p:
                    h = p + 1 if p + 1 < npg else p - 1
            self.add(b, "wrong-hint-far" if far else "wrong-hint-near", e, lig_expand(join_words(ws)), p, ws, hint=h)

    def capital_punct(self, b, n):
        pred = lambda ws: ws[0].text[:1].islower() and re.search(r"[.,;:]$", ws[-1].text)
        for k in range(n):
            e = self.eng(k)
            p, ws = self.pick(b, (6, 16), e, pred=pred)
            if ws:
                q = join_words(ws)
                q = q[0].upper() + q[1:]
                q = q.rstrip(".,;:") + self.rng.choice(["", "", "."])
                self.add(b, "capital-punct", e, lig_expand(q), p, ws)

    def ellipsis(self, b, n):
        for k in range(n):
            e = self.eng(k)
            p, ws = self.pick(b, (18, 34), e)
            if not ws:
                continue
            h, t = self.rng.randint(4, 7), self.rng.randint(4, 7)
            mid = self.rng.choice([" ... ", " … ", " [...] ", "…"])
            q = join_words(ws[:h]) + mid + join_words(ws[-t:])
            self.add(b, "ellipsis", e, lig_expand(q), p, ws)

    def math(self, b, n):
        mathy = lambda ws: sum(any(c in MATHY for c in w.text) for w in ws) >= 2
        for k in range(n):
            e = self.eng(k)
            p, ws = self.pick(b, (5, 14), e, pred=mathy, tries=3000)
            if ws:
                self.add(b, "math", e, lig_expand(join_words(ws)), p, ws)

    def two_column(self, b, n):
        for k in range(n):
            e = self.eng(k)
            p, ws = self.pick(b, (8, 20), e, cross_line=bool(k % 3))
            if ws:
                self.add(b, "paper", e, lig_expand(join_words(ws)), p, ws)

    def short_phrases(self, b, n, with_occ):
        made = 0
        for _ in range(3000):
            if made >= n:
                break
            p = self.rng.choice(b.good_pages)
            ws = b.words[p]
            L = self.rng.choice([2, 2, 3])
            P = ".,;:!?()[]\"'“”‘’"
            # an occurrence = L consecutive words; inner words exactly equal (casefolded),
            # leading punctuation of the first / trailing punctuation of the last word ignored
            # (the same rule verify.py applies to short quotes via its strict key)
            def keyw(i):
                t = [w.text.casefold() for w in ws[i:i + L]]
                t[0] = t[0].lstrip(P)
                t[-1] = t[-1].rstrip(P)
                return tuple(t)
            idx = {}
            for i in range(len(ws) - L + 1):
                k0 = keyw(i)
                if not all(re.fullmatch(r"[^\W_]+", t) for t in k0):
                    continue
                idx.setdefault(k0, []).append(i)
            multi = [(k0, v) for k0, v in idx.items() if 2 <= len(v) <= 6 and 5 <= len(skel("".join(k0))) < 16]
            if not multi:
                continue
            k0, occs = self.rng.choice(multi)
            j = self.rng.randrange(len(occs))
            wsel = ws[occs[j]:occs[j] + L]
            q = " ".join(k0)
            if with_occ:
                self.add(b, "short-occurrence", "mupdf", q, p, wsel, occurrence=j + 1)
            else:
                self.add(b, "short-ambiguous", "mupdf", q, p, None, expect="ambiguous")
            made += 1

    def paraphrase(self, b, n):
        for k in range(n):
            e = self.eng(k)
            p, ws = self.pick(b, (9, 18), e)
            if not ws:
                continue
            toks = [w.text for w in ws]
            mode = k % 3
            if mode == 0:  # synonym swap
                ix = [i for i, t in enumerate(toks) if t.casefold() in SYN]
                if not ix:
                    mode = 1
                else:
                    i = self.rng.choice(ix)
                    s = SYN[toks[i].casefold()]
                    toks[i] = s.capitalize() if toks[i][:1].isupper() else s
            if mode == 1:  # drop a word in the middle
                del toks[self.rng.randrange(2, len(toks) - 2)]
            if mode == 2:  # reorder: swap the two halves around the middle
                m = len(toks) // 2
                toks = toks[m:] + toks[:m]
            q = lig_expand(" ".join(toks))
            if skel(q) == skel(join_words(ws)):
                continue
            self.add(b, "paraphrase", e, q, p, ws, expect="match_or_refuse")

    def fabricated(self, b, n):
        for k in range(n):
            p = self.rng.choice(b.good_pages)
            if k % 3 == 0:
                q = self.rng.choice(FAKE)
            else:  # real-looking: a real run with words swapped in from elsewhere in the book
                _, ws = self.pick(b, (9, 16), "mupdf", unique=False)
                if not ws:
                    continue
                toks = [w.text for w in ws]
                other = [w.text for w in b.words[self.rng.choice(b.good_pages)] if w.text.isalpha() and len(w.text) > 4]
                for i in self.rng.sample(range(1, len(toks) - 1), 2):
                    toks[i] = self.rng.choice(other)
                q = lig_expand(" ".join(toks))
            if skel(q) in b.doc_skel:
                continue
            self.add(b, "fabricated", "mupdf", q, p, None, expect="refuse")

    def page_break(self, b, n):
        made = 0
        for _ in range(4000):
            if made >= n:
                break
            p = self.rng.choice(b.good_pages)
            if p + 1 >= len(b.doc):
                continue
            A, B = b.words[p], b.words[p + 1]
            if not A or not B:
                continue

            def lines(ws):
                d = {}
                for w in ws:
                    d.setdefault(w.line, []).append(w)
                # prose lines only (index pages, figure labels and formulas are not running text)
                return [v for v in d.values() if len(v) >= 6 and all(x.text != "\ufdd0" for x in v)
                        and sum(x.text.strip(".,;:()").isalpha() for x in v) >= 0.8 * len(v)]
            def running(v, q):  # running header/footer: same line text on a nearby page
                t = skel(" ".join(w.text for w in v))
                return any(t in b.page_skels[r] for r in (q - 2, q - 1, q + 1, q + 2)
                           if 0 <= r < len(b.doc) and r not in (p, p + 1))
            la = [v for v in lines(A) if not running(v, p)]
            lb = [v for v in lines(B) if not running(v, p + 1)]
            if not la or not lb:
                continue
            last = max(la, key=lambda v: v[0].box[3])   # lowest full line on page p
            first = min(lb, key=lambda v: v[0].box[1])  # highest full line on page p+1
            # body text continues: no sentence end, next line starts lowercase
            if re.search(r"[.:!?]$", last[-1].text) or not first[0].text[:1].islower():
                continue
            if last[-1].text.endswith("-"):
                continue
            h = self.rng.randint(4, 7)
            t = self.rng.randint(4, 7)
            wa, wb = last[-h:], first[:t]
            q = lig_expand(join_words(wa) + " " + join_words(wb))
            if not b.unique(q) and skel(q) in b.doc_skel:
                continue
            self.add(b, "page-break", "mupdf", q, p, wa, truth2={"page": p + 2, "boxes": boxes(wb)})
            made += 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("books_dir")
    ap.add_argument("out")
    ap.add_argument("--seed", type=int, default=3)
    a = ap.parse_args()
    books = {n: Book(n, os.path.join(a.books_dir, n, "book.pdf")) for n in BOOKS}
    g = Gen(books, a.seed)
    for name, b in books.items():
        g.exact(b, 5); g.exact_pt(b, 4); g.whitespace(b, 3); g.quotes_dashes(b, 3); g.ligature(b, 3)
        g.dehyphen(b, 3); g.linebreak(b, 3); g.wrong_hint(b, 5, far=False); g.wrong_hint(b, 3, far=True)
        g.capital_punct(b, 3); g.ellipsis(b, 3)
        g.short_phrases(b, 4, with_occ=False); g.short_phrases(b, 4, with_occ=True)
        g.paraphrase(b, 3); g.fabricated(b, 3); g.page_break(b, 3)
        if name in ("mcs", "openstax-calc1"):
            g.math(b, 10)
        if name == "attention":
            g.two_column(b, 10)
    with open(a.out, "w") as f:
        for c in g.cases:
            f.write(json.dumps(c, ensure_ascii=False) + "\n")
    from collections import Counter
    print(len(g.cases), "cases")
    for k, v in sorted(Counter(c["category"] for c in g.cases).items()):
        print(f"  {k:18s} {v}")


if __name__ == "__main__":
    main()
