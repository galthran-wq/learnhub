"""Bare page references in the tutor's answer ("p. 12", "pp. 25–28", "page 12") become lh:// links.

The prompt asks the model to link every page reference itself; this catches what slips through. Text inside code,
math and existing Markdown links is left alone. A range links to its first page.
"""

from __future__ import annotations

import re

# code fences, inline code, math, Markdown links/images and bare URLs: never touched
_PROTECTED = re.compile(
    r"```[\s\S]*?(?:```|$)|`[^`\n]*`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|!?\[[^\]\n]*\]\([^)\n]*\)|<[^>\n]*>|\b\w+://\S+"
)
_REF = re.compile(
    r"(?<![\w\[/.#=-])(?:(?P<abbr>pp?\.)\s?|(?P<word>[Pp]ages?)\s)"
    r"(?P<a>\d{1,5})(?:\s?(?:–|—|-|to)\s?(?P<b>\d{1,5}))?(?![\w\]%]|\.\d)"
)


_NAMED = re.compile(
    r"(?<![\w\[/.#=-])(?P<kind>Figures?|Fig\.|Tables?|Chapters?|Ch\.)\s?(?P<num>\d{1,3}(?:[-.]\d{1,3})?)(?![\w\]-])"
)
_CAPTION = re.compile(r"^\s*(?P<kind>Figure|Table)\s+(?P<num>\d{1,3}(?:[-.]\d{1,3})?)\.\s+(?P<rest>\S.*)$", re.M)
_CHAPTER = re.compile(r"^\s*Chapter\s+(?P<num>\d{1,3})\b", re.I)


def ref_key(kind: str, num: str) -> str:
    k = kind.lower().rstrip("s.")
    return {"fig": "figure", "ch": "chapter"}.get(k, k) + " " + num


def named_index(page_texts, toc: list[dict]) -> dict[str, tuple[int, str | None]]:
    """{"figure 1-1": (page, its caption's first words), "table 3-2": …, "chapter 4": (page, None)} from the
    book's captions (a line "Figure 1-1. …") and its table of contents. `page_texts` yields (page, text)."""
    out: dict[str, tuple[int, str | None]] = {}
    for e in toc or []:
        m = _CHAPTER.match(str(e.get("title") or ""))
        if m and isinstance(e.get("page"), int):
            out.setdefault(f"chapter {m['num']}", (e["page"], None))
    for page, text in page_texts:
        for m in _CAPTION.finditer(text or ""):
            words = f"{m['kind']} {m['num']}. {m['rest']}".split()[:8]
            out.setdefault(ref_key(m["kind"], m["num"]), (page, " ".join(words)))
    return out


def link_named(text: str, source: str, index: dict, offsets: list[int] | None = None) -> tuple[str, list[int]]:
    """Plain "Figure 1-1", "Table 3-2", "Chapter 4" in the answer become lh:// links to the caption or the chapter's
    first page (`named_index`), like link_pages does for "p. 12"."""
    from urllib.parse import quote

    offsets = list(offsets or [])
    if not text or not source or not index:
        return text, offsets
    out: list[str] = []
    shifts: list[tuple[int, int]] = []
    pos = 0

    def plain(seg: str, base: int) -> None:
        last = 0
        for m in _NAMED.finditer(seg):
            hit = index.get(ref_key(m["kind"], m["num"]))
            if hit is None:
                continue
            page, q = hit
            url = f"lh://source/{source}?page={page}" + (f"&q={quote(q, safe='')}" if q else "")
            label = m.group(0)
            link = f"[{label}]({url})"
            out.append(seg[last : m.start()])
            out.append(link)
            shifts.append((base + m.end(), len(link) - len(label)))
            last = m.end()
        out.append(seg[last:])

    for m in _PROTECTED.finditer(text):
        plain(text[pos : m.start()], pos)
        out.append(m.group(0))
        pos = m.end()
    plain(text[pos:], pos)
    if shifts:
        offsets = [o + sum(d for end, d in shifts if end <= o) for o in offsets]
    return "".join(out), offsets


