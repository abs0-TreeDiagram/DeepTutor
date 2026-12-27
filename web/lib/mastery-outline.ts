import type { MessageItem } from "@/features/chat/ChatStateAdapter";
import { outlineForVisibleMessages } from "./chat-outline";
import { collectMasteryQuestions } from "./mastery-question";
import { buildVisiblePath, type BranchSelections } from "./message-branches";

// The event arrays of completed turns are immutable. Streaming only invalidates
// the current array. Avoid parsing years of cards on every token.
type Points = Map<string, string>;
const cache = new WeakMap<object, Map<string, Points>>();

function cardNames(events: NonNullable<MessageItem["events"]>) {
  const cached = cache.get(events);
  if (cached) return cached;
  const names = new Map<string, Points>();
  for (const [id, card] of collectMasteryQuestions(events)) {
    const points: Points = new Map();
    for (const q of card.questions ?? [card]) {
      if (q.objectiveName) points.set(q.objectiveId || q.objectiveName, q.objectiveName);
    }
    names.set(id, points);
    for (const child of card.questions ?? []) {
      if (child.objectiveName) names.set(child.questionId, new Map([[child.objectiveId || child.objectiveName, child.objectiveName]]));
    }
  }
  cache.set(events, names);
  return names;
}

export function masteryOutline(messages: MessageItem[], branches: BranchSelections | undefined, zh: boolean) {
  const visible = buildVisiblePath(messages, branches).messages;
  const entries = outlineForVisibleMessages(visible);
  const cards = new Map<string, Points>();
  let cursor = 0;
  let previous = "";
  for (const entry of entries) {
    while (cursor < entry.index) {
      const events = visible[cursor++].events;
      if (events) for (const [id, names] of cardNames(events)) cards.set(id, names);
    }
    const snap = visible[entry.index].requestSnapshot;
    const mode = snap?.masterySessionMode;
    const phase = mode === "outline" ? (zh ? "商议大纲" : "Outline")
      : mode === "review" ? (zh ? "复习" : "Review")
      : mode === "study" ? (zh ? "学习" : "Study") : "";
    const card = snap?.masteryAnswer?.question_id ?? snap?.masterySkip?.question_id;
    const points = (card && cards.get(card)) || new Map(snap?.masteryPoints?.map(p => [p.id, p.name]));
    const names = [...points.values()];
    if (!phase && !names.length) continue;
    const suffix = names.length > 1 ? (zh ? ` 等 ${names.length} 个知识点` : ` +${names.length - 1}`) : "";
    entry.badge = [phase, mode !== "outline" && names.length ? names[0] + suffix : ""].filter(Boolean).join(" · ");
    const section = points.size ? JSON.stringify([mode, ...points.keys()]) : entry.badge;
    entry.startsSection = previous !== section;
    previous = section;
  }
  return entries;
}
