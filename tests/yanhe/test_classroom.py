"""End-to-end local routes with stand-in writers and isolated lecture/path stores."""

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio

from deeptutor.api.routers import mastery_path as paths
from deeptutor.api.routers import yanhe
from deeptutor.capabilities.mastery import tools
from deeptutor.learning.models import PendingQuestion, RepetitionState
from deeptutor.learning.service import LearningService
from deeptutor.learning.storage import LearningStore
from deeptutor.yanhe import classroom, classroom_writer as writer, library as lib, timing

pytestmark = pytest.mark.asyncio
RESULT = json.dumps({"points": [
    {"name": "闭球套定理", "type": "memory", "assessment_capacity": 2, "cue": 1},
    {"name": "验证完备性", "type": "procedure", "assessment_capacity": 3, "cue": 2},
]})


@pytest_asyncio.fixture
async def setup(monkeypatch, tmp_path):
    folder = tmp_path / "yanhe"
    store = LearningStore(tmp_path / "test-mastery")
    monkeypatch.setattr(lib, "root", lambda: folder)
    monkeypatch.setattr(classroom, "LearningStore", lambda: store)
    monkeypatch.setattr(paths, "LearningStore", lambda: store)
    monkeypatch.setattr(paths, "_cancel_active_learning_turn", AsyncMock())
    monkeypatch.setattr(tools, "_new_service", lambda: LearningService(store))
    monkeypatch.setattr(yanhe, "get_current_user", lambda: SimpleNamespace(is_admin=True))
    monkeypatch.setattr(writer, "_tutor_outline", AsyncMock(return_value=RESULT))
    monkeypatch.setattr(writer, "_codex_outline", AsyncMock(return_value=RESULT))
    app = FastAPI()
    app.include_router(yanhe.router, prefix="/api")
    app.include_router(paths.router, prefix="/api")
    with lib.database(folder, write=True) as db:
        cid = lib.course(db, "数学")
        lectures = []
        for i in range(23):
            lid = lib.lecture(db, cid, str(i), str(i), date=f"{i:03}")
            lib.set_contents(db, lid, [
                {"start": 1, "end": 8, "text": "闭求套", "corrected": "闭球套"},
                {"start": 9, "end": 17, "text": "完备性"},
            ], [{"start": 1, "title": "闭球套定理"}])
            lectures.append(lid)
        db.execute("INSERT INTO materials VALUES(?,?,?,?,?,?)",
                   (lib.uid(), cid, "讲义", "file", 10, json.dumps(["资料内容"])))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://localhost/api/") as client:
        create = await client.post("/classroom", json={
            "course_id": cid, "llm_selection": {"profile_id": "p", "model_id": "tutor"}
        })
        assert create.status_code == 200, create.text
        yield client, create.json()["path_id"], store, lectures
    for task in list(classroom._tasks):
        task.cancel()
    await asyncio.gather(*list(classroom._tasks), return_exceptions=True)


async def run(client, pid, **values):
    result = await client.post(f"/classroom/{pid}", json={"engine": "tutor", **values})
    assert result.status_code == 200, result.text
    await asyncio.gather(*list(classroom._tasks))
    return (await client.get(f"/classroom/{pid}")).json()


async def test_waiting_and_studied_selection(setup):
    client, pid, store, lids = setup
    status = await tools.MasteryStatusTool().execute(_mastery_path_id=pid)
    assert "Wait for the learner" in json.loads(status.content)["message"]
    assert json.loads(status.content)["status"] == "awaiting_lectures"
    assert (await client.get(f"/classroom/{pid}")).json()["pending"] == []
    assert (await client.get(f"/classroom/{pid}", headers={"origin": "https://example.com"})).status_code == 403
    with lib.database(lib.root(), write=True) as db:
        lib.set_study_status(db, lids[0], "no_class")
        lib.set_study_status(db, lids[1], "studied")
        timing.change(db, lib.get(db, "lectures", lids[1]), revision=1, action="adjust", delta=5)
    result = await run(client, pid)
    assert result["job"]["errors"] == []
    data = store.load(pid)
    assert [m.name for m in data.modules] == ["第 2 讲"]
    chapter = data.modules[0]
    assert [kp.assessment_capacity for kp in chapter.knowledge_points] == [2, 3]
    assert data.classroom.chapters[chapter.id].starts[chapter.knowledge_points[0].id] == 1
    assert data.mastery_levels == {}
    payload, selection = writer._tutor_outline.await_args.args
    assert payload["cues"][0] == (1, "闭球套")
    assert "资料内容" in payload["materials"] and "闭球套定理" in str(payload["timeline"])
    assert selection["model_id"] == "tutor"
    assert (await client.post(f"/classroom/{pid}", json={"engine": "tutor"})).status_code == 409
    with lib.database(lib.root(), write=True) as db:
        lib.set_study_status(db, lids[1], "no_class")
    assert not (await client.get(f"/classroom/{pid}")).json()["pending"]
    assert len(store.load(pid).modules) == 1


