"""Text for the voice: tutor Markdown -> speakable sentences, the spoken/shown split, and progress lines from tool
events (pure functions; no canned fillers: a spoken line always comes from real tool activity)."""

from __future__ import annotations

import re

_LINK = re.compile(r"\[([^\]]*)\]\((?:lh|https?)://[^)]*\)")
_BARE_URL = re.compile(r"(?:lh|https?)://\S+")
_MATH = re.compile(r"\$\$?([^$]+)\$\$?")
_MD = re.compile(r"(\*\*|__|\*|`+|^#{1,6}\s*|^>\s*|^\s*[-*+]\s+|^\s*\d+\.\s+)", re.M)
_SENT_END = re.compile(r"([.!?…:;])(\s+|$)|\n+")
_P = re.compile(r"\bpp?\.\s*(\d+)(?:\s*[–-]\s*(\d+))?")
_TEX = {r"\cdot": " times ", r"\times": " times ", r"\to": " to ", r"\in": " in ", r"\le": " at most ",
        r"\ge": " at least ", r"\neq": " not equal to ", r"\infty": " infinity ", r"\sum": " the sum of ",
        r"\int": " the integral of ", r"\frac": " fraction ", "^2": " squared", "^3": " cubed", "^": " to the ",
        "_": " sub ", "{": " ", "}": " ", "\\": " "}  # fmt: skip


def _math_words(m: re.Match) -> str:
    s = m.group(1)
    for k, v in _TEX.items():
        s = s.replace(k, v)
    return " ".join(s.split())


def speakable(text: str) -> str:
    """One chunk of tutor Markdown as plain speech: links keep their text, math in rough words, no markup."""
    t = _LINK.sub(lambda m: m.group(1), text)
    t = _BARE_URL.sub("", t)
    t = _MATH.sub(_math_words, t)
    t = _MD.sub("", t)
    t = _P.sub(lambda m: f"page {m.group(1)}" + (f" to {m.group(2)}" if m.group(2) else ""), t)
    t = t.replace("|", ", ")
    return re.sub(r"[ \t]+", " ", t)


_RULE = re.compile(r"^\s*(?:-{3,}|\*{3,}|_{3,})\s*$")  # a Markdown rule on its own line: the end of the spoken part


class SentenceBuffer:
    """Collects streamed Markdown and releases whole sentences (never inside an open link or math span).

    `pieces()` also gives each sentence's end as an offset into everything pushed so far (the turn's streamed text),
    which is how the worker tells the server how far the speech has got (sentence-gated tools)."""

    def __init__(self) -> None:
        self.buf = ""
        self.base = 0  # characters pushed before `buf`

    @property
    def received(self) -> int:
        return self.base + len(self.buf)

    def push(self, delta: str) -> list[str]:
        return [t for t, _ in self.pieces(delta)]

    def pieces(self, delta: str) -> list[tuple[str, int]]:
        """(speakable sentence, raw end offset) for each sentence completed by `delta`; a rule line comes back as
        ("---", end) so the caller can stop speaking there."""
        self.buf += delta
        out = []
        while True:
            cut = self._cut()
            if cut is None:
                break
            raw, self.buf = self.buf[:cut], self.buf[cut:]
            self.base += cut
            if _RULE.match(raw):
                out.append(("---", self.base))
                continue
            t = speakable(raw).strip()
            if t:
                out.append((t, self.base))
        return out

    def flush(self) -> list[str]:
        return [t for t, _ in self.flush_pieces()]

    def flush_pieces(self) -> list[tuple[str, int]]:
        rest, self.buf = self.buf, ""
        self.base += len(rest)
        if _RULE.match(rest):
            return [("---", self.base)]
        s = speakable(rest).strip()
        return [(s, self.base)] if s else []

    def _cut(self) -> int | None:
        for m in _SENT_END.finditer(self.buf):
            end = m.end()
            head = self.buf[:end]
            # not inside [text](url) or $math$
            if head.count("[") > head.count("]") or head.count("(") > head.count(")") or head.count("$") % 2:
                continue
            if m.group(1) == "." and re.search(r"\b(?:p|pp|e\.g|i\.e|cf|vs|Fig|Eq|No|ch)\.$", head.rstrip()):
                continue
            if m.group(1) and not m.group(2):  # punctuation at the very end: wait for what follows
                continue
            return end
        return None


class SpokenPart:
    """What of a voice answer is spoken (research note §3; the voice rework): the sentences before a `---` line, at
    most `max_sentences` of them. Everything after is shown in the chat, not spoken."""

    def __init__(self, max_sentences: int = 5) -> None:
        self.buf = SentenceBuffer()
        self.max = max_sentences
        self.n = 0
        self.closed: str | None = None  # why speech ended early: "rule" | "cap"

    @property
    def received(self) -> int:
        return self.buf.received

    def push(self, delta: str) -> list[tuple[str, int]]:
        return self._take(self.buf.pieces(delta))

    def flush(self) -> list[tuple[str, int]]:
        return self._take(self.buf.flush_pieces())

    def _take(self, pieces: list[tuple[str, int]]) -> list[tuple[str, int]]:
        out = []
        for t, end in pieces:
            if self.closed:
                break
            if t == "---":
                self.closed = "rule"
                break
            out.append((t, end))
            self.n += 1
            if self.n >= self.max:
                self.closed = "cap"
        return out


def _pages(a: dict) -> str:
    s, e = a.get("start") or a.get("page"), a.get("end")
    if s and e and e != s:
        return f"pages {s} to {e}"
    return f"page {s}" if s else "the book"


def progress_line(name: str, args: dict) -> str | None:
    """A short spoken line for a tutor tool call (progress narration while a turn is silent)."""
    a = args or {}
    lines = {
        "read_pages": f"I'm reading {_pages(a)}.",
        "outline": "I'm looking at the table of contents.",
        "search": f"Searching the book for {str(a.get('query') or 'that')[:40]}.",
        "view_page": f"Looking at {_pages(a)}.",
        "map_add": "Adding that to the map.",
        "map_add_mermaid": "Drawing the map.",
        "map_read": "Opening the map.",
        "create_note": "Writing a note.",
        "edit_note": "Updating the note.",
        "collection_upsert": "Adding the words to your list.",
        "bash": "Running a quick calculation.",
    }
    return lines.get(name)
