"""Isolated, offline playback and evidence tests for the lecture tutor."""

from __future__ import annotations

import asyncio
import json
from unittest.mock import AsyncMock, Mock

import pytest

from deeptutor.yanhe import library as lib
from deeptutor.yanhe import tutor


@pytest.fixture
def library(tmp_path):
    folder = tmp_path / "replays"
    with lib.database(folder, write=True) as db:
        cid = lib.course(db, "泛函分析")
        first = lib.lecture(db, cid, "紧算子", date="2026-09-01")
        second = lib.lecture(db, cid, "弱收敛", date="2026-09-08")
        other = lib.course(db, "其他课程")
        private = lib.lecture(db, other, "限定其他课程")
        lib.set_contents(
            db,
            first,
            [{"start": 42, "end": 55, "text": "紧算子将有界集映为相对紧集。"}],
            [
                {
                    "start": 20,
                    "title": "预备知识",
                    "summary": "定义",
                    "children": [{"start": 42, "title": "紧性"}],
                }
            ],
        )
        lib.set_contents(
            db,
            second,
            [
                {"start": 0, "end": 15, "text": "两分钟前的内容"},
                {
                    "start": 126.5,
                    "end": 130,
                    "text": "巴拿和空间",
                    "corrected": "巴拿赫空间",
                    "board": "T:X→Y",
                },
                {"start": 148, "end": 157, "text": "对弱收敛列考察它的像。"},
                {"start": 172, "end": 204, "text": "尚未播放的内容"},
            ],
            [{"start": 105, "title": "本节定理", "summary": "先证明引理"}],
        )
        lib.set_contents(db, private, [{"start": 0, "end": 50, "text": "紧算子的私有数据"}])
        for course, name, pages in [
            (cid, "教材.pdf", ["首页", "第二页的紧算子"]),
            (other, "其他.pdf", ["私有数据"]),
        ]:
            db.execute(
                "INSERT INTO materials VALUES (?,?,?,?,?,?)",
                (lib.uid(), course, name, "test.pdf", 8, lib.encode(pages)),
            )
        for lid, start, note in [(first, 42, "紧算子记号"), (private, 6, "紧算子的私有数据")]:
            db.execute(
                "INSERT INTO bookmarks VALUES (?,?,?,?,?,?)",
                (lib.uid(), lid, start, None, note, "疑问"),
            )
        for key, answer in [(first, "其他课次回答"), (second, "上次回答"), (private, "私有数据")]:
            db.execute(
                "INSERT INTO turns(lecture,position,question,answer,refs,created) VALUES(?,?,?,?,?,0)",
                (key, 48, "上次提问", answer, "[]"),
            )
    return folder, first, second, private


@pytest.fixture
def model(monkeypatch):
    complete = AsyncMock()
    monkeypatch.setattr("deeptutor.services.llm.complete", complete)
    return complete


def _request(model, index=0):
    return json.loads(model.await_args_list[index].kwargs["prompt"])


@pytest.mark.asyncio
async def test_snapshot_is_current_lecture_only_and_reopens_at_the_same_time(library, model):
    folder, _, lid, _ = library

    async def reply(**kwargs):
        with lib.database(folder, write=True) as db:
            db.execute("UPDATE lectures SET position=850 WHERE id=?", (lid,))
        return "用连续线性泛函检验即可。【#1】【#1】【#999】"

    model.side_effect = reply
    item = await tutor.ask(folder, lid, 150.25, "  这一行是什么意思？  ")
    payload = _request(model)
    context = payload["context"]
    assert context["position"] == 150.25 and context["time"] == "02:30"
    assert context["course"] == "泛函分析" and context["lecture"] == "L2"
    assert context["history"] == [{"position": 48, "question": "上次提问", "answer": "上次回答"}]
    assert [c["start"] for c in context["cues"]] == [126.5, 148]
    assert context["cues"][0]["corrected"] == "巴拿赫空间"
    assert context["cues"][0]["board"] == "T:X→Y"
    assert context["outline"][0]["title"] == "本节定理"
    assert context["current"]["chapter"] == "本节定理"
    assert payload["question"] == "这一行是什么意思？"
    assert all(
        word not in str(payload)
        for word in ("其他课程", "两分钟前", "尚未播放", "其他课次回答", "第二页的紧算子")
    )
    assert item["lecture"] == lid and item["position"] == 150.25
    assert item["refs"] == [{"lecture": lid, "title": "弱收敛", "start": 150.25}]
    assert "【#" not in item["answer"] and "02:30" in item["answer"]
    with lib.database(folder) as db:
        row = lib.detail(db, lid)
        assert row["position"] == 850
        assert row["turns"][-1] == item
    model.assert_awaited_once()


def test_material_search_and_page_share_one_persisted_reference(library):
    folder, _, lid, _ = library
    turn, _ = tutor._snapshot(folder, lid, 150, False)
    page = turn.lookup({"tool": "material", "material": "M1", "page": 2})
    hits = turn.lookup({"tool": "search", "query": "第二页"})["hits"]
    assert hits[0]["ref"] == page["ref"] and hits[0]["material"] == "M1"
    answer, refs = turn.citations(f"教材【#{page['ref']}】【#{page['ref']}】【#999】")
    assert len(refs) == 1 and refs[0]["page"] == 2 and refs[0]["title"] == "教材.pdf"
    assert "〔1〕" in answer and "999" not in answer
    turn.save("问题", answer, refs)
    with lib.database(folder) as db:
        assert lib.detail(db, lid)["turns"][-1]["refs"] == refs