async def test_late_insertion_does_not_reset_active_point(setup):
    client, pid, store, lids = setup
    with lib.database(lib.root(), write=True) as db:
        for i in (0, 2):
            lib.set_study_status(db, lids[i], "studied")
    await run(client, pid, engine="codex")
    with store.transaction(pid) as tx:
        p = tx.progress
        m = p.modules[1]
        point = m.knowledge_points[0].id
        focus = m.knowledge_points[1].id
        p.current_module_id, p.current_kp_index = m.id, 1
        p.mastery_levels[point] = 1
        p.repetition_states[point] = RepetitionState(next_review_at=77777777)
        p.pending_question = PendingQuestion(
            question_id="active", module_id=m.id, knowledge_point_id=focus,
            prompt="What?", expected_answer="3"
        )
        tx.touch()
    with lib.database(lib.root(), write=True) as db:
        lib.set_study_status(db, lids[1], "studied")
    await run(client, pid)
    p = store.load(pid)
    assert [mod.name for mod in p.modules] == ["第 1 讲", "第 2 讲", "第 3 讲"]
    assert m.id == p.modules[2].id == p.current_module_id
    assert p.current_kp_index == 1
    assert p.pending_question.knowledge_point_id == focus
    assert p.repetition_states[point].next_review_at == 77777777
    assert p.mastery_levels[point] == 1
    assert writer._codex_outline.await_count == 2
    assert writer._tutor_outline.await_count == 1


async def test_recheck_after_generation_and_retry_one(setup, monkeypatch):
    client, pid, store, lids = setup
    with lib.database(lib.root(), write=True) as db:
        for lid in lids[:3]:
            lib.set_study_status(db, lid, "studied")

    async def during(payload, _selection):
        if payload["lecture"] == "0":
            with lib.database(lib.root(), write=True) as db:
                lib.set_study_status(db, lids[0], "unmarked")
        if payload["lecture"] == "1":
            return RESULT.replace('"cue": 2', '"cue": 666')
        return RESULT

    monkeypatch.setattr(writer, "_tutor_outline", during)
    status = await run(client, pid)
    assert len(status["job"]["errors"]) == 2
    assert status["pending"] == [lids[1]]
    assert [m.name for m in store.load(pid).modules] == ["第 3 讲"]
    status = await run(client, pid, engine="codex", lecture_id=lids[1])
    assert status["pending"] == [] and status["job"]["engine"] == "codex"
    assert [m.name for m in store.load(pid).modules] == ["第 2 讲", "第 3 讲"]


async def test_long_course_edit_retains_anchors_and_regular_limit(setup):
    client, pid, store, lids = setup
    with lib.database(lib.root(), write=True) as db:
        for lid in lids:
            lib.set_study_status(db, lid, "studied")
    state = await run(client, pid)
    assert not state["job"]["errors"]
    data = store.load(pid)
    assert len(data.modules) == 23
    modules = [m.model_dump(mode="json") for m in data.modules[1:]]
    modules[-1]["knowledge_points"][0]["name"] = "完备性判定"
    response = await client.put(f"/topics/{pid}/map", json={
        "expected_revision": data.version, "modules": modules
    })
    assert response.status_code == 200, response.text
    restored = store.load(pid)
    assert len(restored.modules) == len(restored.classroom.chapters) == 22
    assert restored.modules[-1].knowledge_points[0].name == "完备性判定"
    assert data.modules[0].id not in restored.classroom.chapters
    assert data.modules[-1].id in restored.classroom.chapters
    empty = await client.put(f"/topics/{pid}/map", json={
        "expected_revision": restored.version, "modules": []
    })
    assert empty.status_code == 200, empty.text
    assert not store.load(pid).classroom.chapters
    ordinary = await paths.create_topic(paths.ConfirmTopicRequest(name="普通", goal="普通"))
    response = await client.put("/topics/" + ordinary["path_id"] + "/map", json={"modules": modules})
    assert response.status_code == 422
    assert "20" in response.text


async def test_single_retry_retains_other_errors_and_blocks_duplicate_requests(setup, monkeypatch):
    client, pid, store, lids = setup
    with lib.database(lib.root(), write=True) as db:
        for lid in lids[:2]:
            lib.set_study_status(db, lid, "studied")
    monkeypatch.setattr(writer, "_codex_outline", AsyncMock(return_value="malformed"))
    state = await run(client, pid, engine="codex")
    assert [e["number"] for e in state["job"]["errors"]] == [1, 2]
    assert writer._tutor_outline.await_count == 0
    wait = asyncio.Event()

    async def delayed(payload, selection):
        await wait.wait()
        return RESULT

    monkeypatch.setattr(writer, "_tutor_outline", delayed)
    body = {"engine": "tutor", "lecture_id": lids[1]}
    assert (await client.post(f"/classroom/{pid}", json=body)).status_code == 200
    assert (await client.post(f"/classroom/{pid}", json=body)).status_code == 409
    wait.set()
    await asyncio.gather(*list(classroom._tasks))
    state = (await client.get(f"/classroom/{pid}")).json()
    assert state["pending"] == [lids[0]]
    assert [e["number"] for e in state["job"]["errors"]] == [1]
    assert len(store.load(pid).modules) == 1


async def test_explicit_frame_reading_and_content_change(setup, monkeypatch, tmp_path):
    client, pid, store, lids = setup
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"test")
    with lib.database(lib.root(), write=True) as db:
        lib.set_study_status(db, lids[0], "studied")
        lib.register(db, lib.root(), lids[0], "screen", video, False)
    image = AsyncMock(return_value="board")
    monkeypatch.setattr(writer.rebuild, "_board", image)

    async def revise(payload):
        with lib.database(lib.root(), write=True) as db:
            timing.change(db, lib.get(db, "lectures", lids[0]), revision=1, action="adjust", delta=2)
        return RESULT

    monkeypatch.setattr(writer, "_codex_outline", revise)
    state = await run(client, pid, engine="codex")
    assert state["pending"] == [lids[0]]
    assert not store.load(pid).modules and image.await_count == 0
    state = await run(client, pid, use_frames=True)
    assert not state["job"]["errors"] and image.await_count == 2
    assert image.await_args_list[0].args == (video, 3)
    assert len(writer._tutor_outline.await_args.args[0]["boards"]) == 2
