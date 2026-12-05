"""Trash / restore / move, and renaming a project, a book and a chat (contract 11 §Rename, delete, undo)."""

import asyncio
import subprocess
from pathlib import Path

from conftest import ws_connect
from pdfgen import make_pdf
from tutor_util import BOOK, upload_book

from learnhub import sources as src
from learnhub.tutor import chats as chatmod


def put(client, project, path, body, sha=None):
    h = {"If-Match": sha} if sha else {"If-None-Match": "*"}
    r = client.put(f"/api/p/{project}/file/{path}", content=body, headers=h)
    assert r.status_code in (200, 201), r.text
    return r.json()["sha"]


def git(client, project, *args) -> str:
    root = client.app.state.lh.s.repos_dir / project
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, check=True).stdout


def head_files(client, project) -> list[str]:
    return client.get(f"/api/p/{project}/history?limit=1").json()["commits"][0]["files"]


def exists(client, project, path) -> bool:
    return client.get(f"/api/p/{project}/file/{path}").status_code == 200


def save_chat(client, project, chat_id="c20261205-120000-abcd", title="Hello") -> str:
    st = client.app.state.lh
    chat = chatmod.Chat(id=chat_id, title=title, entries=[
        {"type": "message", "id": "m_1", "role": "user", "turn_id": "t1", "text": "hi", "at": "2026-12-05T12:00:00Z"},
    ])  # fmt: skip
    client.portal.call(st.workspace(project).put, chatmod.chat_path(chat_id), chat.dumps(), None, "*")
    return chat_id


def test_trash_and_restore_a_note(client, project):
    put(client, project, "notes/a.md", b"one\n")
    put(client, project, "notes/b.md", b"two\n")
    with ws_connect(client, f"/api/p/{project}/ws") as ws:
        r = client.post(f"/api/p/{project}/trash", json={"paths": ["notes/a.md", "notes/missing.md"]})
        assert r.status_code == 200, r.text
        out = r.json()
        assert out["files"] == ["notes/a.md"] and out["message"] == "you: deleted notes/a.md"
        while (m := ws.receive_json())["type"] != "file_changed":
            pass
        assert m["payload"] == {"path": "notes/a.md", "sha": None, "by": "you"}
    assert not exists(client, project, "notes/a.md") and exists(client, project, "notes/b.md")
    assert head_files(client, project) == ["notes/a.md"]

    r = client.post(f"/api/p/{project}/restore", json={"commit": out["commit"]})
    assert r.status_code == 200, r.text
    assert r.json()["files"] == ["notes/a.md"] and r.json()["message"].startswith("undo: you: deleted notes/a.md")
    assert client.get(f"/api/p/{project}/file/notes/a.md").content == b"one\n"
    # again: it exists now
    assert client.post(f"/api/p/{project}/restore", json={"commit": out["commit"]}).status_code == 409
    assert git(client, project, "status", "--porcelain") == ""


def test_trash_errors_and_folders(client, project):
    assert client.post(f"/api/p/{project}/trash", json={"paths": ["notes/nope.md"]}).status_code == 404
    assert client.post(f"/api/p/{project}/trash", json={"paths": ["../x"]}).status_code == 400
    assert client.post(f"/api/p/{project}/trash", json={"paths": [".git/"]}).status_code == 400
    assert client.post(f"/api/p/{project}/trash", json={"paths": []}).status_code == 422
    put(client, project, "notes/ch1/a.md", b"a\n")
    put(client, project, "notes/ch1/sub/b.md", b"b\n")
    put(client, project, "notes/ch10.md", b"c\n")
    r = client.post(f"/api/p/{project}/trash", json={"paths": ["notes/ch1/"]})
    assert r.json()["files"] == ["notes/ch1/a.md", "notes/ch1/sub/b.md"]
    assert r.json()["message"] == "you: deleted notes/ch1/"
    assert not (client.app.state.lh.s.repos_dir / project / "notes" / "ch1").exists()
    assert exists(client, project, "notes/ch10.md")
    # restore of a commit that deleted nothing
    first = client.get(f"/api/p/{project}/history?limit=100").json()["commits"]
    edit = next(c for c in first if c["files"] == ["notes/ch10.md"])
    assert client.post(f"/api/p/{project}/restore", json={"commit": edit["commit"]}).status_code == 409
    assert client.post(f"/api/p/{project}/restore", json={"commit": "f" * 40}).status_code == 404
    assert client.post(f"/api/p/{project}/restore", json={"commit": "x"}).status_code == 400


def test_trash_commits_only_the_deletion(client, project, settings):
    """Your other pending edits are committed on their own, before the deletion."""
    put(client, project, "notes/a.md", b"one\n")
    ws = client.app.state.lh.workspace(project)
    ws.quiet = 3600  # keep edits pending
    put(client, project, "notes/b.md", b"pending\n")
    assert ws.pending
    r = client.post(f"/api/p/{project}/trash", json={"paths": ["notes/a.md"]})
    hist = client.get(f"/api/p/{project}/history?limit=2").json()
    assert hist["commits"][0]["files"] == ["notes/a.md"] and hist["commits"][0]["commit"] == r.json()["commit"]
    assert hist["commits"][1]["files"] == ["notes/b.md"]
    assert hist["pending"] == []


