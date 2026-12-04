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
