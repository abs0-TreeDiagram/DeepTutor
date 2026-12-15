"""Mastery scoring policy — intentionally simple and swappable.

``compute_mastery`` maps a knowledge point's attempt history to a 0..1 mastery
score. Each objective determines how many independent answers are needed.

This is the one place the pedagogy math lives. To plug in a richer model
(e.g. an IRT/BKT estimate or a tuned spec), replace ``compute_mastery`` alone;
callers (`LearningService.calculate_mastery`) need not change.
"""

from __future__ import annotations

from collections.abc import Sequence

# Recency weights for the most recent attempts (oldest -> newest). Newer
# attempts count more, so recovery after early mistakes is rewarded.
_RECENCY_WEIGHTS: tuple[float, ...] = (0.5, 0.7, 0.85, 0.95, 1.0)

# Legacy points retain their five-attempt window and original caps.
_CONFIDENCE_CAP: dict[int, float] = {1: 0.5, 2: 0.8}


def compute_mastery(correctness: Sequence[bool | float], capacity: int | None = None) -> float:
    """Return a 0..1 mastery score from a knowledge point's attempt outcomes.

    Args:
        correctness: per-attempt correctness or bounded partial credit, chronologically.
        capacity: Number of independent answers needed and retained for this score.
            Missing capacity selects the historical scoring policy.
    """
    if capacity is not None and (
        type(capacity) is not int or not 1 <= capacity <= len(_RECENCY_WEIGHTS)
    ):
        raise ValueError("Assessment capacity must be an integer between 1 and 5.")
    if not correctness:
        return 0.0
    recent = correctness[-(capacity or len(_RECENCY_WEIGHTS)) :]
    weights = _RECENCY_WEIGHTS[-len(recent) :]
    score = sum(
        w * max(0.0, min(1.0, float(c))) for c, w in zip(recent, weights, strict=True)
    ) / sum(weights)
    cap = len(recent) / capacity if capacity else _CONFIDENCE_CAP.get(len(recent), 1.0)
    return min(score, cap)


__all__ = ["compute_mastery"]
