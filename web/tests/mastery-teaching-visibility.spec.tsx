import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AssistantMessage, ChatMessageList } from "@/features/chat/messages/ChatMessageList";
import type { StreamEvent } from "@/features/chat/model/protocol";
import { initI18n } from "@/i18n/init";
import { pendingReadSave } from "@/lib/read-range-api";

vi.mock("@/hooks/useVoiceAutoplay", () => ({
  useVoiceAutoplay: () => ({ autoplayEnabled: false }),
}));
// jsdom does not compute the CSS grid fold's zero-height clipping. Keep the real
// disclosure state and contents, substituting only its animated wrapper.
vi.mock("@/components/activity", async (original) => ({
  ...(await original<typeof import("@/components/activity")>()),
  ActivityFold: ({ open, children }: { open: boolean; children: React.ReactNode }) => <div hidden={!open}>{children}</div>,
}));
initI18n("en");
afterEach(() => vi.restoreAllMocks());

const lesson = "A filter lets some particles through and retains others. Its selectivity depends on particle size.";
const transition = "Apply that principle to a new example.";
const question = {
  question_id: "question-1",
  prompt: "Which particles pass through the filter?",
  question_type: "short",
  objective: { id: "objective-1", name: "Selective filters" },
  difficulty: "medium",
  attempt: 1,
  options: [],
  allow_free_text: true,
};

function event(type: StreamEvent["type"], content: string, metadata: Record<string, unknown> = {}): StreamEvent {
  return { type, content, metadata, source: "mastery_path", stage: "responding", timestamp: 1 } as StreamEvent;
}

function lessonEvents(reloaded: boolean, bookkeeping = "mastery_note_explained"): StreamEvent[] {
  const events = [
    event("content", lesson, { call_id: "round-1", call_kind: "agent_loop_round" }),
    event("tool_call", bookkeeping, { call_id: "note-1", tool_name: bookkeeping, assistant_content_offset: lesson.length }),
    event("tool_result", "Recorded", { call_id: "note-1", tool_name: bookkeeping }),
    event("thinking", "Internal assessment planning", { call_id: "round-2" }),
    event("content", transition, { call_id: "round-2", call_kind: "agent_loop_round" }),
    event("tool_call", "mastery_quiz", { call_id: "quiz-1", tool_name: "mastery_quiz", assistant_content_offset: (lesson + transition).length }),
    event("tool_result", "", { tool_call_id: "quiz-1", tool_metadata: { mastery_question: question } }),
    event("done", "", { status: "completed" }),
  ];
  // A persisted semantic preview uses offsets and authoritative message text,
  // without replaying every content delta or reasoning event.
  return reloaded ? events.filter((item) => item.type !== "content" && item.type !== "thinking") : events;
}

const nextStep = "Ready for practice?";
const offset = (lesson + transition).length;
const paused = [
  ...lessonEvents(false).slice(0, 5),
  event("tool_call", "ask_user", {
    call_id: "ask", tool_call_id: "ask", tool_name: "ask_user", assistant_content_offset: offset,
  }),
  event("tool_result", "", {
    tool_call_id: "ask", assistant_content_offset: offset,
    tool_metadata: { ask_user: { questions: [{ id: "next", prompt: nextStep, options: [{ label: "Yes" }] }] } },
  }),
  event("wait_for_input", ""),
].map(item => ({ ...item, source: "chat", turn_id: "lesson-turn" }));
const resumed = [
  ...paused,
  event("progress", "", {
    ask_user_resolved: true, ask_user_tool_call_id: "ask", assistant_content_offset: offset,
    answers: [{ questionId: "next", text: "Yes" }],
  }),
  ...lessonEvents(false).slice(5),
];

