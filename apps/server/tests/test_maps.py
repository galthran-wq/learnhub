"""Maps (S7 format): placement without overlaps, the normalizer, and a cross-check against the web app's normalizer."""

import json
import random
import re
import shutil
import subprocess
import threading
from pathlib import Path

import pytest
from tutor_util import Device, Script, tool_returns, upload_book, use_model

from learnhub.tutor import maps

REPO = Path(__file__).resolve().parents[3]
WEB_MAPFILE = REPO / "apps" / "web" / "src" / "map" / "mapFile.ts"


def grid(n: int) -> list[dict]:
    els = []
    for k in range(n):
        els += maps.node_elements(f"n{k}", f"Node {k}", {})
        dx, dy = (k % 15) * 220, (k // 15) * 110
        for e in els[-2:]:
            e["x"] += dx
            e["y"] += dy
    return els


def obstacle_boxes(els):
    return [(e["id"], maps.box_of(e)) for e in els if maps.is_obstacle(e)]


def test_map_add_has_no_overlaps_and_moves_nothing():
    random.seed(7)
    els = grid(150)
    before = {e["id"]: (e["x"], e["y"]) for e in els}
    for k in range(50):
        near = random.choice([f"n{random.randrange(150)}", None])
        frm = f"n{random.randrange(150)}"
        node = {"id": f"ai{k}", "label": f"Added idea number {k} with a longer label" * (k % 3 + 1), "near": near,
                "links": ["lh://source/book?page=3&q=a%20quote", "lh://note/ch1/a.md"]}  # fmt: skip
        els, placed = maps.add_to_scene(els, [node], [{"from": frm, "to": f"ai{k}", "label": "leads to"}])
        assert placed[0]["id"] == f"ai{k}"
    assert maps.overlaps(obstacle_boxes(els)) == []
    assert all((e["x"], e["y"]) == before[e["id"]] for e in els if e["id"] in before)
    n = next(e for e in els if e["id"] == "ai1")
    assert n["customData"]["by"] == "ai" and n["customData"]["lh"] == {
        "anchor": {"source": "book", "page": 3, "quote": {"exact": "a quote"}}
    }
    assert n["link"] == "lh://source/book?page=3&q=a%20quote" and len(n["customData"]["links"]) == 2
    arrows = [e for e in els if e["type"] == "arrow"]
    assert len(arrows) == 50 and all(a["endBinding"]["elementId"].startswith("ai") for a in arrows)
    # the arrow is listed on both ends
    a0 = arrows[0]
    src = next(e for e in els if e["id"] == a0["startBinding"]["elementId"])
    assert {"id": a0["id"], "type": "arrow"} in src["boundElements"]


def test_normalized_output_is_stable():
    els, _ = maps.add_to_scene([], [{"id": "a", "label": "Recursion", "links": ["lh://map/ch02.excalidraw"]},
                                    {"id": "b", "label": "Base case"}], [{"from": "a", "to": "b"}])  # fmt: skip
    text = maps.serialize_scene("Chapter 1", els, {"viewBackgroundColor": "#ffffff", "zoom": 2})
    lines = text.splitlines()
    assert (
        lines[0]
        == '{"appState":{"viewBackgroundColor":"#ffffff"},"lh":{"title":"Chapter 1","v":1},"source":"learnhub","type":"excalidraw","version":2,'
    )  # noqa: E501
    assert lines[1] == ' "elements": ['
    assert len(lines) == 2 + len(els) + 1 and lines[-1] == " ]}"
    title, again, app_state, skel = maps.parse_scene(text)
    assert not skel and title == "Chapter 1"
    assert maps.serialize_scene(title, again, app_state) == text  # re-save is byte-identical
    a = json.loads(lines[2].strip().rstrip(","))
    assert list(a) == sorted(a) and a["link"] == "lh://map/ch02.excalidraw"


def _ts_serializer(tmp_path: Path) -> Path | None:
    """The web app's normalizer (serializeScene and what it uses), runnable by Node with type stripping."""
    if not WEB_MAPFILE.is_file() or shutil.which("node") is None:
        return None
    src = WEB_MAPFILE.read_text()
    src = 'import * as nodefs from "node:fs";\n' + re.sub(r"^import type .*$", "", src, flags=re.M)
    src = re.sub(r"^import \{([^}]*)\} from .*$", r"const {\1}: any = {};", src, flags=re.M)
    src += (
        "\nconst input = JSON.parse(nodefs.readFileSync(0, 'utf8'));"
        "\nprocess.stdout.write(serializeScene(input.title, input.elements, input.appState));\n"
    )
    out = tmp_path / "mapfile_check.mts"
    out.write_text(src)
    return out


FIXTURE = {
    "title": "Cross-check: ünïcode & \"quotes\" \\ / 😀",
    "appState": {"viewBackgroundColor": "#fafafa", "gridSize": None, "zoom": {"value": 1.5}, "scrollX": 10.123},
    "elements": [
        {"id": "r1", "type": "rectangle", "x": 10.005, "y": -20.4449, "width": 200, "height": 56.0, "angle": 0,
         "version": 7, "versionNonce": 12345, "updated": 1733300000000, "isDeleted": False, "boundElements": [],
         "groupIds": [], "seed": 99, "roundness": {"type": 3}, "link": "lh://note/a.md", "frameId": None,
         "customData": {"by": "ai", "z": {"b": 1.23456, "a": [0.1, 2.5, -3.335, 1e-3]}}, "opacity": 100},
        {"id": "t1", "type": "text", "x": 1 / 3, "y": 2 / 3, "width": 99.999, "height": 25, "text": "Grüße\n\"x\"\t$e^{i\\pi}$",
         "containerId": "r1", "boundElements": None, "fontSize": 20, "lineHeight": 1.25, "customData": None},
        {"id": "gone", "type": "ellipse", "x": 0, "y": 0, "width": 1, "height": 1, "isDeleted": True},
        {"id": "a1", "type": "arrow", "x": 5.5, "y": 6.75, "width": -120.126, "height": 0.004, "points": [[0, 0], [-120.126, 0.004]],
         "startBinding": {"elementId": "r1", "focus": 0.123456, "gap": 4}, "endBinding": None,
         "boundElements": [{"type": "text", "id": "t2"}], "endArrowhead": "arrow", "startArrowhead": None},
        {"id": "m1", "type": "image", "x": -0.005, "y": 1e6 + 0.5, "width": 64.0, "height": 32.25, "fileId": "math-abc",
         "status": "saved", "customData": {"kind": "math", "tex": "Euler: $e^{i\\pi}+1=0$"}, "scale": [1, 1]},
    ],
}  # fmt: skip


def test_python_and_web_normalizers_write_identical_files(tmp_path):
    script = _ts_serializer(tmp_path)
    if script is None:
        pytest.skip("node or apps/web/src/map/mapFile.ts not available")
    proc = subprocess.run(
        ["node", "--experimental-strip-types", "--no-warnings", str(script)],
        input=json.dumps(FIXTURE), capture_output=True, text=True, timeout=60,
    )  # fmt: skip
    if proc.returncode != 0 and "strip-types" in proc.stderr:
        pytest.skip("this Node can't strip TypeScript types")
    assert proc.returncode == 0, proc.stderr
    py = maps.serialize_scene(FIXTURE["title"], json.loads(json.dumps(FIXTURE["elements"])), FIXTURE["appState"])
    assert py == proc.stdout


def test_map_tools_in_a_chat(client, project):
    upload_book(client, project)
    script = Script(
        [("map_add", {"path": "ch1", "title": "Chapter 1",
                      "nodes": [{"id": "rec", "label": "Recursion",
                                 "links": ["lh://source/book?page=2&q=That%20is%20called%20recursion"]},
                                {"id": "base", "label": "Base case", "near": "rec"}],
                      "edges": [{"from": "rec", "to": "base", "label": "needs"}]})],
        [("map_add", {"path": "maps/ch1.excalidraw", "nodes": [{"label": "Stack", "near": "rec"}],
                      "edges": [{"from": "base", "to": "nope"}]})],
        [("map_read", {"path": "ch1"})],
        "Drafted the map.",
    )  # fmt: skip
    use_model(client, script)
    with Device(client, project) as dev:
        dev.chat("draft a chapter map")
    r1 = tool_returns(script.seen[1][0])["map_add"][0]
    assert r1["ok"] and r1["path"] == "maps/ch1.excalidraw" and [a["id"] for a in r1["added"]] == ["rec", "base"]
    assert "unknown element" in tool_returns(script.seen[2][0])["map_add"][0]["error"]  # all or nothing
    desc = tool_returns(script.seen[3][0])["map_read"][0]
    assert desc["title"] == "Chapter 1" and {n["id"] for n in desc["nodes"]} == {"rec", "base"}
    rec = next(n for n in desc["nodes"] if n["id"] == "rec")
    # the link's quote was verified and its page corrected (the passage is on p.1)
    assert rec["link"] == "lh://source/book?page=1&q=That%20is%20called%20recursion"
    assert desc["edges"][0]["from"] == "rec" and desc["edges"][0]["label"] == "needs"
    text = client.get(f"/api/p/{project}/file/maps/ch1.excalidraw").text
    _, els, _, _ = maps.parse_scene(text)
    assert maps.overlaps(obstacle_boxes(els)) == []


# ------------------------------------------------------------------------------------------------ Mermaid
# A real conversion by the web app's `map_mermaid` client tool (written by apps/web/tests/mermaid.spec.ts with
# LH_WRITE_MERMAID_FIXTURE set), replayed by the fake device.
MERMAID = json.loads((Path(__file__).parent / "fixtures" / "mermaid_flowchart.json").read_text())


def converted_with(prefix: str) -> dict:
    """The fixture's conversion with the id prefix the server asked for."""
    return json.loads(json.dumps(MERMAID["result"]).replace(MERMAID["id_prefix"], prefix))


class ClientError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def new_vs_old_overlaps(els, old_ids):
    return [(a, b) for a, b in maps.overlaps(obstacle_boxes(els)) if (a in old_ids) != (b in old_ids)]


def test_map_add_mermaid_converted_on_a_device(client, project):
    upload_book(client, project)
    script = Script(
        [("map_add", {"path": "ch1", "title": "Chapter 1",
                      "nodes": [{"id": "rec", "label": "Recursion"}, {"id": "base", "label": "Base case", "near": "rec"}]})],
        [("map_add_mermaid", {"path": "ch1", "mermaid": MERMAID["mermaid"], "near": "base",
                              "links": {"C": "lh://source/book?page=2&q=That%20is%20called%20recursion",
                                        "Z": "lh://note/x.md"}})],
        [("map_add_mermaid", {"path": "ch1", "mermaid": "flowchart TD\n  A[x --> "})],
        [("map_read", {"path": "ch1"})],
        "Drew it.",
    )  # fmt: skip
    use_model(client, script)
    asked = []

    def convert(p):
        asked.append(p)
        if "x -->" in p["mermaid"]:
            return ClientError("bad_mermaid", "Parse error on line 2")
        return converted_with(p["id_prefix"])

    with Device(client, project) as dev:
        dev.on["map_mermaid"] = convert
        dev.chat("draw the recursion flowchart")
    r = tool_returns(script.seen[2][0])["map_add_mermaid"][0]
    assert r["ok"] and not r.get("pending") and r["elements"] == len(MERMAID["result"]["elements"])
    prefix = asked[0]["id_prefix"]
    assert r["nodes"] == {k: prefix + k for k in "ABCD"}
    assert r["warnings"] == ["no node 'Z' in the diagram for a link"]
    bad = tool_returns(script.seen[3][0])["map_add_mermaid"][0]
    assert "bad_mermaid" in bad["error"] and "Parse error" in bad["error"]  # the model fixes its syntax; no fallback

    # the file: normalized (a re-save is byte-identical), old boxes unmoved, no overlaps, below `near`, linked
    text = client.get(f"/api/p/{project}/file/maps/ch1.excalidraw").text
    title, els, app_state, _ = maps.parse_scene(text)
    assert maps.serialize_scene(title, els, app_state) == text
    old = {"rec", "rec_t", "base", "base_t"}
    new_ids = {e["id"] for e in els} - old
    assert len(new_ids) == len(MERMAID["result"]["elements"])
    assert all("index" not in e and "version" not in e and "updated" not in e for e in els)
    assert new_vs_old_overlaps(els, old) == []
    base = maps.box_of(next(e for e in els if e["id"] == "base"))
    assert min(maps.element_box(e)[1] for e in els if e["id"] in new_ids) >= base[1] + base[3]
    assert all((e.get("customData") or {}).get("by") == "ai" for e in els if e["id"] in new_ids)
    c = next(e for e in els if e["id"] == prefix + "C")
    assert c["link"] == "lh://source/book?page=1&q=That%20is%20called%20recursion"  # quote verified, page corrected
    arrow = next(e for e in els if e["id"] == prefix + "A_B")
    assert arrow["startBinding"]["elementId"] == prefix + "A" and arrow["endBinding"]["elementId"] == prefix + "B"
    desc = tool_returns(script.seen[4][0])["map_read"][0]
    assert {"Recursion", "Return", "Call itself"} <= {n.get("label") for n in desc["nodes"]}
    assert len([e for e in desc["edges"] if e["id"].startswith(prefix)]) == 4


def test_map_add_mermaid_without_a_converter_stores_a_pending_diagram(client, project):
    script = Script(
        [("map_add_mermaid", {"path": "flow", "mermaid": MERMAID["mermaid"], "links": {"C": "lh://note/frames.md"}})],
        [("map_read", {"path": "flow"})],
        "Drew it.",
    )
    use_model(client, script)
    with Device(client, project, kind="ipad") as dev:  # the native iPad shell can't convert; nothing else connected
        dev.chat("draw it")
    assert not [m for m in dev.requests if m["type"] == "map_mermaid"]
    r = tool_returns(script.seen[1][0])["map_add_mermaid"][0]
    assert r["ok"] and r["pending"] and r["placeholder"].startswith("ai_mm_")
    text = client.get(f"/api/p/{project}/file/maps/flow.excalidraw").text
    title, els, app_state, _ = maps.parse_scene(text)
    assert maps.serialize_scene(title, els, app_state) == text
    ph = next(e for e in els if e["id"] == r["placeholder"])
    assert ph["customData"] == {"by": "ai", "kind": "mermaid", "mermaid": MERMAID["mermaid"],
                                "links": {"C": {"note": "frames.md"}}}  # fmt: skip
    desc = tool_returns(script.seen[2][0])["map_read"][0]
    assert desc["nodes"][0]["type"] == "pending_mermaid"


def test_map_add_mermaid_tries_the_next_app_when_one_cannot_convert(client, project):
    script = Script([("map_add_mermaid", {"path": "flow2", "mermaid": MERMAID["mermaid"]})], "ok")
    use_model(client, script)
    with Device(client, project, name="other") as other, Device(client, project) as dev:
        dev.on["map_mermaid"] = lambda p: ClientError("unknown_type", "unknown type 'map_mermaid'")  # an older app
        other.on["map_mermaid"] = lambda p: converted_with(p["id_prefix"])

        def serve():
            while True:
                m = other.ws.receive_json()
                if str(m.get("id", "")).startswith("srv_"):
                    other.answer(m)
                    return

        t = threading.Thread(target=serve, daemon=True)
        t.start()
        dev.chat("draw it")
        t.join(10)
    assert [m["type"] for m in dev.requests if m["type"] == "map_mermaid"] == ["map_mermaid"]
    r = tool_returns(script.seen[1][0])["map_add_mermaid"][0]
    assert r["ok"] and not r.get("pending") and len(r["nodes"]) == 4
