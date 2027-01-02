"""Synthetic timing signals and simulated recognition only."""

from __future__ import annotations

import asyncio
import io
import subprocess
from types import SimpleNamespace
from unittest.mock import AsyncMock
import wave

import numpy as np
import pytest

from deeptutor.services.voice import TranscriptCue
from deeptutor.yanhe import alignment as al
from deeptutor.yanhe.rebuild import _ffmpeg


def lecture(*, span=3600, offset=0, scale=1, dense=False):
    rng = np.random.default_rng(523)
    levels = rng.uniform(0.0003, 0.0006, round((span + 320) * 10))
    cues = []
    start = 1.0
    while start < span:
        end = start + rng.uniform(1.7, 5.4)
        text = "".join(chr(0x4E00 + int(z)) for z in rng.integers(0, 1000, size=18))
        cues.append(dict(start=start, end=end, text=text))
        a = max(0, round((offset + scale * start) * 10))
        b = max(0, round((offset + scale * end) * 10))
        levels[a:b] = rng.uniform(0.015, 0.10, b - a)
        start = end + rng.uniform(0.12, 0.45 if dense else 1.9)
    return cues, levels


@pytest.fixture
def video(tmp_path, monkeypatch):
    path = tmp_path / "clip.mp4"
    path.touch()
    monkeypatch.setattr(
        al, "_recognize", AsyncMock(side_effect=AssertionError("expected local processing"))
    )
    return path


def mock_profile(monkeypatch, levels):
    def sample(video, start, duration):
        return levels[round(start * 10) : round((start + duration) * 10)]

    monkeypatch.setattr(al, "_profile", sample)


@pytest.mark.parametrize(
    "offset,scale,dense",
    [
        (0, 1, False),
        (-17.2, 1, True),
        (245.6, 0.998, True),
        (-234.3, 1.007, False),
    ],
)
def test_local_estimates_shift_and_drift(video, monkeypatch, offset, scale, dense):
    cues, levels = lecture(offset=offset, scale=scale, dense=dense)
    original = [cue.copy() for cue in cues]
    levels[12000:17500] = 0
    mock_profile(monkeypatch, levels)
    progress = []
    result = asyncio.run(al.estimate(video, cues, progress=progress.append))
    assert progress == sorted(progress) and progress[0] == 0 and progress[-1] == 100
    assert result["method"] == "local"
    assert result["offset"] == pytest.approx(offset, abs=0.25)
    assert (result["scale"] - scale) * 3600 == pytest.approx(0, abs=0.4)
    assert cues == original
    al._recognize.assert_not_awaited()


@pytest.mark.parametrize("signal", ["silent", "noise", "periodic", "flat"])
def test_low_confidence_is_not_a_clock(video, monkeypatch, signal):
    cues, _ = lecture(span=1200)
    levels = np.zeros(13000)
    if signal == "periodic":
        cues = [dict(start=i, end=i + 3, text="重复") for i in range(0, 1200, 5)]
        levels[np.arange(len(levels)) % 50 < 30] = 0.02
    elif signal == "noise":
        levels = np.random.default_rng(12).uniform(0, 0.1, len(levels))
    elif signal == "flat":
        levels += 0.07
    mock_profile(monkeypatch, levels)
    with pytest.raises(ValueError, match="手动校准"):
        asyncio.run(al.estimate(video, cues))


def recognizer(cues, offset, scale=1.0):
    async def transcript(video, at):
        return [
            TranscriptCue(
                cue["start"] * scale + offset - at, cue["end"] * scale + offset - at, cue["text"]
            )
            for cue in cues
            if cue["start"] * scale + offset >= at and cue["end"] * scale + offset <= at + 20
        ]

    return AsyncMock(side_effect=transcript)


@pytest.mark.parametrize("dense", [False, True])
def test_speech_with_and_without_local_support(video, monkeypatch, dense):
    cues, levels = lecture(span=2000, offset=9, scale=1.003)
    if dense:
        levels[:] = 0.03
    mock_profile(monkeypatch, levels)
    speech = recognizer(cues, 9, 1.003)
    monkeypatch.setattr(al, "_recognize", speech)
    result = asyncio.run(al.estimate(video, cues, use_audio=True))
    assert result["method"] == ("speech" if dense else "combined")
    assert result["offset"] == pytest.approx(9, abs=0.25)
    assert result["scale"] == pytest.approx(1.003, abs=0.0002)
    starts = [call.args[1] for call in speech.await_args_list]
    assert len(starts) == 3 and min(np.diff(starts)) > 500


