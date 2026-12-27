import { expect, it } from "vitest";

import type { MessageItem, MessageRequestSnapshot } from "../features/chat/ChatStateAdapter";
import type { StreamEvent } from "../features/chat/model/protocol";
import { masteryOutline } from "../lib/mastery-outline";

function user(
  id: number,
  parentMessageId: number | null,
  snapshot: Partial<MessageRequestSnapshot>,
): MessageItem {
  return {
    id, role: "user", content: "继续", parentMessageId,
    requestSnapshot: {
      enabledTools: [], knowledgeBases: [], content: "继续", language: "zh", ...snapshot,
    },
  };
}

function answer(id: number, parentMessageId: number, card?: object): MessageItem {
  const event: StreamEvent = {
    type: "tool_result", source: "chat", stage: "responding", content: "",
    metadata: { tool_metadata: { mastery_question: card } },
    session_id: "s", turn_id: "t", seq: 1, timestamp: 0,
  };
  return { id, role: "assistant", content: "答复", parentMessageId, events: card ? [event] : [] };
}

it("uses the original visible card for old answers and skips, with one label per distinct point", () => {
  const msgs = [
    user(1, null, { masterySessionMode: "study" }),
    answer(2, 1, {
      question_id: "parent", question_type: "group",
      questions: ["紧致性", "连续性", "紧致性"].map((name, i) => ({
        question_id: "q" + i, objective: { name, id: name },
      })),
    }),
    user(3, 2, { masterySessionMode: "study", masteryAnswer: { question_id: "parent", text: "A" } }),
    answer(4, 3, { question_id: "single", objective: { name: "微分" } }),
    user(5, 4, { masterySessionMode: "review", masterySkip: { question_id: "single" } }),
  ];
  expect(masteryOutline(msgs, {}, true).map(e => e.badge))
    .toEqual(["学习", "学习 · 紧致性 等 2 个知识点", "复习 · 微分"]);
  expect(masteryOutline(msgs, {}, false)[1].badge).toBe("Study · 紧致性 +1");
});

it("keeps original names, marks phase changes and leaves uncertain history unresolved", () => {
  const study = { masterySessionMode: "study", masteryPoints: [{ id: "a", name: "旧名" }] };
  const msgs = [
    user(1, null, { ...study, masterySessionMode: "outline" }), answer(2, 1),
    user(3, 2, study), answer(4, 3),
    user(5, 4, study), answer(6, 5),
    user(7, 6, { ...study, masterySessionMode: "review" }), answer(8, 7),
    user(9, 8, { masterySessionMode: "review", masteryPoints: [{ id: "a", name: "新名" }] }),
    answer(10, 9),
    user(11, 10, {}),
  ];
  const outline = masteryOutline(msgs, {}, true);
  expect(outline.map(e => e.badge)).toEqual([
    "商议大纲", "学习 · 旧名", "学习 · 旧名", "复习 · 旧名", "复习 · 新名", undefined,
  ]);
  expect(outline.slice(0, 4).map(e => e.startsSection)).toEqual([true, true, false, true]);
});

it("never borrows a question from the hidden regeneration branch", () => {
  const reply = { masterySessionMode: "review", masterySkip: { question_id: "old" } };
  const msgs = [
    user(1, null, { masterySessionMode: "study" }),
    answer(2, 1, { question_id: "old", objective: { name: "旧题" } }), user(3, 2, reply),
    answer(4, 1), user(5, 4, reply),
  ];
  expect(masteryOutline(msgs, { "1": 2 }, true)[1].badge).toBe("复习 · 旧题");
  expect(masteryOutline(msgs, { "1": 4 }, true)[1].badge).toBe("复习");
});

it("uses IDs for homonyms and counts repeated leaves of one point only once", () => {
  const a = { id: "a", name: "应用" };
  const b = { id: "b", name: "应用" };
  const msgs = [
    user(1, null, { masterySessionMode: "study", masteryPoints: [a] }), answer(2, 1),
    user(3, 2, { masterySessionMode: "study", masteryPoints: [b] }), answer(4, 3),
    user(5, 4, { masterySessionMode: "study", masteryPoints: [a, b, a] }),
  ];
  const outline = masteryOutline(msgs, {}, true);
  expect(outline.map(e => e.startsSection)).toEqual([true, true, true]);
  expect(outline[2].badge).toBe("学习 · 应用 等 2 个知识点");
});
