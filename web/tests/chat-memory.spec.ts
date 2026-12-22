import { afterEach, expect, it } from "vitest";
import type { StreamEvent } from "@/features/chat/model/protocol";
import { trimSessions } from "@/features/chat/trace/session-cache";
import { filterThinkingEvents, setThinkingDisplay, shouldSkipThinking, visibleModelText } from "@/lib/thinking-display";

afterEach(() => setThinkingDisplay(false));

it("ignores only reasoning deltas and leaves replay order and tool events untouched", () => {
  const events = ["thinking", "tool_call", "tool_result", "wait_for_input", "content", "done"]
    .map((type, i) => ({ type, seq: i + 1, content: "test", metadata: {} } as StreamEvent));
  expect(filterThinkingEvents(events).map(e => e.seq)).toEqual([2, 3, 4, 5, 6]);
  expect(shouldSkipThinking(events[0])).toBe(true);
  setThinkingDisplay(true);
  expect(filterThinkingEvents(events)).toBe(events);
  expect(shouldSkipThinking(events[0])).toBe(false);
});

it("keeps code examples and the public answer even with inline reasoning", () => {
  const answer = "Public.\n\n```xml\n<think>example</think>\n```";
  expect(visibleModelText("<think>hidden</think>" + answer, false)).toBe(answer);
  expect(visibleModelText("Public.<thinking>pending", false)).toBe("Public.");
  expect(visibleModelText("<think>shown</think>", true)).toContain("shown");
});

function saved(index: number, content = "hello") {
  return {
    messages: [{ role: "assistant" as const, content }],
    sessionId: String(index),
    activeTurnId: null as string | null,
    isStreaming: false,
    updatedAt: index,
    status: "completed",
    queuedMessages: [] as unknown[],
  };
}

it("retains the newest four inactive sessions plus foreground, running and unsent work", () => {
  const sessions = {
    current: saved(0), old: saved(1), a: saved(2), b: saved(3), c: saved(4), d: saved(5),
    pending: { ...saved(0), activeTurnId: "waiting" },
    live: { ...saved(0), isStreaming: true },
    queued: { ...saved(0), queuedMessages: [{}] },
    draft: { ...saved(0), sessionId: null },
    failed: { ...saved(1), messages: [{ role: "user" as const, content: "draft", failedSubmission: true }] },
  };
  const next = trimSessions(sessions, "current");
  expect(Object.keys(next)).toEqual(Object.keys(sessions).filter(key => key !== "old"));
  expect(sessions.old.messages).toHaveLength(1);
});

it("evicts very large inactive sessions even below the count limit", () => {
  const sessions = { a: saved(1), b: saved(2, "x".repeat(4200000)) };
  expect(trimSessions(sessions, "a")).toEqual({ a: sessions.a });
  expect(trimSessions(sessions, "b")).toBe(sessions);
});
