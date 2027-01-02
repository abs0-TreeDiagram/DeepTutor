import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import QuizFollowupTabBody from "@/components/quiz/QuizFollowupTabBody";
import {
  QuizFollowupProvider,
  useQuizFollowupController,
  type QuizFollowupController,
  type QuizFollowupTabContext,
} from "@/context/QuizFollowupContext";
import type { StreamEvent } from "@/features/chat/model/protocol";
import { initI18n } from "@/i18n/init";
import { setThinkingDisplay } from "@/lib/thinking-display";

const api = vi.hoisted(() => ({
  getSession: vi.fn(),
  clients: [] as Array<(event: StreamEvent) => void>,
}));
vi.mock("@/lib/session-api", () => ({ getSession: api.getSession }));
vi.mock("@/lib/session-events", () => ({ notifySessionsChanged: vi.fn() }));
vi.mock("@/features/chat/transport/UnifiedTurnClient", () => ({
  UnifiedTurnClient: class {
    connected = true;
    constructor(onEvent: (event: StreamEvent) => void) { api.clients.push(onEvent); }
    connect() {}
    send() {}
    disconnect() {}
  },
}));
vi.mock("@/components/chat/home/SessionActivityPanel", () => ({ ACTIVITY_TILE: "" }));
vi.mock("@/components/common/MarkdownRenderer", () => ({
  default: ({ content }: { content: string }) => <div data-testid="formatted">{content}</div>,
}));
vi.mock("@/components/quiz/FollowupChatComposer", () => ({
  default: () => <input aria-label="draft" />,
}));
vi.mock("@/features/chat/trace", () => ({ TraceFlow: () => null, StreamingStatus: () => null }));

initI18n("en");
const key = "side-chat:parent:live";
const context: QuizFollowupTabContext = {
  questionKey: key,
  question: {
    question_id: key, question: "", question_type: "concept",
    correct_answer: "", explanation: "",
  },
  sideChat: { parentSessionId: "parent", leafMessageId: 3, responder: { kind: "dito" } },
  userAnswer: "", isCorrect: null, answerImages: [], aiJudgment: "",
  parentQuizSessionId: null, notebookEntryId: null, followupSessionId: null,
  language: "en", tabLabel: "Side chat",
};
const chunk = { trace_kind: "llm_chunk", call_kind: "agent_loop_round", call_id: "c1" };
function event(
  type: StreamEvent["type"], content = "", metadata: Record<string, unknown> = chunk,
): StreamEvent {
  return {
    type, content, metadata, stage: "responding", source: "chat",
    turn_id: "turn", session_id: "session", timestamp: 1, seq: 1,
  };
}

let controller: QuizFollowupController;
function Probe() {
  const value = useQuizFollowupController();
  useEffect(() => { controller = value; }, [value]);
  return null;
}
function view(open: boolean, questionKey = key) {
  return (
    <QuizFollowupProvider>
      <Probe />
      <QuizFollowupTabBody
        key={questionKey}
        open={open}
        context={{ ...context, questionKey }}
      />
    </QuizFollowupProvider>
  );
}

beforeEach(() => {
  api.clients.length = 0;
  api.getSession.mockReset();
});
afterEach(() => {
  cleanup();
  setThinkingDisplay(false);
});

it("hides inline thinking without removing code fences or learner text", () => {
  render(view(true));
  act(() => controller.hydrateThread(key, "session", [
    { role: "user", content: "<think>user example</think>" },
    { role: "assistant", content: "<think>internal</think>Result\n\n~~~\n<think>code</think>\n~~~" },
  ]));
  const rendered = screen.getByTestId("formatted");
  expect(screen.getByText("<think>user example</think>")).toBeVisible();
  expect(rendered).toHaveTextContent("Result");
  expect(rendered).toHaveTextContent("<think>code</think>");
  expect(rendered).not.toHaveTextContent("internal");
  act(() => setThinkingDisplay(true));
  expect(rendered).toHaveTextContent("internal");
  act(() => setThinkingDisplay(false));
  expect(rendered).not.toHaveTextContent("internal");
});

it("releases closed transcripts, retains the composer and restores a scrolled-up position", async () => {
  const panel = render(view(true));
  act(() => controller.hydrateThread(key, "session", [
    { role: "assistant", content: "Derivation" },
  ]));
  const editor = screen.getByLabelText("draft");
  fireEvent.change(editor, { target: { value: "Unsent" } });
  const scroll = panel.container.querySelector<HTMLElement>("[data-chat-scroll-root]")!;
  Object.defineProperty(scroll, "scrollHeight", { value: 2000 });
  Object.defineProperty(scroll, "clientHeight", { value: 500 });
  scroll.scrollTop = 750;
  fireEvent.scroll(scroll);
  expect(screen.getByTestId("formatted")).toHaveTextContent("Derivation");
  panel.rerender(view(false));
  await waitFor(() => expect(screen.queryByTestId("formatted")).toBeNull());
  scroll.scrollTop = 0;
  fireEvent.scroll(scroll);
  panel.rerender(view(true));
  expect(screen.getByTestId("formatted")).toHaveTextContent("Derivation");
  expect(scroll.scrollTop).toBe(750);
  expect(screen.getByLabelText("draft")).toBe(editor);
  expect(editor).toHaveValue("Unsent");
  expect(api.getSession).not.toHaveBeenCalled();
});

