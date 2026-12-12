"""The cells of a marimo notebook file (`notebooks/<slug>.py`), read and edited without marimo itself.

marimo's file format: a header (`import marimo`, `app = marimo.App(…)`), then one top-level block per cell, in
notebook order, then the `if __name__ == "__main__":` guard. A cell is
- `@app.cell` (or `@app.cell(hide_code=True)`) on `def _(<refs>): <code> return (<defs>,)`: its code is the body
  without the final `return`, dedented;
- `with app.setup:` (the setup cell, always first): its body;
- `@app.function` / `@app.class_definition` on a top-level def / class: the def or class itself.

Cells are numbered from 0 in file order, the same order (and the same code, `md5(code)` = `code_hash`) as the cells
of the session json, so stored outputs can be matched to the code (and found stale when it changed). marimo works
out a cell's dependencies from its code, not from the function's signature, so the signature and return written
here are only a tidy approximation (marimo rewrites them when the notebook is saved in the editor).
"""

from __future__ import annotations

import ast
import builtins
import hashlib
import io
import re
import textwrap
import tokenize
from dataclasses import dataclass

BUILTINS = set(dir(builtins))


class NotebookFormatError(ValueError):
    pass


@dataclass
class Cell:
    index: int
    kind: str  # cell | setup | function | class
    code: str
    start: int  # first line (0-based, decorators included)
    end: int  # last line (0-based, inclusive)
    name: str | None = None  # the function's name when it isn't `_`
    hidden: bool = False  # hide_code=True

    @property
    def code_hash(self) -> str:
        return hashlib.md5(self.code.encode("utf-8")).hexdigest()


# ------------------------------------------------------------------------------------------------ parsing
def _decorator_attr(node) -> tuple[str | None, bool]:
    """`@app.cell` / `@app.cell(hide_code=True)` -> ("cell", hidden)."""
    for d in node.decorator_list:
        call = d if isinstance(d, ast.Call) else None
        f = call.func if call else d
        if isinstance(f, ast.Attribute) and isinstance(f.value, ast.Name) and f.value.id == "app":
            hidden = any(k.arg == "hide_code" and isinstance(k.value, ast.Constant) and k.value.value is True
                         for k in (call.keywords if call else []))  # fmt: skip
            return f.attr, hidden
    return None, False


def _is_setup(node) -> bool:
    if not isinstance(node, ast.With) or not node.items:
        return False
    e = node.items[0].context_expr
    e = e.func if isinstance(e, ast.Call) else e
    return isinstance(e, ast.Attribute) and e.attr == "setup" and isinstance(e.value, ast.Name) and e.value.id == "app"


def _protected_lines(text: str) -> list[bool]:
    """Lines inside a multiline string (after its first line): their indentation is content."""
    lines = text.split("\n")
    out = [False] * len(lines)
    try:
        toks = list(tokenize.generate_tokens(io.StringIO(text).readline))
    except (tokenize.TokenError, SyntaxError):
        return out
    fstart = None
    for t in toks:
        if t.type == tokenize.STRING and "\n" in t.string:
            for i in range(t.start[0], t.end[0]):
                if i < len(out):
                    out[i] = True
        elif t.type == getattr(tokenize, "FSTRING_START", -1):
            fstart = t.start[0]
        elif t.type == getattr(tokenize, "FSTRING_END", -1) and fstart is not None:
            for i in range(fstart, t.end[0]):
                if i < len(out):
                    out[i] = True
            fstart = None
    return out


def dedent(text: str) -> str:
    """marimo's dedent: the code's common indentation off every line; a multiline string whose lines are indented
    less than the code is left as it is."""
    lines = text.split("\n")
    prot = _protected_lines(text)
    widths = [len(ln) - len(ln.lstrip()) for i, ln in enumerate(lines) if ln.strip() and not prot[i]]
    shift = min(widths) if widths else 0
    if shift == 0:
        return text
    keep = [False] * len(lines)
    i = 0
    while i < len(lines):  # under-indented string blocks keep their whitespace
        if not prot[i]:
            i += 1
            continue
        j, low = i, None
        while j < len(lines) and prot[j]:
            if lines[j].strip():
                w = len(lines[j]) - len(lines[j].lstrip())
                low = w if low is None else min(low, w)
            j += 1
        if low is not None and low < shift:
            for k in range(i, j):
                keep[k] = True
        i = j

    def strip(ln: str) -> str:
        n = 0
        while n < shift and n < len(ln) and ln[n] in " \t":
            n += 1
        return ln[n:]

    return "\n".join(ln if keep[i] else strip(ln) for i, ln in enumerate(lines))


def _signature_end(lines: list[str], node) -> int:
    """The line (0-based) where a def's signature ends (its `:`)."""
    first_body = node.body[0].lineno - 1
    if first_body == node.lineno - 1:
        return node.lineno - 1  # `def _(): return`
    depth = 0
    for i in range(node.lineno - 1, first_body):
        for ch in re.sub(r"#.*$", "", lines[i]):
            depth += ch in "([{"
            depth -= ch in ")]}"
        if depth <= 0 and re.sub(r"#.*$", "", lines[i]).rstrip().endswith(":"):
            return i
    return first_body - 1


