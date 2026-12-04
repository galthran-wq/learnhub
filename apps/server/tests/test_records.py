import json


def lines(client, project, path):
    return [json.loads(x) for x in client.get(f"/api/p/{project}/file/{path}").text.splitlines()]


def test_record_ops(client, project):
    url = f"/api/p/{project}/records/annotations/sicp.jsonl"
    hl = {"source": "sicp", "kind": "highlight", "target": {"page": 3, "quote": {"exact": "recursion"}}}
    r = client.post(url, json={"op": "add", "id": "ann_1", "record": hl})
    assert r.status_code == 200, r.text
    assert r.json()["results"][0]["record"] == {"id": "ann_1", **hl}
    client.post(url, json={"op": "add", "id": "ann_2", "record": {**hl, "color": "blue"}})
    assert [x["id"] for x in lines(client, project, "annotations/sicp.jsonl")] == ["ann_1", "ann_2"]
    # one record per line, id first
    raw = client.get(f"/api/p/{project}/file/annotations/sicp.jsonl").text
    assert raw.count("\n") == 2 and raw.startswith('{"id": "ann_1"')
    # update merges shallowly
    r = client.post(url, json={"op": "update", "id": "ann_1", "record": {"body": "nice"}})
    assert r.json()["results"][0]["record"]["body"] == "nice"
    assert lines(client, project, "annotations/sicp.jsonl")[0]["target"]["page"] == 3
    # add with an existing id replaces (retries from an outbox are safe)
    client.post(url, json={"op": "add", "id": "ann_2", "record": {**hl, "color": "green"}})
    assert [x.get("color") for x in lines(client, project, "annotations/sicp.jsonl")] == [None, "green"]
    # delete; deleting again is fine
    r = client.post(url, json={"op": "delete", "id": "ann_1"})
    assert r.json()["results"][0]["deleted"] is True
    assert client.post(url, json={"op": "delete", "id": "ann_1"}).json()["results"][0]["deleted"] is False
    assert [x["id"] for x in lines(client, project, "annotations/sicp.jsonl")] == ["ann_2"]


def test_record_batch_is_all_or_nothing(client, project):
    url = f"/api/p/{project}/records/collections/vocab.jsonl"
    ops = [
        {"op": "add", "id": "voc_1", "record": {"term": "a"}},
        {"op": "add", "id": "voc_2", "record": {"term": "b"}},
        {"op": "update", "id": "voc_1", "record": {"meaning_mine": "first"}},
    ]
    r = client.post(url, json={"ops": ops})
    assert r.status_code == 200 and len(r.json()["results"]) == 3
    bad = [{"op": "delete", "id": "voc_1"}, {"op": "update", "id": "voc_missing", "record": {"x": 1}}]
    assert client.post(url, json={"ops": bad}).status_code == 404
    assert [x["id"] for x in lines(client, project, "collections/vocab.jsonl")] == ["voc_1", "voc_2"]


def test_record_validation(client, project):
    base = f"/api/p/{project}/records"
    assert client.post(f"{base}/notes/a.jsonl", json={"op": "add", "id": "x", "record": {}}).status_code == 400
    assert client.post(f"{base}/annotations/a.jsonl", json={"op": "nope", "id": "x"}).status_code == 400
    assert client.post(f"{base}/annotations/a.jsonl", json={"op": "add", "id": "x"}).status_code == 400
    r = client.post(f"{base}/annotations/a.jsonl", json={"op": "add", "id": "x", "record": {"id": "y"}})
    assert r.status_code == 400


def test_record_commit_message(client, project):
    url = f"/api/p/{project}/records/annotations/sicp.jsonl"
    client.post(url, json={"ops": [{"op": "add", "id": f"a{i}", "record": {"kind": "highlight"}} for i in range(3)]})
    msg = client.get(f"/api/p/{project}/history").json()["commits"][0]["message"]
    assert msg == "you: 3× annotation added"