it("continues a hidden stream, groups adjacent chunks and follows new output on return", async () => {
  const panel = render(view(true));
  act(() => controller.sendMessage({ questionKey: key, content: "Go", attachments: [] }));
  const emit = api.clients[0];
  act(() => {
    emit(event("session", "", { session_id: "session", turn_id: "turn" }));
    emit(event("thinking", "hidden"));
    emit(event("content", "A"));
    emit(event("content", "B"));
  });
  await screen.findByText("AB");
  panel.rerender(view(false));
  await waitFor(() => expect(screen.queryByTestId("formatted")).toBeNull());
  act(() => {
    emit(event("tool_call", "read", { call_id: "tool" }));
    emit(event("content", "C"));
    emit(event("content", "D", { ...chunk, call_id: "c2" }));
    emit(event("done", "", { status: "completed", assistant_message_id: 2 }));
  });
  const last = controller.getThread(key).messages.at(-1)!;
  expect(last.events?.map((e) => e.content)).toEqual(["AB", "read", "C", "D"]);
  expect(last.content).toBe("ABCD");
  expect(screen.queryByTestId("formatted")).toBeNull();
  const scroll = panel.container.querySelector<HTMLElement>("[data-chat-scroll-root]")!;
  Object.defineProperty(scroll, "scrollHeight", { value: 2000 });
  panel.rerender(view(true));
  expect(screen.getByTestId("formatted")).toHaveTextContent("ABCD");
  expect(scroll.scrollTop).toBe(2000);
});

it("does not reset a partially filled picker when it drops the surrounding prose", async () => {
  const panel = render(view(true));
  act(() => controller.updateThread(key, (state) => ({
    ...state,
    isStreaming: true, activeTurnId: "turn",
    messages: [{ role: "assistant", content: "Intro", events: [
      event("content", "Intro"),
      event("tool_result", "", {
        tool_call_id: "pick",
        tool_metadata: {
          ask_user: { questions: [{
            id: "q1", prompt: "Continue?", options: [{ label: "Yes" }, { label: "No" }],
            allow_free_text: true, placeholder: "Your preference",
          }] },
        },
      }),
    ] }],
  })));
  fireEvent.click(screen.getByText("Something else…"));
  const input = screen.getByPlaceholderText("Your preference");
  fireEvent.change(input, { target: { value: "Only step two" } });
  panel.rerender(view(false));
  await waitFor(() => expect(screen.queryByText("Intro")).toBeNull());
  panel.rerender(view(true));
  expect(screen.getByPlaceholderText("Your preference")).toHaveValue("Only step two");
});

it("evicts only saved, idle side histories and reloads their original server session", async () => {
  const panel = render(view(true));
  act(() => controller.hydrateThread(key, "original", [
    { role: "assistant", content: "Old reply" },
  ]));
  panel.rerender(view(true, "busy"));
  act(() => controller.updateThread("busy", (prev) => ({
    ...prev, activeTurnId: "turn", isStreaming: true, sessionId: "live",
    messages: [{ role: "assistant", content: "Keep" }],
  })));
  for (let i = 0; i < 5; i++) {
    const tab = `tab-${i}`;
    panel.rerender(view(true, tab));
    act(() => controller.hydrateThread(tab, `session-${i}`, [
      { role: "assistant", content: "Reply" },
    ]));
  }
  expect(controller.getThread(key).messages).toHaveLength(0);
  expect(controller.getThread("busy").messages).toHaveLength(1);
  expect(controller.getThread("tab-0").messages).toHaveLength(1);
  api.getSession.mockRejectedValueOnce(new Error("temporarily offline"))
    .mockResolvedValueOnce({ messages: [
      { role: "assistant", content: "Old reply", events: [event("thinking", "hidden")] },
    ] });
  panel.rerender(view(true));
  fireEvent.click(await screen.findByText("Retry"));
  expect(await screen.findByText("Old reply")).toBeVisible();
  expect(api.getSession).toHaveBeenCalledWith("original", expect.any(AbortSignal));
  // The provider refreshes the controller snapshot in an effect after render.
  await waitFor(() => expect(controller.getThread(key).messages[0]?.events).toEqual([]));
});