describe("Mastery teaching visibility", () => {
  it("keeps the lesson outside the process when an ask_user pause ends in a quiz, including replay", async () => {
    const view = (events: StreamEvent[], isStreaming: boolean) => (
      <AssistantMessage msg={{ content: lesson + transition, capability: "mastery_path", events }} isStreaming={isStreaming} />
    );
    const { rerender } = render(view(paused, true));
    expect(await screen.findByText(nextStep)).toBeVisible();
    for (const trace of [paused, resumed, resumed.filter(e => e.type !== "content" && e.type !== "thinking")]) {
      rerender(view(trace, trace === paused));
      expect(screen.getByText(lesson)).toBeVisible();
      expect(screen.getByText(lesson).closest("[data-read-process]")).toBeNull();
      expect(screen.getByText(transition)).toBeVisible();
      if (trace !== paused) expect(await screen.findByText(question.prompt)).toBeVisible();
    }
  });

  it("lets the learner mark a live lesson at the pause and keeps the marks on the saved reply", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) =>
      init?.method === "PUT" ? Response.json({}) : Response.json({ messages: {}, supports_turn_ranges: true })
    );
    const range = document.createRange();
    range.getClientRects = () => [new DOMRect(0, range.startContainer.textContent === lesson ? 0 : 30, 100, 15)] as unknown as DOMRectList;
    vi.spyOn(document, "createRange").mockReturnValue(range);
    const view = (events: StreamEvent[], id: number, streaming: boolean) => (
      <ChatMessageList
        readRanges masteryStudy sessionId="lesson-session"
        messages={[
          { role: "user", id: 1, content: "Explain" },
          { role: "assistant", id, parentMessageId: 1, content: lesson + transition, events },
        ]}
        isStreaming={streaming}
        onCopyAssistantMessage={vi.fn()} onRegenerateMessage={vi.fn()}
      />
    );
    const { container, rerender } = render(view(paused.slice(0, 5), -1, true));
    expect(container.querySelector("[data-read-rail]")).toBeNull();
    rerender(view(paused, -1, true));
    const track = (state: string) => container.querySelector(`[data-read-track="${state}"]`);
    await waitFor(() => expect(track("understood")).not.toBeNull());
    expect(screen.getByText(lesson).closest("[data-read-process]")).toBeNull();
    fireEvent.keyDown(track("confused")!, { key: "Enter" });
    await act(async () => { await pendingReadSave("lesson-session"); });
    const puts = () => fetch.mock.calls.filter(([, init]) => init?.method === "PUT");
    expect(String(puts()[0][0])).toContain("/messages/turn%3Alesson-turn/read-ranges");
    expect(JSON.parse(String(puts()[0][1]?.body)).ranges).toEqual([
      expect.objectContaining({ state: "confused", quote: lesson }),
    ]);
    rerender(view(resumed, 2, false));
    await waitFor(() => expect(container.querySelector("[data-read-mark]")).not.toBeNull());
    fireEvent.keyDown(track("understood")!, { key: "ArrowDown" });
    fireEvent.keyDown(track("understood")!, { key: "Enter" });
    await act(async () => { await pendingReadSave("lesson-session"); });
    expect(String(puts()[1][0])).toContain("/messages/2/read-ranges");
  });

  it("keeps teaching visible while a quiz is pending and when the turn settles", async () => {
    const events = lessonEvents(false);
    const props = (trace: StreamEvent[], streaming: boolean) => ({
      msg: { content: lesson + transition, capability: "mastery_path", events: trace },
      isStreaming: streaming,
    });
    const view = render(<AssistantMessage {...props(events.slice(0, 5), true)} />);
    expect(screen.getByText(lesson)).toBeVisible();
    const pendingQuiz = [
      ...events.slice(0, 6),
      event("progress", "", { trace_kind: "call_status", call_state: "complete", call_role: "finish", call_id: "round-2" }),
    ];
    view.rerender(<AssistantMessage {...props(pendingQuiz, true)} />);
    expect(screen.getByText(lesson)).toBeVisible();
    expect(screen.getByText(transition)).toBeVisible();
    view.rerender(<AssistantMessage {...props(events, false)} />);
    expect(screen.getByText(lesson)).toBeVisible();
    expect(screen.getByText(transition)).toBeVisible();
    expect(await screen.findByText(question.prompt)).toBeVisible();
  });

  it("keeps a teaching-only turn visible after its final bookkeeping tool", async () => {
    const events = lessonEvents(false).slice(0, 3);
    render(<AssistantMessage msg={{ content: lesson, capability: "mastery_path", events }} />);
    expect(screen.getByText(lesson)).toBeVisible();
  });

  it.each([false, true])("keeps the lesson visible across bookkeeping (reloaded=%s)", async (reloaded) => {
    render(<AssistantMessage msg={{ content: lesson + transition, capability: "mastery_path", events: lessonEvents(reloaded) }} />);
    expect(screen.getByText(lesson)).toBeVisible();
    expect(screen.getByText(transition)).toBeVisible();
    expect(await screen.findByText(question.prompt)).toBeVisible();
    const reasoning = screen.queryByText("Internal assessment planning");
    if (reasoning) expect(reasoning).not.toBeVisible();
  });

  it("does not hide an existing lesson when later work retrieves more sources", async () => {
    render(<AssistantMessage msg={{ content: lesson + transition, capability: "mastery_path", events: lessonEvents(false, "rag") }} />);
    expect(screen.getByText(lesson)).toBeVisible();
    expect(screen.getByText(transition)).toBeVisible();
    expect(await screen.findByText(question.prompt)).toBeVisible();
  });

  it("keeps ordinary chat commentary folded when no Mastery question is posed", async () => {
    const events = lessonEvents(false, "rag").filter((item) => !(item.type === "tool_result" && item.metadata?.tool_metadata));
    render(<AssistantMessage msg={{ content: lesson + transition, capability: "chat", events }} />);
    expect(screen.queryByText(lesson)).not.toBeVisible();
  });

  it("folds an earlier resolved clarification without losing the tutor's prose around it", async () => {
    const planning = "First choose which source to use.";
    const events = [
      event("content", planning, { call_id: "planning-round", call_kind: "agent_loop_round" }),
      event("tool_call", "ask_user", { call_id: "clarification-1", tool_name: "ask_user", assistant_content_offset: planning.length }),
      event("tool_result", "", { tool_call_id: "clarification-1", tool_metadata: { ask_user: { questions: [{ id: "source", prompt: "Which source?" }] } } }),
      event("progress", "", { ask_user_resolved: true, ask_user_tool_call_id: "clarification-1", answers: [{ questionId: "source", text: "Textbook" }], assistant_content_offset: planning.length }),
      ...lessonEvents(false),
    ];
    render(<AssistantMessage msg={{ content: planning + lesson + transition, capability: "mastery_path", events }} />);
    expect(screen.getByText(planning)).toBeVisible();
    expect(screen.queryByText("Which source?")).not.toBeVisible();
    expect(screen.getByText(lesson)).toBeVisible();
    expect(await screen.findByText(question.prompt)).toBeVisible();
  });

  it("preserves an explanation despite a legacy rejection marker", async () => {
    const rejected = "An explanation addressing the learner’s objection.";
    const events = [
      event("content", rejected, { call_id: "rejected-round", call_kind: "agent_loop_round" }),
      event("progress", "", { trace_kind: "call_status", call_state: "complete", answer_visible: false, call_id: "rejected-round" }),
      ...lessonEvents(false),
    ];
    render(<AssistantMessage msg={{ content: rejected + lesson + transition, capability: "mastery_path", events }} />);
    expect(screen.getByText((text) => text.includes(rejected))).toBeVisible();
    expect(screen.getByText(lesson)).toBeVisible();
    expect(await screen.findByText(question.prompt)).toBeVisible();
  });
});
