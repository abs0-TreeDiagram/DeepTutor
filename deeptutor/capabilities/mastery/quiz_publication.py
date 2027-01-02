"""Keep quiz deliberations inside the current turn, including on retries."""

from __future__ import annotations

import json
import re
from typing import Any

# Only unmistakable requests start a private round before the tutor calls a
# tool. Discussion, objections and lessons followed by practice still stream.
_PRACTICE = re.compile(
    r"(?:请|好[的啊]?[,，]?|那就|我们|现在|可以|先|给我|来|开始|继续|直接|重新|再|只)*"
    r"(?:出(?:[一二三四两1234几]?[道个组])?(?:选择|计算|练习|单选)?题|"
    r"做题|答题|下一题|练习|小测|考考我|换一题|换一道题|[一二三四两1234几][道个组](?:选择|计算|练习|单选)?题)"
    r"(?:吧|了|呀|啦|啊|即可|就好)*[。！!.]*|"
    r"(?:quiz me(?: on .+)?|next question|give me (?:a|another) question|start (?:the )?quiz)[.!]*",
    re.I,
)


def request_review(context, text: str) -> None:
    """A plain acknowledgement can refer to anything. Only buffer it provisionally."""
    state = context.extension("mastery")
    clean = text.strip()
    # The choice label sometimes includes a recommendation suffix.
    label = re.sub(r"\s*[（(](?:推荐|recommended)[）)]$", "", clean, flags=re.I)
    if _PRACTICE.fullmatch(label) or (
        re.match(
            r"^(?:请|给我|帮我|现在|直接|再|继续|重新|来|先|你)*出"
            r"(?:[几一二三四两1234][道个组].{0,80}题|题[，,。 ])",
            label,
        )
        and not re.search(r"讲解|解释|为何|为什么|申诉|先别|不要|吗[？?]?$", label)
    ):
        state["quiz_reviewing"] = True
    elif clean in {"好", "好的", "是", "可以", "嗯", "行", "继续", "开始", "OK", "Yes"} or (
        re.search(r"出.{0,24}题|下一题|直接做题|考考我|给我.{0,10}题|quiz me", clean, re.I)
        and not re.search(r"讲|解释|先.{0,8}再|不要|别出|为何|为什么|申诉|explain", clean, re.I)
    ):
        state["quiz_candidate"] = True


def finish_archive(context) -> None:
    """Remove private tool conversations *after* same-turn repair is complete.

    Keep real teaching and grade feedback, plus the public question. In
    particular, don't carry a provider replay item containing a rejected key
    into the next request or a later compression of the history.
    """
    state = context.extension("mastery")
    turn = context.runtime.model_turn
    remaining = state.get("quiz_start")
    if not turn or remaining is None:
        return
    context.runtime.provider_response_state = None
    rows = turn.get("messages", [])
    for index, row in enumerate(rows):
        if row.get("role") != "assistant":
            continue
        if remaining:
            remaining -= 1
            continue
        visible = state.get("quiz_published", "")
        if state.get("quiz_keep_first") and row.get("content"):
            visible = str(row["content"]) + "\n\n" + visible
        rows[index:] = [{"role": "assistant", "content": visible.strip()}] if visible.strip() else []
        break


class QuizStream:
    """Project private attempts onto progress events before persistence."""

    def __init__(self, stream, context, pipeline):
        self._stream = stream
        self.state = context.extension("mastery")
        self._pipeline = pipeline
        self._output = context.capability_output

    def __getattr__(self, name):
        return getattr(self._stream, name)

    @property
    def private(self) -> bool:
        return bool(self.state.get("quiz_reviewing"))

    async def thinking(self, *args, **kwargs):
        if not self.private:
            await self._stream.thinking(*args, **kwargs)

    async def content(self, text, **kwargs):
        if not self.private:
            await self._stream.content(text, **kwargs)

    async def progress(self, message, **kwargs):
        meta = kwargs.get("metadata") or {}
        if self.private and meta.get("trace_kind") != "user_reply":
            if meta.get("trace_kind") not in {"call_status", "llm_start", "llm_end"}:
                return
            message = ""
            kwargs["metadata"] = _trace(meta)
        await self._stream.progress(message, **kwargs)

    async def tool_call(self, tool_name, args, **kwargs):
        if self.private or tool_name == "mastery_quiz":
            args = {}
            kwargs["metadata"] = _trace(kwargs.get("metadata") or {})
        await self._stream.tool_call(tool_name, args, **kwargs)

    async def tool_result(self, tool_name, result, **kwargs):
        meta = kwargs.get("metadata") or {}
        details = meta.get("tool_metadata") or {}
        if tool_name == "mastery_quiz" and "mastery_question" in details:
            if (details.get("mastery_quiz") or {}).get("status") == "already_pending":
                # Retaining a pending card ignored the new draft. Its lead-in
                # belongs to the ignored draft, not the existing question.
                self.state["quiz_intro"] = ""
            intro = self.state.get("quiz_intro", "")
            if intro and not self._output.answer_published:
                await self._pipeline._emit_protocol_fallback_final_response(self._stream, intro)
                self._output.answer_published = True
            self.state["quiz_published"] = (
                intro + "\n" + json.dumps(details["mastery_question"], ensure_ascii=False)
            ).strip()
        elif self.private or tool_name == "mastery_quiz":
            kwargs["metadata"] = _trace(meta)
            result = ""
        await self._stream.tool_result(tool_name, result, **kwargs)


def _trace(meta: dict[str, Any]) -> dict[str, Any]:
    return {
        k: v for k, v in meta.items() if k in {
            "tool_name", "tool", "call_id", "tool_call_id", "trace_id", "trace_role",
            "trace_group", "trace_kind", "phase", "call_kind", "iteration_index",
            "tool_index", "call_state", "duration_ms",
        }
    }
