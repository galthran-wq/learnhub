"""Maps: `maps/<folder…>/<slug>.excalidraw`, Excalidraw scenes in the S7 normalized format (apps/web/S7-RESULTS.md).

`serialize_scene` / `normalize_element` are a port of `apps/web/src/map/mapFile.ts` and produce byte-identical files
(tests/test_maps.py runs both). Placement is a port of `apps/web/src/lib/mapLayout.ts`: existing elements never move;
a new box goes to the nearest free spot (16 px margin) around a target point.

Links (contract 11): `customData.lh` is `{anchor: {source, page, quote: {exact}}}`, `{note: "<path>"}` or
`{map: "<path>"}`; `link` is derived from it as `lh://source/<id>?page=N&q=…`, `lh://note/<path>`, `lh://map/<path>`.
Elements written by the AI carry `customData.by = "ai"`.
"""

from __future__ import annotations

import json
import math
import random
import secrets
from urllib.parse import parse_qs, quote, urlparse

VOLATILE = {"version", "versionNonce", "updated"}
KEEP_APPSTATE = ["viewBackgroundColor", "gridSize"]
GAP = 16


# ------------------------------------------------------------------------------------------------ normalizer (S7)
def round_deep(v):
    if isinstance(v, bool) or v is None or isinstance(v, str):
        return v
    if isinstance(v, int):
        return v
    if isinstance(v, float):
        if math.isfinite(v) and v.is_integer():
            return int(v)
        r = math.floor(v * 100 + 0.5) / 100  # JS Math.round: half up
        return int(r) if r.is_integer() else r
    if isinstance(v, list | tuple):
        return [round_deep(x) for x in v]
    if isinstance(v, dict):
        return {k: round_deep(v[k]) for k in sorted(v)}
    return v


def link_for(lh: dict) -> str | None:
    if "map" in lh:
        return f"lh://map/{lh['map']}"
    if "note" in lh:
        return f"lh://note/{lh['note']}"
    if "anchor" in lh:
        a = lh["anchor"]
        url = f"lh://source/{a.get('source')}?page={a.get('page')}"
        q = a.get("quote")
        exact = q.get("exact") if isinstance(q, dict) else q
        if exact:
            url += "&q=" + quote(exact, safe="")
        return url
    return None


def normalize_element(e: dict) -> dict:
    out = {k: v for k, v in e.items() if k not in VOLATILE}
    cd = out.get("customData")
    if isinstance(cd, dict) and cd.get("lh"):
        link = link_for(cd["lh"])
        if link:
            out["link"] = link
    if isinstance(out.get("boundElements"), list) and not out["boundElements"]:
        out["boundElements"] = None
    return round_deep(out)


def _dumps(v) -> str:
    return json.dumps(v, ensure_ascii=False, separators=(",", ":"))


def serialize_scene(title: str, elements: list[dict], app_state: dict | None = None) -> str:
    app_state = app_state or {}
    head = round_deep(
        {
            "type": "excalidraw",
            "version": 2,
            "source": "learnhub",
            "lh": {"v": 1, "title": title},
            "appState": {k: app_state[k] for k in KEEP_APPSTATE if k in app_state},
        }
    )
    els = [normalize_element(e) for e in elements if not e.get("isDeleted")]
    h = _dumps(head)[:-1]
    return h + ',\n "elements": [\n' + ",\n".join(" " + _dumps(e) for e in els) + "\n ]}\n"