def test_trash_and_restore_a_chat(client, project):
    cid = save_chat(client, project)
    assert [c["id"] for c in client.get(f"/api/p/{project}/chats").json()] == [cid]
    # a running turn on it: 409, nothing deleted
    tutor = client.app.state.lh.tutor
    tutor.running[(project, cid)] = object()
    r = client.post(f"/api/p/{project}/trash", json={"paths": [f"chats/{cid}.jsonl"]})
    assert r.status_code == 409
    del tutor.running[(project, cid)]
    assert client.get(f"/api/p/{project}/chats").json() != []

    r = client.post(f"/api/p/{project}/trash", json={"paths": [f"chats/{cid}.jsonl"]})
    assert r.status_code == 200, r.text
    assert client.get(f"/api/p/{project}/chats").json() == []
    # /undo never reverts chats/; /restore does
    assert client.post(f"/api/p/{project}/undo", json={"commit": r.json()["commit"]}).status_code == 409
    assert client.post(f"/api/p/{project}/restore", json={"commit": r.json()["commit"]}).status_code == 200
    chats = client.get(f"/api/p/{project}/chats").json()
    assert [c["id"] for c in chats] == [cid] and chats[0]["title"] == "Hello"


def test_trash_and_restore_a_book(client, project):
    meta = upload_book(client, project)
    client.post(f"/api/p/{project}/records/annotations/book.jsonl",
                json={"op": "add", "id": "ann_1", "record": {"kind": "highlight", "anchor": {"page": 1}}})  # fmt: skip
    put(client, project, "ink/book/0001.pkdrawing", b"ink")
    put(client, project, "bookmarks/book.json", b'{"v": 1, "pages": [2]}\n')
    paths = ["sources/book/", "annotations/book.jsonl", "ink/book/", "bookmarks/book.json"]
    r = client.post(f"/api/p/{project}/trash", json={"paths": paths})
    assert r.status_code == 200, r.text
    files = r.json()["files"]
    assert "sources/book/source.json" in files and "sources/book/pages/0001.txt" in files
    assert {"annotations/book.jsonl", "ink/book/0001.pkdrawing", "bookmarks/book.json"} <= set(files)
    assert client.get(f"/api/p/{project}/sources").json() == []
    assert client.get(f"/api/p/{project}/sources/book").status_code == 404
    assert client.get(meta["blob"]).status_code == 200  # the PDF stays in the blob store

    r = client.post(f"/api/p/{project}/restore", json={"commit": r.json()["commit"]})
    assert r.status_code == 200 and sorted(r.json()["files"]) == sorted(files)
    listed = client.get(f"/api/p/{project}/sources").json()
    assert [s["id"] for s in listed] == ["book"] and listed[0]["status"] == "ready"
    assert exists(client, project, "sources/book/pages/0001.txt")
    assert client.get(f"/api/p/{project}/file/annotations/book.jsonl").text.count("ann_1") == 1
    assert exists(client, project, "bookmarks/book.json") and exists(client, project, "ink/book/0001.pkdrawing")


def test_trash_refuses_a_book_being_processed(client, project):
    upload_book(client, project)
    ws = client.app.state.lh.workspace(project)
    data = ws.read("sources/book/source.json")[0].replace(b'"ready"', b'"processing"')
    client.portal.call(ws.write_many, {"sources/book/source.json": data}, "x")
    assert client.post(f"/api/p/{project}/trash", json={"paths": ["sources/book/"]}).status_code == 409
    assert exists(client, project, "sources/book/source.json")


