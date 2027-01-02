"""Estimate a subtitle clock from independent samples. Never rewrite the media or cues."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from itertools import combinations
import math
from pathlib import Path
import re
from statistics import median

import numpy as np

from .rebuild import _extract

_HZ = 10
_OFFSET = 300
_DRIFT = 0.01
_CLIP = 20
_ATTEMPTS = 3
_UNCERTAIN = "无法可靠确定字幕偏移，请核对录像与字幕，或手动校准。"
_Point = tuple[float, float]  # original cue time, observed audio time minus cue time
_Fit = tuple[float, float, int]  # offset, drift per second, supporting windows


class _SpeechSetupError(RuntimeError):
    """The selected voice service is missing or invalid."""


def _profile(video: Path, start: float, duration: float) -> np.ndarray:
    # Downmix, suppress hum and low-pass the absolute amplitude to 10 samples
    # per second. Only the envelope crosses the pipe (40 bytes per second).
    pcm = _extract(
        video,
        start,
        [
            "-vn",
            "-t",
            f"{duration:.3f}",
            "-af",
            "aformat=channel_layouts=mono,highpass=f=110,aresample=8000:async=1:first_pts=0,"
            f"aeval=abs(val(0)):c=mono,aresample={_HZ}",
            "-ar",
            str(_HZ),
            "-f",
            "f32le",
        ],
    )
    return np.frombuffer(pcm, dtype="<f4")


def _contrast(values: np.ndarray) -> np.ndarray:
    # Remove slow gain changes and flat interiors of long silences.
    smoothed = np.convolve(values, [0.25, 0.5, 0.25], mode="same")
    return smoothed - np.convolve(smoothed, np.full(81, 1 / 81), mode="same")


def _activity(levels: np.ndarray) -> np.ndarray:
    db = 20 * np.log10(np.maximum(levels, 1e-6))
    floor, speech = np.percentile(db, [10, 95])
    if speech < -65 or speech - floor < 5:
        return np.zeros_like(db)
    floor = max(floor + 2, speech - 23)
    return np.clip((db - floor) / (speech - floor), 0, 1)


def _match(
    cues: list[dict], start: float, width: float, audio: np.ndarray, origin: float
) -> _Point | None:
    """Find a unique peak in normalized correlation, ignoring low-information spans."""
    n = round(width * _HZ)
    if n < 200 or len(audio) < n:
        return None
    pattern = np.zeros(n)
    boundaries = []
    for cue in cues:
        a = max(0, round((cue["start"] - start) * _HZ))
        b = min(n, round((cue["end"] - start) * _HZ))
        if a < b:
            pattern[a:b] = 1
            boundaries.append(a)
    if len(boundaries) < 5 or pattern.mean() < 0.12:
        return None
    # Some Chinese ASR captions meet without a gap. A boundary is weak
    # evidence of a pause, useful only if the recording confirms it.
    if pattern.mean() > 0.85:
        for i in boundaries:
            pattern[max(0, i - 1) : i + 1] *= 0.45
    x = _contrast(pattern)
    if x.std() < 0.08:
        return None
    y = _contrast(audio)
    energy = np.r_[0.0, np.cumsum(y * y)]
    observations = []
    for rate in (1, 0.993, 1.007):
        # A small stretch matters even within a two-minute sample.
        probe = np.interp(np.arange(round(n * rate)) / rate, np.arange(n), x)
        k = len(probe)
        if len(y) < k:
            continue
        power = energy[k:] - energy[:-k]
        score = np.correlate(y, probe, mode="valid") / np.sqrt(
            np.maximum(power, k * 0.06**2) * (probe @ probe)
        )
        delays = origin + (np.arange(len(score)) + (k - n) / 2) / _HZ - start
        observations.append((score, delays))
    scores, delays = (np.concatenate(parts) for parts in zip(*observations))
    best = int(np.argmax(scores))
    peak, delay = float(scores[best]), float(delays[best])
    rivals = scores[np.abs(delays - delay) > 1.6]
    if not len(rivals) or peak < max(0.23, 2.1 / math.sqrt(width)):
        return None
    if peak - float(rivals.max()) < max(0.045, peak * 0.12):
        return None
    return start + width / 2, delay


def _sample(
    video: Path, cues: list[dict], start: float, width: float
) -> tuple[_Point | None, float | None]:
    margin = _OFFSET + math.ceil((start + width) * _DRIFT) + 2
    origin = max(0.0, start - margin)
    levels = _profile(video, origin, start + width + margin - origin)
    if len(levels) < _CLIP * _HZ or not np.isfinite(levels).all():
        return None, None
    audio = _activity(levels)
    point = _match(cues, start, width, audio, origin)
    # Choose a speech-rich clip even when dense or poorly timed captions
    # prevented the activity matcher from finding an anchor.
    size = _CLIP * _HZ
    # Dense speech can lack the dynamic range required for a local match.
    activity = audio if audio.any() else levels > 0.001
    density = np.convolve(activity, np.ones(size) / size, mode="valid")
    center = start + width / 2 + (point[1] if point else 0)
    distance = np.abs(origin + (np.arange(len(density)) + size / 2) / _HZ - center)
    idx = int(np.argmax(density - distance / 150))
    return point, (origin + idx / _HZ if density[idx] > 0.12 else None)


def _fit(points: list[_Point], span: float, *, speech=False) -> _Fit | None:
    """Robust straight line with independent checks on coverage and disagreement."""
    required = max(2 if speech else 3, math.ceil(len(points) * 0.7))
    if len(points) < required:
        return None
    tolerance = 1.45 if speech else 0.5
    best = []
    for (t1, d1), (t2, d2) in combinations(points, 2):
        if abs(t2 - t1) < span * 0.3:
            continue
        slope = (d2 - d1) / (t2 - t1)
        if abs(slope) > _DRIFT + tolerance / max(span, 1):
            continue
        agree = [(t, d) for t, d in points if abs(d - d1 - slope * (t - t1)) <= tolerance]
        if len(agree) > len(best):
            best = agree
    if len(best) < required:
        return None
    slope = median(
        (b - a) / (y - x) for (x, a), (y, b) in combinations(best, 2) if abs(y - x) >= span * 0.15
    )
    if abs(slope) * span < (2.2 if speech else 0.4):
        slope = 0.0
    offset = median(d - slope * t for t, d in best)
    if abs(offset) > _OFFSET or abs(slope) > _DRIFT:
        return None
    return offset, slope, len(best)


def _characters(rows: list[tuple[float, float, str]]) -> tuple[str, list[float]]:
    pieces, times = [], []
    for start, end, text in rows:
        cleaned = re.sub(r"[^a-z0-9\u3400-\u9fff]", "", text.casefold())
        if not cleaned or not 0 <= start < end < math.inf:
            continue
        pieces.append(cleaned)
        step = (end - start) / len(cleaned)
        times.extend(start + (i + 0.5) * step for i in range(len(cleaned)))
    return "".join(pieces), times


def _text_point(cues: list[dict], at: float, spoken: list) -> _Point | None:
    """Match disjoint, unique short phrases locally, tolerating isolated ASR typos."""
    radius = _OFFSET + at * _DRIFT + _CLIP
    transcript, source_times = _characters(
        [
            (cue["start"], cue["end"], cue["text"])
            for cue in cues
            if cue["end"] >= at - radius and cue["start"] <= at + radius
        ]
    )
    speech, times = _characters(
        [
            (at + part.start_seconds, at + part.end_seconds, part.text)
            if part.timed
            else (at, at + _CLIP, part.text)
            for part in spoken
        ]
    )
    if not 12 <= len(speech) <= 360:
        return None
    matches = []
    i = 0
    while i + 4 <= len(speech):
        phrase = speech[i : i + 4]
        found = transcript.find(phrase)
        if found < 0 or transcript.find(phrase, found + 1) >= 0:
            i += 1
            continue
        when = source_times[found + 2]
        matches.append((when, times[i + 2] - when))
        i += 4
    if len(matches) < 3:
        return None
    delay = median(d for _, d in matches)
    inliers = [(t, d) for t, d in matches if abs(d - delay) < 2.0]
    if len(inliers) < max(3, len(speech) * 0.07) or inliers[-1][0] - inliers[0][0] < 4:
        return None
    return median(t for t, _ in inliers), median(d for _, d in inliers)


async def _recognize(video: Path, start: float) -> list:
    from deeptutor.services.config.provider_runtime import resolve_stt_runtime_config
    from deeptutor.services.voice import TranscriptCue, get_stt_adapter
    from deeptutor.services.voice.audio import pcm_to_wav

    try:
        config = resolve_stt_runtime_config()
        adapter = get_stt_adapter(config.adapter)
    except ValueError as exc:
        raise _SpeechSetupError("请在设置中配置语音识别模型。") from exc
    pcm = await asyncio.to_thread(
        _extract, video, start, ["-vn", "-t", str(_CLIP), "-ac", "1", "-ar", "16000", "-f", "s16le"]
    )
    wav = pcm_to_wav(pcm[: 16000 * 2 * _CLIP], sample_rate=16000)
    # The OpenAI-compatible adapter can reupload an entire clip when the
    # provider rejects timed transcripts. Use its single-request method.
    if not config.adapter or config.adapter == "openai_compat":
        text = await adapter.transcribe(
            wav, config, filename="sample.wav", content_type="audio/wav"
        )
        return [TranscriptCue(0, 0, text, timed=False)]
    return await adapter.transcribe_cues(
        wav, config, filename="sample.wav", content_type="audio/wav"
    )


async def estimate(
    video: Path,
    cues: list[dict],
    *,
    use_audio: bool = False,
    progress: Callable[[int], None] | None = None,
) -> dict:
    """Fit t' = offset + scale * t. Optional recognition sends at most 3 × 20 seconds."""
    if not video.is_file() or not cues:
        raise ValueError("请先下载本节录像和字幕。")
    first, last = float(cues[0]["start"]), float(cues[-1]["end"])
    span = last - first
    if not (0 <= first < last <= 86_400 and span >= 60):
        raise ValueError("字幕时长不适合自动对齐，请手动校准。")
    report = progress or (lambda _: None)
    report(0)
    count = min(11, max(4 if span >= 120 else 3, int(span / 100)))
    width = min(120.0, span / count)
    points, candidates = [], []
    failed_reads = 0
    for i, start in enumerate(np.linspace(first, last - width, count), 1):
        try:
            point, clip = await asyncio.to_thread(_sample, video, cues, float(start), width)
        except ValueError:
            failed_reads += 1
            if failed_reads == count:
                raise
            point, clip = None, None
        if point:
            points.append(point)
        if clip is not None and all(abs(clip - t) >= _CLIP for t in candidates):
            candidates.append(clip)
        report(int((72 if use_audio else 96) * i / count))
    local = _fit(points, span)
    speech_points = []
    speech_error = ""
    if use_audio:
        candidates.sort()
        for i, idx in enumerate(
            np.linspace(0, len(candidates) - 1, min(_ATTEMPTS, len(candidates))), 1
        ):
            at = candidates[round(idx)]
            try:
                async with asyncio.timeout(75):
                    spoken = await _recognize(video, at)
                point = await asyncio.to_thread(_text_point, cues, at, spoken)
            except _SpeechSetupError as exc:
                speech_error = str(exc)
                break
            except Exception:
                speech_error = "语音复核失败，请检查语音识别设置。"
                break
            if point:
                speech_points.append(point)
            report(72 + 8 * i)
    text = _fit(speech_points, span, speech=True)
    if not local and not text:
        raise ValueError(speech_error + _UNCERTAIN)
    if local and text:
        if any(abs(local[0] + local[1] * t - d) > 2.5 for t, d in speech_points):
            raise ValueError("语音与字幕停顿的匹配结果不一致，请手动校准。")
        method = "combined"
        reason = f"本地匹配 {local[2]} 段，语音确认 {text[2]} 段。"
    elif local:
        method = "local"
        reason = f"本地匹配 {local[2]} 段。"
        if use_audio:
            reason += speech_error or "语音复核未提供充分依据，采用本地结果。"
    else:
        method = "speech"
        reason = f"语音识别匹配 {text[2]} 段。"
    offset, drift, _ = local or text
    reason += f"起点偏移 {offset:+.2f} 秒，每小时变化 {drift * 3600:+.2f} 秒。"
    report(100)
    return {
        "offset": round(offset, 3),
        "scale": round(1 + drift, 9),
        "method": method,
        "summary": reason,
    }