# ------------------------------------------------------------------------------------------------ links
def parse_link(link) -> dict | None:
    """`lh://source/<id>?page=N&q=…` | `lh://note/<path>` | `lh://map/<path>` (or the dict form) -> customData.lh."""
    if isinstance(link, dict):
        if "anchor" in link or "note" in link or "map" in link:
            return link
        if "source" in link:
            q = link.get("quote") or link.get("q")
            return {"anchor": {"source": link["source"], "page": int(link.get("page") or 1),
                               "quote": {"exact": q} if q else None}}  # fmt: skip
        return None
    if not isinstance(link, str) or not link.startswith("lh://"):
        return None
    u = urlparse(link)
    path = (u.netloc + u.path).strip("/")
    kind, _, rest = path.partition("/")
    if kind == "source" and rest:
        qs = parse_qs(u.query)
        page = int((qs.get("page") or ["1"])[0])
        q = (qs.get("q") or [None])[0]
        anchor = {"source": rest, "page": page}
        if q:
            anchor["quote"] = {"exact": q}
        return {"anchor": anchor}
    if kind == "note" and rest:
        return {"note": rest}
    if kind == "map" and rest:
        return {"map": rest}
    return None


# ------------------------------------------------------------------------------------------------ placement
def boxes_hit(a, b, gap: float) -> bool:
    return (
        a[0] < b[0] + b[2] + gap and b[0] < a[0] + a[2] + gap and a[1] < b[1] + b[3] + gap and b[1] < a[1] + a[3] + gap
    )


class BoxIndex:
    def __init__(self, boxes=(), cell: int = 256):
        self.cell = cell
        self.cells: dict[tuple[int, int], list] = {}
        for b in boxes:
            self.add(b)

    def _keys(self, b):
        c = self.cell
        for i in range(math.floor((b[0] - GAP) / c), math.floor((b[0] + b[2] + GAP) / c) + 1):
            for j in range(math.floor((b[1] - GAP) / c), math.floor((b[1] + b[3] + GAP) / c) + 1):
                yield (i, j)

    def add(self, b) -> None:
        for k in self._keys(b):
            self.cells.setdefault(k, []).append(b)

    def free(self, b) -> bool:
        return not any(boxes_hit(b, o, GAP) for k in self._keys(b) for o in self.cells.get(k, ()))


def find_spot(index: BoxIndex, w: float, h: float, cx: float, cy: float) -> tuple[int, int]:
    step = 20
    for r in range(500):
        if r == 0:
            cands = [(0, 0)]
        else:
            cands = []
            for i in range(-r, r + 1):
                cands += [(i, -r), (i, r), (-r, i), (r, i)]
        cands.sort(key=lambda c: math.hypot(c[0], c[1] * 1.3))
        for i, j in cands:
            b = (round(cx - w / 2 + i * step), round(cy - h / 2 + j * step), w, h)
            if index.free(b):
                return b[0], b[1]
    raise ValueError("no free spot")


def overlaps(boxes: list[tuple[str, tuple]]) -> list[tuple[str, str]]:
    out = []
    for i in range(len(boxes)):
        for j in range(i + 1, len(boxes)):
            if boxes_hit(boxes[i][1], boxes[j][1], -0.001):
                out.append((boxes[i][0], boxes[j][0]))
    return out


def box_of(e: dict) -> tuple[float, float, float, float]:
    x, y, w, h = e.get("x", 0), e.get("y", 0), e.get("width", 0), e.get("height", 0)
    if w < 0:
        x, w = x + w, -w
    if h < 0:
        y, h = y + h, -h
    return (x, y, w, h)


def is_obstacle(e: dict) -> bool:
    """Shapes, free text, images and freehand take room; arrows, lines and bound labels don't."""
    if e.get("isDeleted") or e.get("type") in ("arrow", "line"):
        return False
    return not (e.get("type") == "text" and e.get("containerId"))


# ------------------------------------------------------------------------------------------------ elements
def _base(type_: str, id_: str, x: float, y: float, w: float, h: float, **kw) -> dict:
    e = {
        "angle": 0, "backgroundColor": "transparent", "boundElements": None, "customData": None,
        "fillStyle": "solid", "frameId": None, "groupIds": [], "height": h, "id": id_, "isDeleted": False,
        "link": None, "locked": False, "opacity": 100, "roughness": 1, "roundness": None,
        "seed": random.randint(1, 2**31 - 1), "strokeColor": "#1e1e1e", "strokeStyle": "solid", "strokeWidth": 2,
        "type": type_, "width": w, "x": x, "y": y,
    }  # fmt: skip
    e.update(kw)
    return e