def _trim(block: list[str]) -> str:
    while block and not block[0].strip():
        block = block[1:]
    while block and not block[-1].strip():
        block = block[:-1]
    return dedent("\n".join(block))


def parse(src: str) -> list[Cell]:
    """The cells of a notebook file, in order. Raises NotebookFormatError when the file isn't valid Python or has
    no `app = marimo.App(…)`."""
    try:
        tree = ast.parse(src)
    except SyntaxError as e:
        raise NotebookFormatError(f"the file is not valid Python: line {e.lineno}: {e.msg}") from e
    if not any(isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "app" for t in n.targets)
               for n in tree.body):  # fmt: skip
        raise NotebookFormatError("not a marimo notebook: no `app = marimo.App(…)`")
    lines = src.split("\n")
    cells: list[Cell] = []
    for node in tree.body:
        start = min([node.lineno] + [d.lineno for d in getattr(node, "decorator_list", [])]) - 1
        end = (node.end_lineno or node.lineno) - 1
        if _is_setup(node):
            body = lines[node.lineno : end + 1]
            code = _trim(body).removesuffix("\npass")
            cells.append(Cell(len(cells), "setup", "" if code.strip() == "pass" else code, start, end))
            continue
        if not isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
            continue
        attr, hidden = _decorator_attr(node)
        if attr == "cell" and not isinstance(node, ast.ClassDef):
            sig = _signature_end(lines, node)
            last = node.body[-1]
            if isinstance(last, ast.Return):
                stop = last.lineno - 2  # the line before the return
                body = lines[sig + 1 : stop + 1] if sig + 1 <= stop else []
            else:
                body = lines[sig + 1 : end + 1]
            name = node.name if node.name != "_" else None
            cells.append(Cell(len(cells), "cell", _trim(body), start, end, name, hidden))
        elif attr in ("function", "class_definition"):
            deco_end = max(d.end_lineno or d.lineno for d in node.decorator_list)
            code = _trim(lines[deco_end : end + 1])
            kind = "function" if attr == "function" else "class"
            cells.append(Cell(len(cells), kind, code, start, end, node.name, hidden))
    return cells


# ------------------------------------------------------------------------------------------------ writing
def defs_refs(code: str) -> tuple[set[str], set[str]]:
    """Names a cell's code defines at its top level, and the names it reads that it doesn't define."""
    tree = ast.parse(code)
    defs: set[str] = set()

    def bind(t) -> None:
        if isinstance(t, ast.Name):
            defs.add(t.id)
        elif isinstance(t, ast.Tuple | ast.List):
            for e in t.elts:
                bind(e)
        elif isinstance(t, ast.Starred):
            bind(t.value)

    def visit(stmts) -> None:
        for s in stmts:
            if isinstance(s, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
                defs.add(s.name)
                continue
            if isinstance(s, ast.Assign):
                for t in s.targets:
                    bind(t)
            elif isinstance(s, ast.AnnAssign | ast.AugAssign):
                bind(s.target)
            elif isinstance(s, ast.Import | ast.ImportFrom):
                for a in s.names:
                    if a.name != "*":
                        defs.add(a.asname or a.name.split(".")[0])
            elif isinstance(s, ast.For | ast.AsyncFor):
                bind(s.target)
            elif isinstance(s, ast.With | ast.AsyncWith):
                for it in s.items:
                    if it.optional_vars is not None:
                        bind(it.optional_vars)
            elif isinstance(s, ast.Try):
                for h in s.handlers:
                    if h.name:
                        defs.add(h.name)
            for field in ("body", "orelse", "finalbody"):
                visit(getattr(s, field, None) or [])
            for h in getattr(s, "handlers", None) or []:
                visit(h.body)
            for c in getattr(s, "cases", None) or []:
                visit(c.body)

    visit(tree.body)
    for n in ast.walk(tree):
        if isinstance(n, ast.NamedExpr) and isinstance(n.target, ast.Name):
            defs.add(n.target.id)
    loads = {n.id for n in ast.walk(tree) if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load)}
    return defs, loads - defs - BUILTINS


def check_code(code: str) -> None:
    """A cell's code must parse (a cell can't hold half a statement)."""
    try:
        ast.parse(code)
    except SyntaxError as e:
        raise NotebookFormatError(f"the cell's code is not valid Python: line {e.lineno}: {e.msg}") from e
    if re.search(r"^\s*@app\.|^\s*app\s*=\s*marimo\.App", code, re.M):
        raise NotebookFormatError("pass the cell's code only (its body), not `@app.cell` / `def _(…)` around it")


