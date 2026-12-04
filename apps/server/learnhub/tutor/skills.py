"""Teaching modes as skills (decision 0011, revised): Markdown files with a frontmatter `name` and `description`.

The app ships `learnhub/tutor/skills/*.md`; a project can add or override skills in `<project>/skills/<name>.md`.
The model sees every skill's description and loads one with `use_skill` (or the learner types `/<name>`). The active
skill's body is re-sent every turn until `end_skill` (or `walkthrough_end`). A skill with `scope: turn` in its
frontmatter is a playbook for one task (finding a passage, a diagram): it applies to the turn that loaded it only.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

BUILTIN = Path(__file__).parent / "skills"
_FRONT = re.compile(r"^---\n(.*?)\n---\n?(.*)$", re.S)


@dataclass
class Skill:
    name: str
    description: str
    body: str
    origin: str  # "app" or "project"
    once: bool = False  # `scope: turn`: active for the turn that loaded it only


def parse(text: str, fallback_name: str, origin: str) -> Skill:
    m = _FRONT.match(text)
    meta, body = {}, text
    if m:
        body = m.group(2)
        for line in m.group(1).splitlines():
            k, sep, v = line.partition(":")
            if sep:
                meta[k.strip()] = v.strip().strip('"')
    once = meta.get("scope", "").lower() == "turn"
    return Skill(meta.get("name") or fallback_name, meta.get("description", ""), body.strip(), origin, once)


def load_skills(project_root: Path | None = None) -> dict[str, Skill]:
    out: dict[str, Skill] = {}
    dirs = [(BUILTIN, "app")]
    if project_root is not None:
        dirs.append((project_root / "skills", "project"))
    for d, origin in dirs:
        if not d.is_dir():
            continue
        for f in sorted(d.glob("*.md")):
            try:
                s = parse(f.read_text(encoding="utf-8"), f.stem, origin)
            except OSError:
                continue
            out[s.name] = s
    return out


def slash_command(text: str, skills: dict[str, Skill]) -> str | None:
    """`/walkthrough …` -> "walkthrough" when such a skill exists."""
    m = re.match(r"^\s*/([a-z0-9][a-z0-9-]*)\b", text)
    return m.group(1) if m and m.group(1) in skills else None
