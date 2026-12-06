"""Book folders on Home (a `folder` field in source.json, sources/folders.json for empty ones), short PDFs without
an automatic guide or intake, and the tutor's source list with folders and upload dates."""

import json
import subprocess
import time

from pdfgen import make_pdf
from test_study import GuideModel, use_guide_model, wait_guide
from tutor_util import Device, Script, done, upload_book, use_model

from learnhub.tutor import plan as P


def upload(client, project, sid, pages=3, **form):
    pdf = make_pdf([[f"{sid} page {i + 1}", "Le passé composé avec être et avoir."] for i in range(pages)])
    r = client.post(f"/api/p/{project}/sources", files={"file": (f"{sid}.pdf", pdf, "application/pdf")},
                    data={"id": sid, **form})  # fmt: skip
    assert r.status_code == 202, r.text
    for _ in range(200):
        meta = client.get(f"/api/p/{project}/sources/{sid}").json()
        if meta["status"] != "processing":
            return meta
        time.sleep(0.05)
    raise AssertionError("not ready")


def last_commit(client, project) -> str:
    return client.get(f"/api/p/{project}/history").json()["commits"][0]["message"]


def folders(client, project) -> list[str]:
    return client.get(f"/api/p/{project}/book-folders").json()["folders"]


def test_create_move_rename_delete(client, project, settings):
    upload(client, project, "lesson-1")
    upload(client, project, "lesson-2")
    assert folders(client, project) == []

    r = client.post(f"/api/p/{project}/book-folders", json={"name": "  French /  A2 "})
    assert r.status_code == 201 and r.json()["name"] == "French - A2"
    assert last_commit(client, project) == "you: new book folder French - A2"
    # an empty folder persists in sources/folders.json
    on_disk = json.loads(client.get(f"/api/p/{project}/file/sources/folders.json").text)
    assert on_disk == {"v": 1, "folders": ["French - A2"]}
    assert client.post(f"/api/p/{project}/book-folders", json={"name": "French - A2"}).status_code == 201  # idempotent
    assert client.get(f"/api/p/{project}/sources").status_code == 200  # folders.json doesn't break the listing

    # move a book in: a field in source.json, the files stay where they are
    r = client.patch(f"/api/p/{project}/sources/lesson-1", json={"folder": "French - A2"})
    assert r.status_code == 200 and r.json()["folder"] == "French - A2" and "sizes" not in r.json()
    assert last_commit(client, project) == "you: moved book lesson-1 to French - A2"
    meta = client.get(f"/api/p/{project}/sources/lesson-1").json()
    assert meta["folder"] == "French - A2" and meta["id"] == "lesson-1" and meta["pages"] == 3
    assert client.get(f"/api/p/{project}/file/sources/lesson-1/pages/0001.txt").status_code == 200
    listed = {s["id"]: s for s in client.get(f"/api/p/{project}/sources").json()}
    assert listed["lesson-1"]["folder"] == "French - A2" and "folder" not in listed["lesson-2"]

    # a new folder name in a move is added to the list
    client.patch(f"/api/p/{project}/sources/lesson-2", json={"folder": "Grammar"})
    assert folders(client, project) == ["French - A2", "Grammar"]
    # back to the top level; the folder stays
    r = client.patch(f"/api/p/{project}/sources/lesson-2", json={"folder": None})
    assert r.status_code == 200 and "folder" not in r.json()
    assert last_commit(client, project) == "you: moved book lesson-2 out of its folder"
    assert folders(client, project) == ["French - A2", "Grammar"]

    # rename: every book in it and the list, in one commit
    r = client.patch(f"/api/p/{project}/book-folders/French - A2", json={"name": "French"})
    assert r.status_code == 200 and r.json()["folders"] == ["French", "Grammar"]
    assert last_commit(client, project) == "you: renamed book folder French - A2 to French"
    assert client.get(f"/api/p/{project}/sources/lesson-1").json()["folder"] == "French"
    root = settings.repos_dir / project
    shown = subprocess.run(["git", "-C", str(root), "show", "--name-only", "--format=", "HEAD"], capture_output=True,
                           text=True).stdout.split()  # fmt: skip
    assert sorted(shown) == ["sources/folders.json", "sources/lesson-1/source.json"]
    assert client.patch(f"/api/p/{project}/book-folders/French", json={"name": "Grammar"}).status_code == 409
    assert client.patch(f"/api/p/{project}/book-folders/Nope", json={"name": "X"}).status_code == 404

    # delete: only an empty folder
    assert client.delete(f"/api/p/{project}/book-folders/French").status_code == 409
    assert client.delete(f"/api/p/{project}/book-folders/Grammar").status_code == 204
    assert folders(client, project) == ["French"]
    assert client.delete(f"/api/p/{project}/book-folders/Grammar").status_code == 404

    # errors
    assert client.patch(f"/api/p/{project}/sources/nope", json={"folder": "French"}).status_code == 404
    assert client.patch(f"/api/p/{project}/sources/lesson-1", json={}).status_code == 400
    assert client.patch(f"/api/p/{project}/sources/lesson-1", json={"folder": "x" * 90}).status_code == 400
    assert client.post(f"/api/p/{project}/book-folders", json={"name": " / "}).status_code in (201, 400)
    # renaming the title still works through the same endpoint and keeps the folder
    r = client.patch(f"/api/p/{project}/sources/lesson-1", json={"title": "Leçon 1"})
    assert r.json()["title"] == "Leçon 1" and r.json()["folder"] == "French"