def render_cell(code: str, others: set[str], hidden: bool = False) -> str:
    """`@app.cell` + `def _(<refs defined by other cells>):` + the code + `return (<public defs>,)`."""
    code = dedent(code.strip("\n")).rstrip()
    check_code(code)
    defs, refs = defs_refs(code) if code.strip() else (set(), set())
    args = sorted(refs & others)
    outs = sorted(d for d in defs if not d.startswith("_"))
    head = "@app.cell(hide_code=True)" if hidden else "@app.cell"
    sig = f"def _({', '.join(args)}):"
    body = textwrap.indent(code, "    ", lambda ln: True) if code.strip() else ""
    ret = "    return" if not outs else f"    return ({', '.join(outs)},)" if len(outs) == 1 else \
        f"    return ({', '.join(outs)})"  # fmt: skip
    body = "\n".join(ln.rstrip() if not ln.strip() else ln for ln in body.split("\n")) if body else ""
    return "\n".join(x for x in (head, sig, body, ret) if x != "")


def _defs_of(cells: list[Cell], skip: set[int]) -> set[str]:
    out: set[str] = set()
    for c in cells:
        if c.index in skip or not c.code.strip():
            continue
        try:
            out |= defs_refs(c.code)[0]
        except SyntaxError:
            continue
    return out


@dataclass
class CellEditSpec:
    op: str  # replace | insert_after | delete
    cell: int  # the cell's index before the edits (insert_after: -1 = at the top)
    code: str | None = None
    hidden: bool | None = None


def apply_edits(src: str, edits: list[CellEditSpec]) -> tuple[str, list[str]]:
    """Targeted edits on the cells of a notebook file. Indices refer to the notebook as it was before the edits;
    everything outside the edited cells is kept byte for byte. Returns (new source, one line per edit)."""
    cells = parse(src)
    n = len(cells)
    seen: set[tuple[str, int]] = set()
    for e in edits:
        if e.op not in ("replace", "insert_after", "delete"):
            raise NotebookFormatError(f"unknown op {e.op!r}: replace, insert_after or delete")
        lo = -1 if e.op == "insert_after" else 0
        if not lo <= e.cell < n:
            raise NotebookFormatError(f"no cell {e.cell} (the notebook has cells 0-{n - 1})")
        if e.op != "insert_after":
            if ("x", e.cell) in seen:
                raise NotebookFormatError(f"cell {e.cell} is edited twice")
            seen.add(("x", e.cell))
            if cells[e.cell].kind != "cell" and e.op == "replace":
                raise NotebookFormatError(f"cell {e.cell} is a {cells[e.cell].kind} cell: rewrite the whole file to "
                                          "change it")  # fmt: skip
        if e.op != "delete" and e.code is None:
            raise NotebookFormatError(f"{e.op} needs `code`")
    lines = src.split("\n")
    replaced = {e.cell for e in edits if e.op in ("replace", "delete")}
    others = _defs_of(cells, replaced)
    for e in edits:  # what the new cells define counts too (a new cell reads a replaced cell's names)
        if e.op != "delete" and e.code and e.code.strip():
            check_code(dedent(e.code.strip("\n")))
            others |= defs_refs(dedent(e.code.strip("\n")))[0]
    notes: list[str] = []
    # bottom up, so earlier line numbers stay valid; inserts after a cell come after its own replacement
    for idx in sorted({e.cell for e in edits}, reverse=True):
        mine = [e for e in edits if e.cell == idx]
        new_blocks: list[str] = []
        own = next((e for e in mine if e.op in ("replace", "delete")), None)
        if idx >= 0:
            c = cells[idx]
            if own is not None and own.op == "replace":
                new_blocks.append(render_cell(own.code or "", others, c.hidden if own.hidden is None else own.hidden))
                notes.append(f"replaced cell {idx}")
            elif own is None:
                new_blocks.append("\n".join(lines[c.start : c.end + 1]))
            else:
                notes.append(f"deleted cell {idx}")
        for e in mine:
            if e.op == "insert_after":
                new_blocks.append(render_cell(e.code or "", others, bool(e.hidden)))
                notes.append(f"inserted a cell after cell {idx}" if idx >= 0 else "inserted a cell at the top")
        if idx >= 0:
            c = cells[idx]
            a, b = c.start, c.end + 1
            if not new_blocks:  # a deletion also takes the blank lines after the cell
                while b < len(lines) and not lines[b].strip():
                    b += 1
            lines[a:b] = "\n\n\n".join(new_blocks).split("\n") if new_blocks else []
        else:
            at = cells[0].start if cells else _guard_line(lines)
            if cells and cells[0].kind == "setup":
                at = cells[0].end + 1
                lines[at:at] = ("\n\n" + "\n\n\n".join(new_blocks)).split("\n")
            else:
                lines[at:at] = ("\n\n\n".join(new_blocks) + "\n\n\n").split("\n")[:-1]
    out = "\n".join(lines)
    parse(out)  # still a notebook
    return out, notes[::-1]


def _guard_line(lines: list[str]) -> int:
    for i, ln in enumerate(lines):
        if ln.startswith("if __name__"):
            return i
    return len(lines)


def check_notebook(src: str) -> list[Cell]:
    """A whole file the tutor or a build writes: valid Python, a marimo App, at least one cell, valid cell code."""
    cells = parse(src)
    if not cells:
        raise NotebookFormatError("the notebook has no cells (`@app.cell` functions)")
    if "import marimo" not in src:
        raise NotebookFormatError("the file must `import marimo`")
    return cells