FONT_SIZE = 20
LINE_HEIGHT = 1.25


def text_size(text: str, size: int = FONT_SIZE) -> tuple[float, float]:
    """A rough measure (the web app re-measures text written without a browser on load)."""
    lines = text.split("\n") or [""]
    return max(len(s) for s in lines) * size * 0.55 + 2, len(lines) * size * LINE_HEIGHT


def wrap(label: str, width_chars: int = 24) -> str:
    out = []
    for para in label.split("\n"):
        line = ""
        for word in para.split():
            if line and len(line) + 1 + len(word) > width_chars:
                out.append(line)
                line = word
            else:
                line = f"{line} {word}" if line else word
        out.append(line)
    return "\n".join(out)


def text_element(id_: str, text: str, x: float, y: float, container: str | None = None, size: int = FONT_SIZE) -> dict:
    w, h = text_size(text, size)
    return _base(
        "text", id_, x, y, w, h,
        text=text, originalText=text, fontSize=size, fontFamily=5, lineHeight=LINE_HEIGHT, autoResize=True,
        textAlign="center" if container else "left", verticalAlign="middle" if container else "top",
        containerId=container, strokeWidth=1,
    )  # fmt: skip


def node_elements(id_: str, label: str, custom: dict) -> list[dict]:
    """A labelled box at (0, 0): the rectangle and its bound text."""
    text = wrap(label)
    tw, th = text_size(text)
    w = min(320, max(120, round(tw) + 40))
    h = max(56, round(th) + 24)
    rect = _base("rectangle", id_, 0, 0, w, h, backgroundColor="#e7f5ff", roundness={"type": 3}, customData=custom)
    t = text_element(id_ + "_t", text, (w - tw) / 2, (h - th) / 2, container=id_)
    rect["boundElements"] = [{"id": t["id"], "type": "text"}]
    return [rect, t]


def arrow_between(id_: str, a: dict, b: dict, label: str | None = None) -> list[dict]:
    """A bound arrow from box a to box b, side to side (as MapView's map_add)."""
    ab, nb = box_of(a), box_of(b)
    ac = (ab[0] + ab[2] / 2, ab[1] + ab[3] / 2)
    nc = (nb[0] + nb[2] / 2, nb[1] + nb[3] / 2)
    vertical = abs(nc[1] - ac[1]) * ab[2] > abs(nc[0] - ac[0]) * ab[3]
    if vertical:
        s = (ac[0], ab[1] + ab[3] + 4 if nc[1] > ac[1] else ab[1] - 4)
        t = (nc[0], nb[1] - 4 if nc[1] > ac[1] else nb[1] + nb[3] + 4)
    else:
        s = (ab[0] + ab[2] + 4 if nc[0] > ac[0] else ab[0] - 4, ac[1])
        t = (nb[0] - 4 if nc[0] > ac[0] else nb[0] + nb[2] + 4, nc[1])
    dx, dy = t[0] - s[0], t[1] - s[1]
    arrow = _base(
        "arrow", id_, s[0], s[1], abs(dx), abs(dy),
        points=[[0, 0], [dx, dy]], startBinding={"elementId": a["id"], "focus": 0, "gap": 4},
        endBinding={"elementId": b["id"], "focus": 0, "gap": 4}, startArrowhead=None, endArrowhead="arrow",
        elbowed=False, lastCommittedPoint=None, roundness={"type": 2}, customData={"by": "ai"},
    )  # fmt: skip
    out = [arrow]
    if label:
        tw, th = text_size(label, 16)
        t_el = text_element(id_ + "_t", label, s[0] + dx / 2 - tw / 2, s[1] + dy / 2 - th / 2, container=id_, size=16)
        arrow["boundElements"] = [{"id": t_el["id"], "type": "text"}]
        out.append(t_el)
    return out


def new_id(prefix: str = "ai") -> str:
    return f"{prefix}_{secrets.token_hex(4)}"