def test_speech_disagreement_and_offline_fallback(video, monkeypatch):
    cues, levels = lecture(span=900, offset=-7)
    mock_profile(monkeypatch, levels)
    monkeypatch.setattr(al, "_recognize", recognizer(cues, 15))
    with pytest.raises(ValueError, match="不一致"):
        asyncio.run(al.estimate(video, cues, use_audio=True))
    monkeypatch.setattr(al, "_recognize", AsyncMock(side_effect=RuntimeError("provider offline")))
    result = asyncio.run(al.estimate(video, cues, use_audio=True))
    assert result["method"] == "local"
    assert "语音复核" in result["summary"]
    levels[:] = 0.04
    with pytest.raises(ValueError, match="语音复核失败"):
        asyncio.run(al.estimate(video, cues, use_audio=True))


def test_missing_decoder_and_unusable_captions(video, monkeypatch):
    def missing(*args):
        raise ValueError("未找到 FFmpeg。")

    monkeypatch.setattr(al, "_extract", missing)
    cues, _ = lecture(span=155)
    with pytest.raises(ValueError, match="FFmpeg"):
        asyncio.run(al.estimate(video, cues, use_audio=True))
    with pytest.raises(ValueError, match="下载"):
        asyncio.run(al.estimate(video, []))
    with pytest.raises(ValueError, match="手动校准"):
        asyncio.run(al.estimate(video, cues[:3]))
    al._recognize.assert_not_awaited()


def test_missing_speech_settings_are_visible_even_on_local_success(tmp_path, monkeypatch):
    def missing():
        raise ValueError("No active STT model is configured.")

    path = tmp_path / "clip.mp4"
    path.touch()
    cues, levels = lecture(span=900, offset=2)
    mock_profile(monkeypatch, levels)
    monkeypatch.setattr(
        "deeptutor.services.config.provider_runtime.resolve_stt_runtime_config", missing
    )
    result = asyncio.run(al.estimate(path, cues, use_audio=True))
    assert result["method"] == "local" and "配置语音识别模型" in result["summary"]
    levels[:] = 0.03
    with pytest.raises(ValueError, match="配置语音识别模型"):
        asyncio.run(al.estimate(path, cues, use_audio=True))


def test_inconsistent_offsets_require_manual_alignment():
    assert al._fit([(t, 0 if t < 1800 else 15) for t in range(0, 3600, 300)], 3600) is None
    assert al._fit([(0, 15), (900, 15.1), (1700, -201), (3000, 15)], 3600) == (15, 0, 3)


def test_untimed_transcript_and_repetition():
    text = "如果一个实数列是单调递增且有上界的那么这个数列一定收敛"
    cues = [dict(start=50.0, end=70.0, text=text)]
    spoken = [TranscriptCue(0, 0, text.replace("单调", "单掉"), timed=False)]
    _, delay = al._text_point(cues, 62.0, spoken)
    assert delay == pytest.approx(12.0)
    assert al._text_point(cues * 2, 62.0, spoken) is None


def test_one_upload_per_clip_is_capped_at_twenty_seconds(tmp_path, monkeypatch):
    adapter = SimpleNamespace(transcribe=AsyncMock(return_value="识别结果"))
    config = SimpleNamespace(adapter="openai_compat")
    monkeypatch.setattr(
        "deeptutor.services.config.provider_runtime.resolve_stt_runtime_config", lambda: config
    )
    monkeypatch.setattr("deeptutor.services.voice.get_stt_adapter", lambda _: adapter)
    monkeypatch.setattr(al, "_extract", lambda *_: bytes(720000))
    result = asyncio.run(al._recognize(tmp_path / "clip.mp4", 0))
    assert not result[0].timed
    adapter.transcribe.assert_awaited_once()
    with wave.open(io.BytesIO(adapter.transcribe.await_args.args[0])) as audio:
        assert audio.getnframes() / audio.getframerate() == 20


def test_generated_mp4_profile_and_seek(video):
    try:
        ffmpeg = _ffmpeg()
    except ValueError:
        pytest.skip("FFmpeg unavailable")
    cues, levels = lecture(span=420, offset=5.3)
    tone = np.sin(np.arange(800) * 2 * np.pi * 440 / 8000) * 32000
    pcm = (levels[:, None] * tone).astype("<i2")
    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-loglevel",
            "error",
            "-f",
            "s16le",
            "-ar",
            "8000",
            "-ac",
            "1",
            "-i",
            "pipe:0",
            "-c:a",
            "aac",
            str(video),
        ],
        input=pcm.tobytes(),
        check=True,
        timeout=30,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    full = al._profile(video, 0, 70)
    tail = al._profile(video, 29, 40)
    assert np.corrcoef(full[290:680], tail[:390])[0, 1] > 0.97
    result = asyncio.run(al.estimate(video, cues))
    assert result["offset"] == pytest.approx(5.3, abs=0.25)
    assert result["scale"] == 1.0
