"""Offline lecture reconstruction with synthetic captions and optional media."""

from __future__ import annotations

import asyncio
import base64
from contextlib import nullcontext
import io
import json
import math
import subprocess
from types import SimpleNamespace
from unittest.mock import AsyncMock
import wave

import pytest

from deeptutor.yanhe import rebuild as rb


def test_caption_readers_preserve_time_content_order_and_formula_symbols():
    srt = (
        "\ufeff1\r\n00:01:02,500 --> 00:01:03,200\r\n第一行\r\n第二行\r\n"
        "2\r\n00:01:03,215 --> 00:01:05,400\r\n0 < x < 1\r\n"
    )
    assert rb.parse_subtitles(srt) == [
        {"start": 62.5, "end": 63.2, "text": "第一行 第二行"},
        {"start": 63.215, "end": 65.4, "text": "0 < x < 1"},
    ]
    vtt = """WEBVTT

NOTE later
00:00.000 --> 00:02.000
ignored

example
01:02.5 --> 01:07.2 position:20%
<v Prof><c.green>定理</c> <01:03.000>x &lt; y

00:01.03 --> 00:03.040
<i>预备知识</i>
"""
    assert rb.parse_subtitles(vtt) == [
        {"start": 1.03, "end": 3.04, "text": "预备知识"},
        {"start": 62.5, "end": 67.2, "text": "定理 x < y"},
    ]


@pytest.mark.parametrize(
    "data", ["no subtitles", "00:03.0 --> 00:01.1\ntext", "00:01.0 --> 00:02.0\n" + "x" * 1201]
)
def test_reject_invalid_subtitles(data):
    with pytest.raises(ValueError):
        rb.parse_subtitles(data)


def cues(count=3):
    return [{"start": i * 12.0, "end": i * 12.0 + 2.0, "text": "巴拿和空间"} for i in range(count)]


def test_relevant_material_can_come_from_a_later_chapter():
    materials = "第一章的内容。" * 1200 + "本章研究巴拿赫空间上的紧算子。"
    result = rb._relevant(rb._references(materials), [{"text": "这节课讲紧算子"}])
    assert "巴拿赫空间" in result
    assert len(result) <= 6000


def test_requested_samples_are_limited_and_cover_later_parts():
    events = [(i, "audio") for i in range(1, 125)]
    events.extend([(1, "audio"), (102, "frame")])
    picked = rb._sample_checks(cues(124), events, "audio")
    assert len(picked) == 6
    assert picked == sorted(set(picked))
    assert picked[0] == 1 and picked[-1] == 124
    assert rb._sample_checks(cues(124), events, "frame") == [102]


@pytest.fixture
def model(monkeypatch):
    from deeptutor.services.model_selection import tasks

    def scope(kind):
        assert kind == tasks.TaskKind.YANHE_REBUILD
        return nullcontext(SimpleNamespace(binding="deepseek", model="deepseek-flash"))

    monkeypatch.setattr(tasks, "task_llm_scope", scope)
    complete = AsyncMock()
    monkeypatch.setattr("deeptutor.services.llm.complete", complete)
    return complete


@pytest.mark.asyncio
async def test_whole_lecture_and_anchored_suggestions(monkeypatch, model):
    original = cues(5)
    monkeypatch.setattr(rb, "_BATCH_SIZE", 2)
    model.side_effect = [
        json.dumps(
            {
                "topics": [{"id": 1, "title": "定义"}, {"id": 3, "title": "越界"}],
                "edits": [
                    {"id": 1, "before": "巴拿和", "after": "巴拿赫"},
                    {"id": 2, "before": "没有的字", "after": "附加"},
                    {"id": 2, "before": "巴", "after": "强行插入整个定理的长篇讲解"},
                    {"id": 3, "before": "巴拿和", "after": "越界"},
                    {"id": 0, "before": "巴拿和", "after": "越界"},
                    {"id": True, "before": "空间", "after": "越界"},
                ],
            }
        ),
        json.dumps({"topics": [{"id": 4, "title": "定理"}, {"id": 3, "title": "性质"}]}),
        json.dumps({"topics": [{"id": 5, "title": "第二题", "kind": "作业"}]}),
        json.dumps({"chapters": [{"id": 1, "title": "完备性"}, {"id": 5, "title": "课后要求"}]}),
    ]
    progress = []
    result = await rb.rebuild(
        original, title="泛函分析", materials="教材", progress=progress.append
    )
    assert original == cues(5)
    assert result["warnings"] == []
    assert result["cues"] == [{**original[0], "corrected": "巴拿赫空间"}, *original[1:]]
    assert [(c["start"], c["title"]) for c in result["chapters"]] == [
        (0, "完备性"),
        (48, "课后要求"),
    ]
    assert [
        (child["start"], child["title"])
        for chapter in result["chapters"]
        for child in chapter["children"]
    ] == [(0, "定义"), (24, "性质"), (36, "定理"), (48, "作业 · 第二题")]
    assert progress == sorted(progress)
    assert progress[0] == 0 and progress[-1] == 100
    sent = [json.loads(call.kwargs["prompt"]) for call in model.await_args_list[:-1]]
    assert [row["id"] for batch in sent for row in batch["cues"]] == list(range(1, 6))
    assert all(s["reference"] == "教材" for s in sent)
    for call in model.await_args_list:
        assert call.kwargs["reasoning_effort"] == "none"
        assert call.kwargs["response_format"] == {"type": "json_object"}
        assert call.kwargs["max_retries"] == 0