# ------------------------------------------------------------------------------------------------ scenes
def parse_scene(text: str) -> tuple[str, list[dict], dict, bool]:
    """-> (title, elements, appState, is_skeleton)."""
    d = json.loads(text)
    if d.get("type") == "excalidraw-skeleton":
        return d.get("title") or "", list(d.get("elements") or []), {}, True
    if (d.get("lh") or {}).get("v", 1) > 1:
        raise ValueError(f"map format v{d['lh']['v']} is newer than this server understands")
    return (d.get("lh") or {}).get("title") or "", list(d.get("elements") or []), d.get("appState") or {}, False


def add_to_scene(elements: list[dict], nodes: list[dict], edges: list[dict]) -> tuple[list[dict], list[dict]]:
    """Place new nodes without moving anything and add edges. Returns (all elements, [{id, x, y, width, height}]).

    nodes: [{id?, label, near?, links?: [lh link], color?}]; edges: [{from, to, label?}] between any element ids
    (new or existing)."""
    live = [e for e in elements if not e.get("isDeleted")]
    by_id = {e["id"]: e for e in live}
    index = BoxIndex([box_of(e) for e in live if is_obstacle(e)])
    placed, out = [], list(elements)
    for n in nodes:
        id_ = str(n.get("id") or new_id())
        if id_ in by_id:
            raise ValueError(f"element id {id_!r} exists")
        links = [lh for lh in (parse_link(x) for x in (n.get("links") or [])) if lh]
        custom: dict = {"by": "ai"}
        if links:
            custom["lh"] = links[0]
            if len(links) > 1:
                custom["links"] = links
        fresh = node_elements(id_, str(n.get("label") or ""), custom)
        if n.get("color"):
            fresh[0]["backgroundColor"] = n["color"]
        if links:
            fresh[0]["link"] = link_for(links[0])
        _, _, gw, gh = box_of(fresh[0])
        anchor = by_id.get(n.get("near")) if n.get("near") else None
        if n.get("near") and anchor is None:
            raise ValueError(f"unknown element {n['near']!r}")
        if anchor is not None:
            b = box_of(anchor)
            cx, cy = b[0] + b[2] / 2, b[1] + b[3] + 3 * GAP + gh / 2
        elif live:
            bs = [box_of(e) for e in live if is_obstacle(e)] or [(0, 0, 0, 0)]
            y1 = min(b[1] for b in bs)
            x2, y2 = max(b[0] + b[2] for b in bs), max(b[1] + b[3] for b in bs)
            cx, cy = x2 + 3 * GAP + gw / 2, (y1 + y2) / 2
        else:
            cx, cy = 0, 0
        sx, sy = find_spot(index, gw, gh, cx, cy)
        for e in fresh:
            e["x"] += sx
            e["y"] += sy
        index.add(box_of(fresh[0]))
        out += fresh
        live += fresh
        by_id.update({e["id"]: e for e in fresh})
        placed.append({"id": id_, "x": sx, "y": sy, "width": gw, "height": gh})
    for k, ed in enumerate(edges):
        a, b = by_id.get(ed.get("from")), by_id.get(ed.get("to"))
        if a is None or b is None:
            raise ValueError(f"edge {k}: unknown element {ed.get('from') if a is None else ed.get('to')!r}")
        aid = new_id("ai_e")
        arrow = arrow_between(aid, a, b, ed.get("label"))
        for end in (a, b):
            end["boundElements"] = [*(end.get("boundElements") or []), {"id": aid, "type": "arrow"}]
        out += arrow
        live += arrow
        by_id.update({e["id"]: e for e in arrow})
    return out, placed


# ------------------------------------------------------------------------------------------------ Mermaid diagrams
# map_add_mermaid: a connected app converts the Mermaid source (apps/web/src/map/mermaid.ts, the `map_mermaid` client
# tool) and returns new elements at their own origin; here they are checked, placed as one block (nothing existing
# moves, no overlaps), linked and serialized. With no app connected, a placeholder box carries the source
# (customData.kind "mermaid") and the web app converts it the next time the map is opened.
DIAGRAM_TYPES = {"rectangle", "ellipse", "diamond", "text", "arrow", "line", "frame"}
MAX_DIAGRAM_ELEMENTS = 1500


