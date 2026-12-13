"""A book's language for the pronunciations of its highlights: `lang` in source.json, set with PATCH and read (or
guessed from the page text when unset) with GET /api/p/{p}/sources/{id}/lang. Annotation records keep any extra
field, such as a highlight's `pronounce: {lang}`."""

import json
import time

from pdfgen import make_pdf
from test_book_folders import last_commit, upload

from learnhub import tts

SPANISH = [
    "Hola, me llamo Ana y vivo en la casa de mi madre con los perros.",
    "Es una casa grande para una familia, con un jardin y una puerta azul.",
]


def upload_lines(client, project, sid, lines):
    pdf = make_pdf([lines])
    r = client.post(
        f"/api/p/{project}/sources", files={"file": (f"{sid}.pdf", pdf, "application/pdf")}, data={"id": sid}
    )
    assert r.status_code == 202, r.text
    for _ in range(200):
        if client.get(f"/api/p/{project}/sources/{sid}").json()["status"] != "processing":
            return
        time.sleep(0.05)
    raise AssertionError("not ready")


def test_guess_book_lang():
    assert tts.guess_book_lang(" ".join(SPANISH)) == "es"
    assert tts.guess_book_lang("It is legal for one function to call another; it is also legal for a function to "
                               "call itself, and the café is open.") == "en"  # fmt: skip
    assert (
        tts.guess_book_lang("Je ne sais pas ce que vous voulez dans la maison, et il est tard pour une visite.") == "fr"
    )
    assert tts.guess_book_lang("Ich weiß nicht, was du willst. Das ist nicht mein Haus und es ist spät.") == "de"
    assert tts.guess_book_lang("Здравствуйте! Как вас зовут? Меня зовут Анна, я живу в Москве.") == "ru"
    assert tts.guess_book_lang("今日はいい天気ですね。散歩に行きましょうか。駅の前で待っています。") == "ja"
    assert tts.guess_book_lang("") == "en"


def test_lang_guessed_then_set_then_cleared(client, project):
    upload_lines(client, project, "dialogs", SPANISH)
    assert client.get(f"/api/p/{project}/sources/dialogs/lang").json() == {"lang": "es", "guessed": True}
    upload(client, project, "english")  # "… page 1" lines and one French sentence per page
    assert client.get(f"/api/p/{project}/sources/nope/lang").status_code == 404

    r = client.patch(f"/api/p/{project}/sources/dialogs", json={"lang": "pt_br"})
    assert r.status_code == 200 and r.json()["lang"] == "pt-BR" and "sizes" not in r.json()
    assert last_commit(client, project) == "you: set the language of book dialogs to pt-BR"
    on_disk = json.loads(client.get(f"/api/p/{project}/file/sources/dialogs/source.json").text)
    assert on_disk["lang"] == "pt-BR" and on_disk["sizes"]  # next to the rest of the book's metadata
    assert client.get(f"/api/p/{project}/sources/dialogs/lang").json() == {"lang": "pt-BR", "guessed": False}
    listed = {s["id"]: s for s in client.get(f"/api/p/{project}/sources").json()}
    assert listed["dialogs"]["lang"] == "pt-BR" and "lang" not in listed["english"]

    assert client.patch(f"/api/p/{project}/sources/dialogs", json={"lang": "not a language"}).status_code == 400
    assert client.patch(f"/api/p/{project}/sources/dialogs", json={}).status_code == 400

    r = client.patch(f"/api/p/{project}/sources/dialogs", json={"lang": ""})
    assert r.status_code == 200 and "lang" not in r.json()
    assert last_commit(client, project) == "you: cleared the language of book dialogs"
    assert client.get(f"/api/p/{project}/sources/dialogs/lang").json() == {"lang": "es", "guessed": True}


def test_annotation_keeps_pronounce(client, project):
    rec = {"kind": "highlight", "color": "yellow", "anchor": {"page": 1, "quote": "me llamo Ana"},
           "created": "2026-12-13T10:00:00Z", "author": "you"}  # fmt: skip
    path = f"/api/p/{project}/records/annotations/dialogs.jsonl"
    assert client.post(path, json={"op": "add", "id": "ann_1", "record": rec}).status_code == 200
    r = client.post(path, json={"op": "update", "id": "ann_1", "record": {"pronounce": {"lang": "es"}}})
    assert r.status_code == 200, r.text
    line = json.loads(client.get(f"/api/p/{project}/file/annotations/dialogs.jsonl").text.strip())
    assert line["pronounce"] == {"lang": "es"} and line["anchor"]["quote"] == "me llamo Ana"