@pytest.mark.asyncio
async def test_two_rounds_of_course_tools_and_grounded_refs(library, model):
    folder, first, lid, _ = library
    model.side_effect = [
        lib.encode(
            {
                "calls": [
                    {"tool": "search", "query": "紧算子"},
                    {"tool": "outline", "lecture": "L1"},
                    {"tool": "material", "material": "M1", "page": 2},
                ]
            }
        ),
        lib.encode(
            {
                "calls": [
                    {"tool": "transcript", "lecture": "L1", "start": 40},
                    {"tool": "bookmarks", "query": "紧算子"},
                ]
            }
        ),
        "定义见【#5】，教材第 2 页也给出了定义。",
    ]
    answer = await tutor.ask(folder, lid, 150, "请查上周给出的定义")
    payload = _request(model, 2)
    results = [r["result"] for r in payload["results"]]
    assert len(results) == 5
    assert "私有数据" not in str(payload)
    assert "其他课次回答" not in str(payload)
    assert results[0]["hits"][0]["lecture"] == "L1"
    assert results[1]["outline"][0]["children"][0]["title"] == "紧性"
    assert results[2]["text"] == "第二页的紧算子"
    assert results[3]["cues"][0]["text"] == "紧算子将有界集映为相对紧集。"
    assert results[4]["bookmarks"][0]["text"] == "疑问 紧算子记号"
    assert answer["refs"] == [{"lecture": first, "title": "紧算子", "start": 42}]
    with lib.database(folder) as db:
        assert len(lib.detail(db, first)["turns"]) == 1


@pytest.mark.asyncio
async def test_tools_cannot_read_other_courses_or_paths(library, model, monkeypatch):
    folder, _, lid, private = library
    capture = Mock()
    monkeypatch.setattr(tutor, "capture_frame", capture)
    model.side_effect = [
        lib.encode(
            {
                "calls": [
                    {"tool": "transcript", "lecture": private},
                    {"tool": "frame", "lecture": "L3", "path": "outside.mp4"},
                    {"tool": "material", "material": "M2", "page": 1},
                ]
            }
        ),
        lib.encode(
            {
                "calls": [
                    {"tool": "material", "material": "M1", "page": -1},
                    {"tool": "transcript", "lecture": "L1", "start": -1},
                    {"tool": "exec", "command": "unexpected"},
                ]
            }
        ),
        "该内容未提供。",
    ]
    await tutor.ask(folder, lid, 150, "检查资料", use_frames=True)
    payload = _request(model, 2)
    assert all("error" in r["result"] for r in payload["results"])
    assert "私有数据" not in str(payload)
    capture.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("allowed", [False, True])
async def test_frames_are_on_demand_and_limited_to_one(library, model, monkeypatch, allowed):
    folder, _, lid, _ = library
    video = folder / "lecture.mp4"
    video.touch()
    with lib.database(folder, write=True) as db:
        lib.register(db, folder, lid, "screen", video, False)
    capture = Mock(return_value="data:image/jpeg;base64,ZmFrZQ==")
    monkeypatch.setattr(tutor, "capture_frame", capture)
    model.side_effect = [
        lib.encode({"calls": [{"tool": "frame"}, {"tool": "frame", "start": 128}]}),
        "这一步用到了有界性。",
    ]
    await tutor.ask(folder, lid, 150, "看看板书", use_frames=allowed)
    assert "image_data" not in model.await_args_list[0].kwargs
    if allowed:
        capture.assert_called_once_with(video, 150)
        assert model.await_args.kwargs["image_data"] == "ZmFrZQ=="
        assert model.await_args.kwargs["image_mime_type"] == "image/jpeg"
    else:
        capture.assert_not_called()
        assert "image_data" not in model.await_args.kwargs
    with lib.database(folder) as db:
        turns = lib.detail(db, lid)["turns"]
        assert "ZmFrZQ==" not in str(turns)


@pytest.mark.asyncio
async def test_no_duplicate_or_empty_turn_on_tool_exhaustion_cancellation_or_invalid_input(
    library, model
):
    folder, _, lid, _ = library
    model.return_value = '{"calls":[{"tool":"outline"}]}'
    with pytest.raises(ValueError, match="未完成"):
        await tutor.ask(folder, lid, 4, "测试")
    assert model.await_count == 3
    model.side_effect = asyncio.CancelledError()
    with pytest.raises(asyncio.CancelledError):
        await tutor.ask(folder, lid, 4, "测试")
    for t, q in [(float("nan"), "问题"), (-1, "问题"), (1, " ")]:
        with pytest.raises(ValueError):
            await tutor.ask(folder, lid, t, q)
    with lib.database(folder) as db:
        assert len(lib.detail(db, lid)["turns"]) == 1


@pytest.mark.asyncio
async def test_inline_tool_examples_are_ordinary_answers(library, model):
    folder, _, lid, _ = library
    model.return_value = '示例为 {"calls":[{"tool":"frame"}]}。'
    item = await tutor.ask(folder, lid, 36, "介绍调用示例")
    model.assert_awaited_once()
    assert item["answer"] == model.return_value
    assert item["refs"] == []
    assert item["position"] == 36


def test_frame_permission_is_only_for_the_open_lecture(library, monkeypatch):
    folder, first, lid, _ = library
    video = folder / "another.mp4"
    video.touch()
    with lib.database(folder, write=True) as db:
        lib.register(db, folder, first, "screen", video, False)
    capture = Mock()
    monkeypatch.setattr(tutor, "capture_frame", capture)
    turn, _ = tutor._snapshot(folder, lid, 130, True)
    assert "error" in turn.lookup({"tool": "frame", "lecture": "L1"})
    capture.assert_not_called()
