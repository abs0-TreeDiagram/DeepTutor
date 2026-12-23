"""One unpublished question group, kept only in the current tutor turn."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass, field

from deeptutor.learning.models import PendingQuestion


@dataclass(repr=False)
class QuizRetry:
    scope: tuple[str, str, str]
    group_id: str = ""
    title: str = ""
    slots: list[tuple[dict, PendingQuestion] | None] = field(default_factory=list)

    def clear(self) -> None:
        self.group_id = self.title = ""
        self.slots.clear()

    def complete(self, group_id: str, replacements: list) -> list:
        if not self.group_id or group_id != self.group_id:
            raise ValueError("Unknown retry_group_id for this turn. Submit a complete group.")
        needed = self.slots.count(None)
        if not isinstance(replacements, list) or len(replacements) != needed:
            raise ValueError(f"Retry this group with exactly {needed} replacement(s) in questions.")
        updates = iter(replacements)
        return [slot[0] if slot else next(updates) for slot in self.slots]

    def match(self, raw: dict, rebuilt: PendingQuestion) -> PendingQuestion | None:
        # The normal builder has rechecked the objective, review scope and
        # visual permissions. Preserve the verified shuffle, key and question ID.
        for slot in self.slots:
            if slot and slot[0] == raw:
                previous = slot[1]
                if (
                    previous.module_id == rebuilt.module_id
                    and previous.visual_context == rebuilt.visual_context
                    and previous.accepted_answers == rebuilt.accepted_answers
                ):
                    return previous.model_copy(deep=True)
        return None

    def remember(self, pending: PendingQuestion, raw_questions: list) -> str:
        slots = [
            (deepcopy(raw), question)
            if question.source_evidence.get("assessment_contract")
            else None
            for raw, question in zip(raw_questions, pending.questions, strict=True)
        ]
        if not any(slots) or all(slots):
            return ""
        self.group_id = pending.question_id
        self.title = pending.prompt
        self.slots = slots
        missing = ", ".join(str(i) for i, slot in enumerate(slots, 1) if not slot)
        return (
            f" Nothing was posted. Retry mastery_quiz with retry_group_id='{self.group_id}' "
            f"and only replacements for positions {missing} in questions, in that order. "
            "The other questions are retained."
        )
