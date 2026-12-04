"""Collections (M8): collection_upsert deduplicates on the normalized term, through record ops."""

import json

from tutor_util import Device, Script, tool_returns, upload_book, use_model

from learnhub.tutor.tools import norm_term


def test_norm_term():
    assert norm_term("  S'en   ALLER! ") == norm_term("s'en aller") == "s'en aller"
    assert norm_term("«Straße»") == "strasse"
    assert norm_term("ﬁn") == "fin"


def test_collection_dedup(client, project):
    upload_book(client, project)
    script = Script(
        [("collection_upsert", {"name": "vocab", "items": [
            {"term": "s'en aller", "translation": "to leave", "tags": ["verb"],
             "first_seen": {"source": "book", "page": 2, "quote": "That is called recursion"}},
            {"term": "la récursion", "gloss": "a function calling itself"}]})],
        [("collection_upsert", {"name": "vocab", "items": [
            {"term": "  S'en   aller!", "translation": "something else", "example": "Je m'en vais.",
             "tags": ["verb", "pronominal"]},
            {"term": "La Récursion"}, {"term": "le cas de base"}]})],
        [("collection_find", {"name": "vocab", "query": "aller"}), ("collection_find", {"name": "vocab"})],
        "Your list is up to date.",
    )  # fmt: skip
    use_model(client, script)
    with Device(client, project) as dev:
        dev.chat("keep my vocabulary list")
    r1 = tool_returns(script.seen[1][0])["collection_upsert"][0]
    assert r1["added"] == ["s'en aller", "la récursion"] and r1["merged"] == []
    r2 = tool_returns(script.seen[2][0])["collection_upsert"][0]
    assert r2["added"] == ["le cas de base"] and r2["merged"] == ["  S'en   aller!", "La Récursion"]
    items = [json.loads(x) for x in client.get(f"/api/p/{project}/file/collections/vocab.jsonl").text.splitlines()]
    assert len(items) == 3
    aller = items[0]
    assert aller["id"].startswith("col_") and aller["term"] == "s'en aller"
    assert aller["translation"] == "to leave"  # existing fields are kept
    assert aller["example"] == "Je m'en vais."  # empty fields are filled
    assert aller["tags"] == ["verb", "pronominal"]
    assert aller["first_seen"] == {"source": "book", "page": 1, "quote": "That is called recursion"}  # verified
    assert aller["author"] == "ai" and aller["added"]
    found = tool_returns(script.seen[3][0])["collection_find"]
    assert [i["term"] for i in found[0]["items"]] == ["s'en aller"]
    assert found[1]["count"] == 3
    # record ops: one commit for the turn, with the collection in it
    ai = [c for c in client.get(f"/api/p/{project}/history").json()["commits"] if c["author"] == "ai"]
    assert len(ai) == 1 and "collections/vocab.jsonl" in ai[0]["files"]
