"""Project routes exercise the real store with a simulated tutor and no live credentials."""

from __future__ import annotations

import json

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from deeptutor.api.routers import mastery_projects as routes
from deeptutor.learning.models import KnowledgePoint, LearningModule, TopicMetadata
from deeptutor.learning.project_workspace import _parts
from deeptutor.learning.service import LearningService
from deeptutor.learning.storage import LearningStore
from deeptutor.services.llm import factory
from deeptutor.services.model_selection import runtime

URL = "/course/p"


@pytest.fixture
def project(tmp_path, monkeypatch):
    store = LearningStore(tmp_path)
    kp = KnowledgePoint(
        id="p",
        name="证明",
        type="procedure",
        module_id="m",
        project={"question": "如何证明？", "review": True},
    )
    LearningService(store).create_topic(
        "course",
        name="数学",
        modules=[LearningModule(id="m", name="第一章", order=0, knowledge_points=[kp])],
        metadata=TopicMetadata(path_id="course", goal="完成证明"),
        sources=[],
    )
    monkeypatch.setattr(routes, "LearningStore", lambda: store)
    monkeypatch.setattr(runtime, "resolve_llm_config_for_selection", lambda selection: selection)
    requests = []

    async def answer(cfg, **kwargs):
        data = json.loads(kwargs["prompt"])
        requests.append((cfg, data, kwargs["system_prompt"]))
        return json.dumps(
            dict(
                reply="从定义入手。",
                summary="已确认第一步。",
                score=0,
                anchors=[
                    dict(part="1", quote="return x", safe=True),
                    dict(part="1", quote="not here", safe=True),
                    dict(part="1", quote="错误", safe=False),
                    dict(part="99", quote="return x", safe=True),
                ],
            )
        )

    monkeypatch.setattr(factory, "complete_with_config", answer)
    app = FastAPI()
    app.include_router(routes.router)
    with TestClient(app) as client:
        yield client, store, requests


def upload(client, revision=0, data=b"return x"):
    response = client.post(
        URL + "/upload", data={"revision": revision}, files=[("files", ("代码.py", data))]
    )
    assert response.status_code == 200, response.text
    return response.json()["versions"][0]["id"]


def test_project_route_contract(project):
    client, store, requests = project
    assert client.get("/course").json()["projects"][0]["kp_id"] == "p"
    assert client.get(URL).json()["question"] == "如何证明？"
    version = upload(client)
    assert not requests
    file = client.get(f"{URL}/{version}/files/0")
    assert (
        file.content == b"return x" and file.headers["content-type"] == "application/octet-stream"
    )
    cfg = {"profile_id": "one", "model_id": "two"}
    cmd = dict(version_id=version, llm_selection=cfg)
    response = client.post(URL, json=dict(cmd, action="chat", message="提示", revision=1))
    assert response.status_code == 200, response.text
    assert requests[0][0] == cfg and "不打分" in requests[0][2]
    assert response.json()["versions"][0]["score"] is None
    assert client.post(URL, json=dict(cmd, action="master", revision=2)).status_code == 422
    grade = client.post(URL, json=dict(cmd, action="grade", revision=2)).json()
    assert grade["versions"][0]["score"] == 0
    assert grade["versions"][0]["anchor_count"] == 1 and not grade["mastered"]
    assert "anchors" not in grade["versions"][0]
    state = client.post(URL, json=dict(cmd, action="master", revision=3)).json()
    assert state["review_version_id"] == version
    anchor = store.load("course").project_mastery["p"].anchors[0]
    assert "代码.py" in anchor.location and anchor.quote == "return x"
    assert client.post(URL, json=dict(cmd, action="delete", revision=4)).status_code == 422
    assert client.post(URL, json=dict(action="revoke", revision=2)).status_code == 409
    assert not client.post(URL, json=dict(action="revoke", revision=4)).json()["mastered"]
    assert not client.post(URL, json=dict(cmd, action="delete", revision=5)).json()["versions"]
    assert client.get(f"{URL}/{version}/files/0").status_code == 404


def test_partial_material_invalid_score_and_wrong_revision_do_not_commit(project, monkeypatch):
    client, store, requests = project
    version = upload(client, data=b"\x00\x01")
    assert (
        client.post(URL, json=dict(action="grade", version_id=version, revision=1)).status_code
        == 422
    )
    assert not requests
    next_version = upload(client, 1)

    async def invalid(*a, **kw):
        return '{"reply":"无效","score":true}'

    monkeypatch.setattr(factory, "complete_with_config", invalid)
    assert (
        client.post(URL, json=dict(action="grade", version_id=next_version, revision=2)).status_code
        == 422
    )
    state = client.get(URL).json()
    assert not state["messages"] and state["revision"] == 2
    assert (
        client.post(
            URL, json=dict(action="chat", revision=2, message="hi", main_ids=["1"] * 7)
        ).status_code
        == 422
    )


def test_pdf_page_and_code_line_locators():
    import pymupdf

    with pymupdf.open() as doc:
        doc.new_page().insert_text((72, 72), "First")
        doc.new_page().insert_text((72, 72), "Second")
        raw = doc.tobytes()
    assert list(_parts("P.pdf", raw))[1] == ("P.pdf 第 2 页", "Second")
    assert list(_parts("P.py", b"first\n" * 40 + b"second"))[-1] == ("P.py 第 41–41 行", "second")