def element_box(e: dict) -> tuple[float, float, float, float]:
    """The box an element covers; arrows and lines by their points (x, y is the first point)."""
    pts = e.get("points")
    if e.get("type") in ("arrow", "line") and isinstance(pts, list) and pts:
        xs = [e.get("x", 0) + p[0] for p in pts]
        ys = [e.get("y", 0) + p[1] for p in pts]
        return (min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys))
    return box_of(e)


def union_box(boxes) -> tuple[float, float, float, float]:
    boxes = list(boxes)
    x1, y1 = min(b[0] for b in boxes), min(b[1] for b in boxes)
    x2, y2 = max(b[0] + b[2] for b in boxes), max(b[1] + b[3] for b in boxes)
    return (x1, y1, x2 - x1, y2 - y1)


def check_diagram(fresh, existing_ids: set[str]) -> list[dict]:
    """Elements a client converted: plain shapes, text and arrows with fresh ids, no files."""
    if not isinstance(fresh, list) or not fresh:
        raise ValueError("the diagram has no elements")
    if len(fresh) > MAX_DIAGRAM_ELEMENTS:
        raise ValueError(f"the diagram is too large ({len(fresh)} elements, max {MAX_DIAGRAM_ELEMENTS})")
    out, seen = [], set()
    for e in fresh:
        if not isinstance(e, dict) or not isinstance(e.get("id"), str) or e.get("isDeleted"):
            raise ValueError("bad element in the converted diagram")
        if e.get("type") not in DIAGRAM_TYPES:
            raise ValueError(f"unexpected element type {e.get('type')!r} in the converted diagram")
        if e["id"] in existing_ids or e["id"] in seen:
            raise ValueError(f"element id {e['id']!r} exists")
        for k in ("x", "y", "width", "height"):
            if not isinstance(e.get(k, 0), int | float) or not math.isfinite(e.get(k, 0)):
                raise ValueError(f"bad {k} on {e['id']!r}")
        seen.add(e["id"])
        e = {k: v for k, v in e.items() if k not in ("index", "fileId")}
        out.append(e)
    return out


def diagram_target(live: list[dict], w: float, h: float, anchor: dict | None) -> tuple[float, float]:
    """Centre to search around: below `anchor` (as map_add's `near`), else right of everything."""
    if anchor is not None:
        b = box_of(anchor)
        return b[0] + b[2] / 2, b[1] + b[3] + 3 * GAP + h / 2
    obstacles = [box_of(e) for e in live if is_obstacle(e)]
    if obstacles:
        x1, y1, bw, bh = union_box(obstacles)
        return x1 + bw + 3 * GAP + w / 2, y1 + bh / 2
    return 0, 0


def add_diagram(
    elements: list[dict], fresh: list[dict], anchor: dict | None = None, links: dict[str, dict] | None = None,
    nodes: dict[str, str] | None = None,
) -> tuple[list[dict], dict]:  # fmt: skip
    """Place converted elements as one block at the nearest free spot; nothing existing moves.

    links: Mermaid node id -> customData.lh, via nodes (Mermaid node id -> element id). Returns (all elements, box)."""
    live = [e for e in elements if not e.get("isDeleted")]
    index = BoxIndex([box_of(e) for e in live if is_obstacle(e)])
    bx, by, bw, bh = union_box(element_box(e) for e in fresh)
    cx, cy = diagram_target(live, bw, bh, anchor)
    sx, sy = find_spot(index, bw, bh, cx, cy)
    dx, dy = sx - bx, sy - by
    by_id = {e["id"]: e for e in fresh}
    for e in fresh:
        e["x"] = e.get("x", 0) + dx
        e["y"] = e.get("y", 0) + dy
        e["customData"] = {**(e.get("customData") or {}), "by": "ai"}
    for node, lh in (links or {}).items():
        e = by_id.get((nodes or {}).get(node, ""))
        if e is not None and lh:
            e["customData"]["lh"] = lh
            e["link"] = link_for(lh)
    return [*elements, *fresh], {"x": sx, "y": sy, "width": round(bw, 2), "height": round(bh, 2)}