def link_pages(text: str, source: str, pages: int, offsets: list[int] | None = None) -> tuple[str, list[int]]:
    """Return the text with bare page references linked to `source`, and `offsets` moved along with the text."""
    offsets = list(offsets or [])
    if not text or not source or not pages:
        return text, offsets
    out: list[str] = []
    shifts: list[tuple[int, int]] = []  # (old end of a replaced span, chars added)
    pos = 0

    def plain(seg: str, base: int) -> None:
        last = 0
        for m in _REF.finditer(seg):
            first = int(m["a"])
            if not 1 <= first <= pages or (m["b"] and not first <= int(m["b"]) <= pages):
                continue
            label = m.group(0)
            link = f"[{label}](lh://source/{source}?page={first})"
            out.append(seg[last : m.start()])
            out.append(link)
            shifts.append((base + m.end(), len(link) - len(label)))
            last = m.end()
        out.append(seg[last:])

    for m in _PROTECTED.finditer(text):
        plain(text[pos : m.start()], pos)
        out.append(m.group(0))
        pos = m.end()
    plain(text[pos:], pos)
    new = "".join(out)
    if shifts:
        offsets = [o + sum(d for end, d in shifts if end <= o) for o in offsets]
    return new, offsets


_SOURCE_LINK = re.compile(r"(\[[^\]\n]*\]\()lh://source/([a-z0-9][a-z0-9-]{0,62})\?([^)\s]*)(\))")


async def check_link_quotes(text: str, verify, offsets: list[int] | None = None) -> tuple[str, list[int], dict]:
    """Every `lh://source/<id>?page=N&q=<phrase>` link in the answer, checked against the book with the quote
    verification highlights use: `verify(source, phrase, page) -> {status, page, quote}` (quotes.verify_quote).
    A phrase found on another page moves the link there, a near match takes the page's own words, and a phrase
    that isn't in the book is dropped (the link keeps its page), so a click never searches for an invented quote.
    Returns the text, the moved `offsets` and counts {checked, moved, corrected, dropped}."""
    from urllib.parse import parse_qs, quote, urlencode

    offsets = list(offsets or [])
    stats = {"checked": 0, "moved": 0, "corrected": 0, "dropped": 0}
    out, shifts, pos = [], [], 0
    for m in _SOURCE_LINK.finditer(text):
        qs = parse_qs(m.group(3), keep_blank_values=True)
        phrase = (qs.get("q") or [""])[0]
        try:
            page = int((qs.get("page") or ["0"])[0])
        except ValueError:
            page = 0
        if not phrase.strip():
            continue
        stats["checked"] += 1
        try:
            r = await verify(m.group(2), phrase, page or None)
        except Exception:
            continue
        status, found = r.get("status"), r.get("page")
        if status in ("ok", "ambiguous", "corrected") and found:
            changed = False
            if found != page:
                qs["page"] = [str(found)]
                stats["moved"] += 1
                changed = True
            if status == "corrected" and r.get("quote") and r["quote"] != phrase:
                qs["q"] = [r["quote"]]
                stats["corrected"] += 1
                changed = True
            if not changed:
                continue
        else:
            qs.pop("q", None)
            stats["dropped"] += 1
            if not page:
                continue
        query = urlencode({k: v[0] for k, v in qs.items()}, quote_via=quote, safe="")
        new = f"{m.group(1)}lh://source/{m.group(2)}?{query}{m.group(4)}"
        out.append(text[pos : m.start()])
        out.append(new)
        shifts.append((m.end(), len(new) - (m.end() - m.start())))
        pos = m.end()
    if not shifts:
        return text, offsets, stats
    out.append(text[pos:])
    offsets = [o + sum(d for end, d in shifts if end <= o) for o in offsets]
    return "".join(out), offsets, stats
