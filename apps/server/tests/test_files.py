import subprocess

from learnhub.util import git_blob_sha


def git(settings, project, *args) -> str:
    return subprocess.run(
        ["git", "-C", str(settings.repos_dir / project), *args], capture_output=True, text=True, check=True
    ).stdout


def test_create_project_is_a_git_repo(client, settings):
    r = client.post("/api/projects", json={"title": "Linear Algebra"})
    assert r.status_code == 201
    p = r.json()
    assert p["id"] == "linear-algebra" and p["title"] == "Linear Algebra" and len(p["head"]) == 40
    root = settings.repos_dir / "linear-algebra"
    assert (root / ".git").is_dir() and (root / "PROJECT.md").read_text() == "# Linear Algebra\n"
    assert (
        git(settings, "linear-algebra", "log", "--format=%an|%ae|%s").strip()
        == "you||you: create project Linear Algebra"
    )
    assert client.get("/api/projects").json() == [{"id": "linear-algebra", "title": "Linear Algebra"}]
    # same title again -> a new id; explicit id collisions are refused
    assert client.post("/api/projects", json={"title": "Linear Algebra"}).json()["id"] == "linear-algebra-2"
    assert client.post("/api/projects", json={"title": "x", "id": "linear-algebra"}).status_code == 409
    assert client.post("/api/projects", json={"title": "x", "id": "Bad Id"}).status_code == 400
    assert client.get("/api/p/nope/tree").status_code == 404


def test_versions_and_conflicts(client, project, settings):
    url = f"/api/p/{project}/file/notes/a.md"
    assert client.get(url).status_code == 404
    # no precondition -> 428
    assert client.put(url, content=b"x").status_code == 428
    r = client.put(url, content=b"# A\n", headers={"If-None-Match": "*"})
    assert r.status_code == 201
    sha = r.json()["sha"]
    assert sha == git_blob_sha(b"# A\n") == git(settings, project, "hash-object", "notes/a.md").strip()
    g = client.get(url)
    assert g.content == b"# A\n" and g.headers["etag"] == f'"{sha}"'
    assert g.headers["content-type"].startswith("text/markdown")
    assert client.get(url, headers={"If-None-Match": f'"{sha}"'}).status_code == 304
    # create again -> 412 with the current content
    r = client.put(url, content=b"other", headers={"If-None-Match": "*"})
    assert r.status_code == 412 and r.content == b"# A\n" and r.headers["etag"] == f'"{sha}"'
    # update with the right version (quoted or bare)
    r = client.put(url, content=b"# A v2\n", headers={"If-Match": f'"{sha}"'})
    assert r.status_code == 200
    sha2 = r.json()["sha"]
    # stale version -> 412, current content returned, nothing overwritten
    r = client.put(url, content=b"# stale\n", headers={"If-Match": sha})
    assert r.status_code == 412 and r.content == b"# A v2\n" and r.headers["etag"] == f'"{sha2}"'
    assert client.get(url).content == b"# A v2\n"
    # If-Match on a missing file -> 412, X-Exists: 0
    r = client.put(f"/api/p/{project}/file/notes/missing.md", content=b"x", headers={"If-Match": sha})
    assert r.status_code == 412 and r.headers["x-exists"] == "0"
    # binary round trip
    blob = bytes(range(256)) * 10
    r = client.put(f"/api/p/{project}/file/ink/b1/0001.pkdrawing", content=blob, headers={"If-None-Match": "*"})
    assert r.status_code == 201 and client.get(f"/api/p/{project}/file/ink/b1/0001.pkdrawing").content == blob


def test_tree(client, project):
    client.put(f"/api/p/{project}/file/notes/x/y.md", content=b"y", headers={"If-None-Match": "*"})
    t = client.get(f"/api/p/{project}/tree").json()
    paths = [e["path"] for e in t]
    assert paths == [".gitattributes", "PROJECT.md", "memory/MEMORY.md", "notes/x/y.md"]
    assert {"path": "notes/x/y.md", "sha": git_blob_sha(b"y"), "size": 1} in t
    assert [e["path"] for e in client.get(f"/api/p/{project}/tree?prefix=notes").json()] == ["notes/x/y.md"]


def test_bad_paths(client, project):
    for bad in ["../x", ".git/config", "a/../../b", "a//b"]:
        r = client.put(f"/api/p/{project}/file/{bad}", content=b"x", headers={"If-None-Match": "*"})
        assert r.status_code in (400, 404, 405), (bad, r.status_code)  # the client may normalize dots
    assert client.get(f"/api/p/{project}/file/.git/HEAD").status_code == 400


def test_delete(client, project, settings):
    url = f"/api/p/{project}/file/notes/gone/d.md"
    sha = client.put(url, content=b"d", headers={"If-None-Match": "*"}).json()["sha"]
    assert client.delete(url).status_code == 428
    assert client.delete(url, headers={"If-Match": "0" * 40}).status_code == 412
    assert client.delete(url, headers={"If-Match": sha}).status_code == 204
    assert client.get(url).status_code == 404
    assert not (settings.repos_dir / project / "notes").exists()  # empty folders go too
    assert client.delete(url, headers={"If-Match": sha}).status_code == 404
    assert "notes/gone/d.md" not in git(settings, project, "ls-files")


def test_each_edit_committed_when_quiet_is_zero(client, project, settings):
    client.put(f"/api/p/{project}/file/notes/a.md", content=b"a", headers={"If-None-Match": "*"})
    h = client.get(f"/api/p/{project}/history").json()
    assert h["pending"] == []
    c = h["commits"][0]
    assert c["author"] == "you" and c["message"] == "you: note a" and c["files"] == ["notes/a.md"]
    assert git(settings, project, "status", "--porcelain") == ""