def pending_diagram(elements: list[dict], mermaid: str, links: dict[str, dict], anchor: dict | None = None):
    """A placeholder for a diagram no app could convert yet, sized roughly from the source. -> (all, box, id)."""
    lines = [s for s in mermaid.strip().splitlines() if s.strip()]
    w, h = 360, min(900, max(140, 44 * len(lines)))
    id_ = new_id("ai_mm")
    rect = _base(
        "rectangle",
        id_,
        0,
        0,
        w,
        h,
        backgroundColor="#f8f9fa",
        strokeStyle="dashed",
        roundness={"type": 3},
        customData={"by": "ai", "kind": "mermaid", "mermaid": mermaid.strip(), "links": links or {}},
    )
    label = "Diagram (Mermaid)\nis drawn when this map\nis next opened"
    tw, th = text_size(label, 16)
    t = text_element(id_ + "_t", label, (w - tw) / 2, (h - th) / 2, container=id_, size=16)
    rect["boundElements"] = [{"id": t["id"], "type": "text"}]
    live = [e for e in elements if not e.get("isDeleted")]
    index = BoxIndex([box_of(e) for e in live if is_obstacle(e)])
    cx, cy = diagram_target(live, w, h, anchor)
    sx, sy = find_spot(index, w, h, cx, cy)
    for e in (rect, t):
        e["x"] += sx
        e["y"] += sy
    return [*elements, rect, t], {"x": sx, "y": sy, "width": w, "height": h}, id_


def find_near(elements: list[dict], near: str) -> dict | None:
    """`near` as an element id, or as an lh:// link: the element linked there (same passage page, note or map)."""
    live = [e for e in elements if not e.get("isDeleted")]
    for e in live:
        if e.get("id") == near:
            return e
    want = parse_link(near)
    if want is None:
        return None

    def key(lh):
        if not isinstance(lh, dict):
            return None
        if "anchor" in lh:
            a = lh["anchor"] or {}
            return ("source", a.get("source"), int(a.get("page") or 1))
        return ("note", lh["note"]) if "note" in lh else ("map", lh["map"]) if "map" in lh else None

    k = key(want)
    return next((e for e in live if is_obstacle(e) and key((e.get("customData") or {}).get("lh")) == k), None)


def describe_scene(title: str, elements: list[dict]) -> dict:
    """A compact view of a map for the model."""
    live = [e for e in elements if not e.get("isDeleted")]
    texts = {e.get("containerId"): e.get("text") for e in live if e.get("type") == "text" and e.get("containerId")}
    nodes, edges = [], []
    for e in live:
        t = e.get("type")
        if t == "arrow":
            sb, eb = e.get("startBinding") or {}, e.get("endBinding") or {}
            edges.append({"id": e["id"], "from": sb.get("elementId"), "to": eb.get("elementId"),
                          "label": texts.get(e["id"])})  # fmt: skip
            continue
        if (t == "text" and e.get("containerId")) or (t == "line" and not e.get("link")):
            continue  # labels are on their shapes; plain lines are decoration (diagram dividers, lifelines)
        cd = e.get("customData") or {}
        if cd.get("kind") == "mermaid":
            nodes.append({"id": e["id"], "type": "pending_mermaid", "box": [round(v) for v in box_of(e)],
                          "mermaid": cd.get("mermaid")})  # fmt: skip
            continue
        n = {"id": e["id"], "type": t, "box": [round(v) for v in box_of(e)]}
        label = texts.get(e["id"]) or (e.get("text") if t == "text" else None) or cd.get("tex")
        if label:
            n["label"] = label
        if cd.get("lh"):
            n["link"] = link_for(cd["lh"])
        if cd.get("by") == "ai":
            n["by"] = "ai"
        nodes.append(n)
    return {"title": title, "nodes": nodes, "edges": edges}