def test_move_a_file_and_a_folder(client, project):
    put(client, project, "notes/old.md", b"hello\n")
    with ws_connect(client, f"/api/p/{project}/ws") as ws:
        r = client.post(f"/api/p/{project}/move", json={"from": "notes/old.md", "to": "notes/sub/new.md"})
        assert r.status_code == 200, r.text
        changed = []
        while len(changed) < 2:
            m = ws.receive_json()
            if m["type"] == "file_changed":
                changed.append((m["payload"]["path"], m["payload"]["sha"] is None))
    assert changed == [("notes/old.md", True), ("notes/sub/new.md", False)]
    assert r.json()["files"] == [{"from": "notes/old.md", "to": "notes/sub/new.md"}]
    assert r.json()["message"] == "you: renamed notes/old.md → notes/sub/new.md"
    assert git(client, project, "show", "--name-status", "--no-renames", "--format=", "HEAD").split() == [
        "D",
        "notes/old.md",
        "A",
        "notes/sub/new.md",
    ]
    assert client.get(f"/api/p/{project}/file/notes/sub/new.md").content == b"hello\n"
    assert not exists(client, project, "notes/old.md")

    put(client, project, "notes/sub/two.md", b"2\n")
    r = client.post(f"/api/p/{project}/move", json={"from": "notes/sub/", "to": "notes/ch1/"})
    assert r.status_code == 200, r.text
    assert r.json()["files"] == [{"from": "notes/sub/new.md", "to": "notes/ch1/new.md"},
                                 {"from": "notes/sub/two.md", "to": "notes/ch1/two.md"}]  # fmt: skip
    assert not (client.app.state.lh.s.repos_dir / project / "notes" / "sub").exists()
    # errors
    mv = lambda a, b: client.post(f"/api/p/{project}/move", json={"from": a, "to": b}).status_code  # noqa: E731
    put(client, project, "notes/x.md", b"x\n")
    assert mv("notes/missing.md", "notes/y.md") == 404
    assert mv("notes/x.md", "notes/ch1/new.md") == 409
    assert mv("notes/ch1/", "notes/x.md/") == 409  # a file is in the way
    assert mv("notes/x.md/a.md", "notes/z.md") == 404
    assert mv("notes/x.md", "notes/ch1/") == 400
    assert mv("notes/ch1/", "notes/ch1/deeper/") == 400
    assert mv("notes/x.md", "notes/x.md") == 400
    assert mv("notes/x.md", "../x.md") == 400
    assert git(client, project, "status", "--porcelain") == ""


def test_rename_project(client, project):
    r = client.patch(f"/api/projects/{project}", json={"title": "  Better   name "})
    assert r.status_code == 200 and r.json() == {"id": project, "title": "Better name"}
    assert client.get(f"/api/p/{project}/file/PROJECT.md").text.startswith("# Better name\n")
    assert client.get(f"/api/p/{project}/history?limit=1").json()["commits"][0]["message"] == (
        "you: renamed project to Better name"
    )
    assert {"id": project, "title": "Better name"} in client.get("/api/projects").json()
    assert client.patch(f"/api/projects/{project}", json={"title": "   "}).status_code == 400
    assert client.patch("/api/projects/nope", json={"title": "x"}).status_code == 404


def test_rename_book(client, project):
    upload_book(client, project)
    r = client.patch(f"/api/p/{project}/sources/book", json={"title": "My book"})
    assert r.status_code == 200, r.text
    assert r.json()["title"] == "My book" and "sizes" not in r.json() and r.json()["pages"] == 5
    meta = client.get(f"/api/p/{project}/sources/book").json()
    assert meta["title"] == "My book" and "title_from" not in meta and meta["sizes"]
    assert client.patch(f"/api/p/{project}/sources/nope", json={"title": "x"}).status_code == 404
    assert client.patch(f"/api/p/{project}/sources/book", json={"title": ""}).status_code == 422


def test_extraction_keeps_a_title_you_set(client, project):
    """A rename while the book is processing: the PDF's own title doesn't replace it."""
    st = client.app.state.lh
    ws = st.workspace(project)
    meta = {"v": 1, "id": "b2", "title": "b2", "title_from": "filename", "status": "processing"}
    client.portal.call(ws.write_many, {"sources/b2/source.json": src.source_json(meta)}, "x")
    assert client.patch(f"/api/p/{project}/sources/b2", json={"title": "Mine"}).status_code == 200
    pdf = Path(st.s.data_dir) / "tmp" / "b2.pdf"
    pdf.write_bytes(make_pdf(BOOK, title="Test Book"))

    async def emit(*_):
        await asyncio.sleep(0)

    client.portal.call(src.process, ws, "b2", pdf, emit)
    got = client.get(f"/api/p/{project}/sources/b2").json()
    assert got["status"] == "ready" and got["title"] == "Mine"


def test_rename_chat(client, project):
    cid = save_chat(client, project)
    with ws_connect(client, f"/api/p/{project}/ws") as ws:
        r = client.patch(f"/api/p/{project}/chats/{cid}", json={"title": "  Recursion basics "})
        assert r.status_code == 200, r.text
        assert r.json()["title"] == "Recursion basics"
        while (m := ws.receive_json())["type"] != "chat_title":
            pass
        assert m["payload"] == {"chat_id": cid, "title": "Recursion basics"}
    head = client.get(f"/api/p/{project}/file/chats/{cid}.jsonl").text.splitlines()[0]
    assert '"titled": true' in head and "Recursion basics" in head
    # the memory model's title doesn't replace yours
    tutor = client.app.state.lh.tutor
    assert client.portal.call(tutor.title_chat, client.app.state.lh.workspace(project), cid) is None
    # model and title together; errors
    r = client.patch(f"/api/p/{project}/chats/{cid}", json={"title": "x" * 121})
    assert r.status_code == 422
    assert client.patch(f"/api/p/{project}/chats/{cid}", json={"title": "   "}).status_code == 400
    assert client.patch(f"/api/p/{project}/chats/{cid}", json={}).status_code == 400
    assert client.patch(f"/api/p/{project}/chats/c20261205-000000-ffff", json={"title": "x"}).status_code == 404