def test_upload_into_a_folder(client, project):
    client.post(f"/api/p/{project}/book-folders", json={"name": "French"})
    meta = upload(client, project, "lesson-3", folder="French")
    assert meta["status"] == "ready" and meta["folder"] == "French"


def test_book_folders_need_login(anon):
    assert anon.get("/api/p/demo/book-folders").status_code == 401
    assert anon.post("/api/p/demo/book-folders", json={"name": "X"}).status_code == 401


def test_short_pdf_gets_no_automatic_guide(client, project):
    st = client.app.state.lh
    st.s.guide_min_pages = 20
    gm = GuideModel()
    use_guide_model(client, gm)
    meta = upload(client, project, "handout", pages=3)
    assert meta["status"] == "ready"
    time.sleep(0.3)
    assert client.get(f"/api/p/{project}/sources/handout/guide").json() == {"status": None}
    listed = client.get(f"/api/p/{project}/sources").json()
    assert "guide" not in listed[0] and gm.calls == []
    # asked for explicitly (⌘K "Rebuild book guide"): it runs
    assert client.post(f"/api/p/{project}/sources/handout/guide", json={"rebuild": True}).status_code == 202
    assert wait_guide(client, project, "handout")["status"] == "done"


def test_long_pdf_still_gets_the_guide(client, project):
    st = client.app.state.lh
    st.s.guide_min_pages = 4
    use_guide_model(client, GuideModel())
    upload(client, project, "book", pages=5)
    assert wait_guide(client, project, "book")["status"] == "done"


def test_short_pdf_skips_the_automatic_intake(client, project):
    st = client.app.state.lh
    upload_book(client, project)  # 6 pages
    ws = st.workspace(project)
    assert P.intake_needed(ws, "book", 0) == "project"
    assert P.intake_needed(ws, "book", 20) is None
    st.s.guide_min_pages = 20
    seen = []
    script = Script(lambda m, i: seen.append(i.instructions) or "Answer.", lambda m, i: seen.append(i.instructions)
                    or "Planning.")  # fmt: skip
    use_model(client, script)
    with Device(client, project) as dev:
        reply, events = dev.chat("quiz me on this handout")
        assert "skill" not in done(events) and "## Intake state" not in seen[0]
        # /plan still runs when asked
        _, events = dev.chat("/plan", chat_id=reply["result"]["chat_id"])
        assert done(events)["skill"] == "plan" and "## Intake state" in seen[1]


def test_tutor_sees_folders_and_upload_dates(client, project):
    upload(client, project, "lesson-1")
    upload(client, project, "notes-a")
    client.patch(f"/api/p/{project}/sources/lesson-1", json={"folder": "French"})
    seen = []
    use_model(client, Script(lambda m, i: seen.append(i.instructions) or "Sure."))
    with Device(client, project) as dev:
        dev.chat("quiz me on everything in the French folder from this week")
    ins = seen[0]
    sources = ins.split("## Sources in this project\n", 1)[1].split("\n\n", 1)[0].splitlines()
    today = time.strftime("%Y-%m-%d", time.gmtime())
    assert sources[0].startswith("- notes-a: ") and "folder" not in sources[0] and f"uploaded {today}" in sources[0]
    assert sources[1].startswith("- lesson-1: ") and sources[1].endswith(f" · folder: French · uploaded {today}")
    # the date comes last, after the cacheable parts
    assert ins.rstrip().endswith(", UTC.") and ins.rindex("## Today") > ins.index("## Sources in this project")