@pytest.mark.asyncio
async def test_partial_failure_keeps_caption_and_outline_fallback(monkeypatch, model):
    monkeypatch.setattr(rb, "_BATCH_SIZE", 1)
    model.side_effect = [
        '{"topics":[{"id":1,"title":"a"}]}',
        TimeoutError(),
        '{"topics":[{"id":3,"title":"b"}]}',
        RuntimeError("private provider details"),
    ]
    result = await rb.rebuild(cues(), title="测试")
    assert result["cues"] == cues()
    assert len(result["warnings"]) == 2
    assert "private" not in str(result)
    assert [c["start"] for c in result["chapters"]] == [0, 12, 24]


@pytest.mark.asyncio
async def test_unusable_retries_once_and_whole_failure_does_not_claim_success(model):
    model.side_effect = ["", '{"topics":[{"id":99,"title":"bad"}]}']
    with pytest.raises(ValueError, match="保留"):
        await rb.rebuild(cues(), title="测试")
    assert model.await_count == 2


@pytest.mark.asyncio
async def test_cancellation_is_propagated(model):
    model.side_effect = asyncio.CancelledError()
    with pytest.raises(asyncio.CancelledError):
        await rb.rebuild(cues(), title="测试")


@pytest.mark.asyncio
@pytest.mark.parametrize("opt_in", [True, False])
async def test_selective_media_checks_only_when_enabled(tmp_path, monkeypatch, model, opt_in):
    video = tmp_path / "example.mp4"
    video.touch()
    audio, board = AsyncMock(return_value="巴拿赫空间"), AsyncMock(return_value="B 是完备的。")
    monkeypatch.setattr(rb, "_audio", audio)
    monkeypatch.setattr(rb, "_board", board)
    model.side_effect = [
        '{"topics":[{"id":1,"title":"a"}],"checks":[{"id":2,"need":"both"},{"id":4,"need":"audio"}]}',
        '{"edits":[{"id":2,"before":"巴拿和","after":"巴拿赫"},{"id":1,"before":"和","after":"坏"}]}',
    ]
    result = await rb.rebuild(
        cues(), title="测试", video=video, use_audio=opt_in, use_frames=opt_in
    )
    if opt_in:
        audio.assert_awaited_once_with(video, 13)
        board.assert_awaited_once_with(video, 13)
        assert result["cues"][1]["board"] == "B 是完备的。"
        assert result["cues"][1]["corrected"] == "巴拿赫空间"
        assert result["cues"][1]["text"] == "巴拿和空间"
        assert result["cues"][0] == cues()[0]
        assert model.await_count == 2
    else:
        audio.assert_not_awaited()
        board.assert_not_awaited()
        assert result["cues"] == cues() and model.await_count == 1


@pytest.mark.asyncio
async def test_unavailable_audio_retains_captions(tmp_path, monkeypatch, model):
    video = tmp_path / "example.mp4"
    video.touch()
    monkeypatch.setattr(rb, "_audio", AsyncMock(side_effect=RuntimeError("secret")))
    model.return_value = '{"topics":[{"id":1,"title":"a"}],"checks":[{"id":1,"need":"audio"}]}'
    result = await rb.rebuild(cues(), title="测试", video=video, use_audio=True)
    assert "语音" in result["warnings"][0]
    assert "secret" not in str(result)
    assert result["cues"] == cues()


@pytest.mark.asyncio
async def test_review_can_override_an_initial_edit_without_changing_original(
    tmp_path, monkeypatch, model
):
    video = tmp_path / "example.mp4"
    video.touch()
    monkeypatch.setattr(rb, "_audio", AsyncMock(return_value="巴拿赫空间"))
    model.side_effect = [
        '{"topics":[{"id":1,"title":"a"}],"checks":[{"id":1,"need":"audio"}],'
        '"edits":[{"id":1,"before":"巴拿和","after":"巴拿河"}]}',
        '{"edits":[{"id":1,"before":"巴拿河","after":"巴拿赫"}]}',
    ]
    result = await rb.rebuild(cues(), title="测试", video=video, use_audio=True)
    assert result["cues"][0]["text"] == "巴拿和空间"
    assert result["cues"][0]["corrected"] == "巴拿赫空间"
    assert model.await_count == 2
    check = json.loads(model.await_args.kwargs["prompt"])["checks"][0]
    assert check["text"] == "巴拿河空间" and check["original"] == "巴拿和空间"


@pytest.mark.asyncio
async def test_real_frame_and_audio_with_mocked_recognition(tmp_path, monkeypatch):
    try:
        exe = rb._ffmpeg()
    except ValueError:
        pytest.skip("No FFmpeg in this environment")
    video = tmp_path / "课堂 示例.mp4"
    subprocess.run(
        [
            exe,
            "-nostdin",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=s=160x120:r=5",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=250",
            "-t",
            "1",
            "-c:v",
            "mpeg4",
            "-c:a",
            "aac",
            str(video),
        ],
        check=True,
        timeout=20,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    frame = rb.capture_frame(video, 0.5)
    assert frame.startswith("data:image/jpeg;base64,")
    assert base64.b64decode(frame.split(",")[1]).startswith(b"\xff\xd8")
    for seconds in (-1, math.nan, math.inf, 300):
        with pytest.raises(ValueError):
            rb.capture_frame(video, seconds)
    recognize = AsyncMock(return_value="示例")
    monkeypatch.setattr("deeptutor.services.voice.transcribe_audio", recognize)
    assert await rb._audio(video, 0.5) == "示例"
    with wave.open(io.BytesIO(recognize.await_args.args[0])) as wav:
        assert wav.getframerate() == 16000
        assert wav.getnchannels() == 1
        assert 15000 <= wav.getnframes() <= 17500
