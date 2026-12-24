import { StrictMode, useCallback } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChatStateAdapterProvider,
  useChatStateAdapter,
} from "@/features/chat/ChatStateAdapter";
import { useMasteryStudySession } from "@/hooks/useMasteryStudySession";
import { MasteryStudy } from "@/components/space/learning/MasteryStudy";
import { useMasteryOpening } from "@/hooks/useMasteryOpening";
import { isMasteryDraftSendReady } from "@/lib/mastery-study-route";
import { setPendingPrompt } from "@/lib/pending-prompt";
import {
  setPendingLLMSelection,
} from "@/lib/pending-llm-selection";
import { masteryOpeningScope, NO_OPENING } from "@/lib/mastery-mode";
import { initI18n } from "@/i18n/init";

initI18n("en");
const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  revision: 0,
  topic: vi.fn(),
  hint: vi.fn(),
  sessions: vi.fn(),
  getSession: vi.fn(),
  replace: vi.fn(),
  requests: [] as Record<string, unknown>[],
  emit: undefined as
    undefined | ((event: Record<string, unknown>) => void),
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const router = { replace: mocks.replace };
vi.mock("@/lib/learning-api", () => ({
  fetchMasteryTopic: mocks.topic,
  fetchMasteryTopicSessions: mocks.sessions,
  fetchMasteryAskHint: mocks.hint,
}));
vi.mock("@/components/chat/home/ChatViewerBridges", () => ({ ChatViewerBridges: () => null }));
vi.mock("@/components/layout/instance-crumbs", () => ({ MasteryPathCrumb: () => null }));
vi.mock("@/components/space/learning/MasteryComposer", () => ({
  MasteryComposer: ({ placeholder, disabled }: { placeholder: string; disabled: boolean }) =>
    <textarea placeholder={placeholder} disabled={disabled} />,
}));
vi.mock("@/lib/session-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-api")>()),
  getSession: mocks.getSession,
}));
vi.mock("@/hooks/useMasteryPathActivity", () => ({
  useMasteryPathActivity: () => ({
    revision: mocks.revision,
    refresh: mocks.refresh,
  }),
}));
vi.mock("@/features/chat/transport/UnifiedTurnClient", () => ({
  UnifiedTurnClient: class {
    connected = true;
    constructor(emit: typeof mocks.emit) {
      mocks.emit = emit;
    }
    connect() {}
    disconnect() {}
    setResumeState() {}
    send(message: Record<string, unknown>) {
      mocks.requests.push(message);
    }
    sendAwaitingAck(message: Record<string, unknown>) {
      mocks.requests.push(message);
      return Promise.resolve(true);
    }
  },
}));
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const topic = (pathId: string) => ({
  path_id: pathId,
  sources: [],
  map: {
    modules: [],
    counts: { mastered: 0, learning: 0, new: 0, total: 0 },
  },
});
function Harness({
  pathId,
  sessionId,
}: {
  pathId: string;
  sessionId?: string;
}) {
  const { state, sendMessage } = useChatStateAdapter();
  const session = useMasteryStudySession(
    pathId,
    sessionId,
    "outline",
  );
  const submit = useCallback(
    (content: string) => {
      if (
        session.sessionLoading ||
        session.sessionError ||
        state.isStreaming
      )
        return false;
      sendMessage(content);
      return true;
    },
    [
      sendMessage,
      session.sessionLoading,
      session.sessionError,
      state.isStreaming,
    ],
  );
  useMasteryOpening({
    pathId,
    topicReady: Boolean(session.topic) && !session.archived,
    hasMessages: state.messages.length > 0,
    sessionLoading: session.sessionLoading,
    sessionError: session.sessionError,
    sessionMode: session.sessionMode,
    isStreaming: state.isStreaming,
    submit,
  });
  return (
    <>
      <span data-testid="loading">
        {String(session.sessionLoading)}
      </span>
      <span data-testid="error">{session.sessionError}</span>
      <span data-testid="server-id">{state.sessionId ?? "none"}</span>
    </>
  );
}
const view = (pathId: string, sessionId?: string) => (
  <StrictMode>
    <ChatStateAdapterProvider>
      <Harness pathId={pathId} sessionId={sessionId} />
    </ChatStateAdapterProvider>
  </StrictMode>
);
const starts = () =>
  mocks.requests.filter((r) => r.type === "start_turn");
beforeEach(() => {
  mocks.revision = 0;
  mocks.requests.length = 0;
  mocks.emit = undefined;
  mocks.topic.mockReset();
  mocks.hint.mockResolvedValue("");
  mocks.sessions.mockReset();
  mocks.getSession.mockReset();
  mocks.replace.mockClear();
});

describe("archived mastery sessions", () => {
  const archived = {
    ...topic("algebra"),
    name: "Algebra",
    metadata: { status: "archived" },
    next: {},
  };

  it("links an archived draft back to the course without starting a conversation", async () => {
    mocks.topic.mockResolvedValue(archived);
    render(<ChatStateAdapterProvider>
      <MasteryStudy pathId="algebra" requestedMode="review" />
    </ChatStateAdapterProvider>);
    expect(await screen.findByRole("link", { name: "Restore from course details" }))
      .toHaveAttribute("href", "/learning/mastery/algebra");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(mocks.hint).not.toHaveBeenCalled();
    expect(mocks.sessions).not.toHaveBeenCalled();
    expect(starts()).toHaveLength(0);
  });

  it.each([true, false])("opens an archived lesson read-only even when empty (%s)", async (empty) => {
    mocks.topic.mockResolvedValue(archived);
    mocks.sessions.mockResolvedValue([{ session_id: "lesson" }]);
    mocks.getSession.mockResolvedValue({
      session_id: "lesson",
      messages: empty ? [] : [{ id: 1, role: "user", content: "My saved explanation" }],
      preferences: { workspace_mode: "mastery_path", mastery_path_id: "algebra", mastery_session_mode: "review" },
    });
    render(<ChatStateAdapterProvider>
      <MasteryStudy pathId="algebra" routeSessionId="lesson" />
    </ChatStateAdapterProvider>);
    expect(await screen.findByText("This course is archived. You can still read this conversation."))
      .toBeInTheDocument();
    await waitFor(() => expect(mocks.getSession).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText("Reopening this session…")).toBeNull());
    if (!empty) expect(await screen.findByText("My saved explanation")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Review what is due today|Edit/ })).toBeNull();
    expect(screen.queryByRole("link", { name: "Start a new session" })).toBeNull();
    expect(mocks.hint).not.toHaveBeenCalled();
    expect(starts()).toHaveLength(0);
  });
});

describe("mastery session objectives", () => {
  it("lets a draft change mode without sending, freezing or falling back to a new point", async () => {
    const draft = {
      ...topic("geometry"),
      name: "Geometry",
      metadata: { status: "active" },
      map: {
        ...topic("geometry").map,
        modules: [{ id: "m", name: "Surfaces", knowledge_points: [
          { id: "new", name: "Geodesics", status: "new" },
        ] }],
      },
    };
    mocks.topic.mockImplementation(async (_, { masteryMode }) => ({
      ...draft, next: masteryMode === "study"
        ? { action: "probe", knowledge_point_id: "new", knowledge_point_name: "Geodesics" }
        : { action: "complete" },
    }));
    render(<ChatStateAdapterProvider>
      <MasteryStudy pathId="geometry" />
    </ChatStateAdapterProvider>);
    expect(await screen.findByPlaceholderText(/Geodesics/)).toBeEnabled();
    const modes = screen.getByRole("group", { name: "Conversation mode" }).querySelectorAll("button");
    fireEvent.click(modes[2]);
    await waitFor(() => expect(mocks.hint).toHaveBeenCalledWith(
      "geometry", "", expect.objectContaining({ masteryMode: "review" }),
    ));
    expect(screen.getByPlaceholderText(/Geometry/)).toBeEnabled();
    expect(starts()).toHaveLength(0);
    fireEvent.click(modes[1]);
    expect(await screen.findByPlaceholderText(/Geodesics/)).toBeEnabled();
    expect(starts()).toHaveLength(0);
  });

  it("refetches the step when a session resumes study and discards late review data", async () => {
    const pending = deferred<ReturnType<typeof topic>>();
    mocks.topic.mockImplementation(async (_, { masteryMode }) =>
      masteryMode === "review" ? pending.promise : {
        ...topic("geometry"), next: { knowledge_point_id: "new" },
      },
    );
    mocks.sessions.mockResolvedValue([{ session_id: "lesson" }]);
    mocks.getSession.mockResolvedValue({
      session_id: "lesson", messages: [],
      preferences: { workspace_mode: "mastery_path", mastery_path_id: "geometry", mastery_session_mode: "review" },
    });
    const { result } = renderHook(() => ({
      ...useMasteryStudySession("geometry", "lesson"),
      setMode: useChatStateAdapter().setMasterySessionMode,
    }), { wrapper: ChatStateAdapterProvider });
    await waitFor(() => expect(mocks.topic).toHaveBeenCalledWith(
      "geometry", expect.objectContaining({ sessionId: "lesson", masteryMode: "review" }),
    ));
    act(() => result.current.setMode("study"));
    await waitFor(() => expect(result.current.currentStep?.knowledge_point_id).toBe("new"));
    await act(async () => pending.resolve(topic("geometry")));
    expect(result.current.currentStep?.knowledge_point_id).toBe("new");
    expect(mocks.getSession).toHaveBeenCalledTimes(1);
  });
});

describe("mastery opening binding", () => {
  it("waits for an empty topic's draft and sends exactly once with its path", async () => {
    const pending = deferred<ReturnType<typeof topic>>();
    mocks.topic.mockReturnValue(pending.promise);
    setPendingPrompt("Design my outline", masteryOpeningScope("topic_created", "outline"));
    render(view("topic_created"));
    expect(starts()).toHaveLength(0);
    expect(screen.getByTestId("loading")).toHaveTextContent("true");
    await act(async () => pending.resolve(topic("topic_created")));
    await waitFor(() => expect(starts()).toHaveLength(1));
    expect(starts()[0]).toMatchObject({
      workspace_mode: "mastery_path",
      mastery_path_id: "topic_created",
      mastery_session_mode: "outline",
      content: "Design my outline",
    });
    expect(screen.getByTestId("server-id")).toHaveTextContent("none");
    await act(async () =>
      mocks.emit?.({
        type: "session",
        metadata: { session_id: "unified_bound" },
      }),
    );
    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith(
        "/learning/mastery/topic_created/sessions/unified_bound",
        {
          scroll: false,
        },
      ),
    );
    expect(starts()).toHaveLength(1);
  });

  it("ignores a delayed topic after switching paths", async () => {
    const old = deferred<ReturnType<typeof topic>>();
    const next = deferred<ReturnType<typeof topic>>();
    mocks.topic.mockImplementation((id: string) =>
      id === "topic_old" ? old.promise : next.promise,
    );
    const rendered = render(view("topic_old"));
    rendered.rerender(view("topic_next"));
    await act(async () => old.resolve(topic("topic_old")));
    expect(starts()).toHaveLength(0);
    await act(async () => next.resolve(topic("topic_next")));
    await waitFor(() => expect(starts()).toHaveLength(1));
    expect(starts()[0]).toMatchObject({
      mastery_path_id: "topic_next",
    });
  });

  it("does not send when existing-session membership fails", async () => {
    mocks.topic.mockResolvedValue(topic("topic_created"));
    mocks.sessions.mockResolvedValue([]);
    render(view("topic_created", "other_session"));
    await waitFor(() =>
      expect(screen.getByTestId("error").textContent).toContain(
        "different topic",
      ),
    );
    expect(starts()).toHaveLength(0);
  });

  it("blocks opening while an existing session loads and after failure", async () => {
    const pending = deferred<never>();
    mocks.topic.mockResolvedValue(topic("topic_created"));
    mocks.sessions.mockResolvedValue([{ session_id: "session_saved" }]);
    mocks.getSession.mockReturnValue(pending.promise);
    render(view("topic_created", "session_saved"));
    await waitFor(() => expect(mocks.getSession).toHaveBeenCalled());
    expect(starts()).toHaveLength(0);
    await act(async () =>
      pending.reject(new Error("Session unavailable")),
    );
    await waitFor(() =>
      expect(screen.getByTestId("error")).toHaveTextContent(
        "Session unavailable",
      ),
    );
    expect(starts()).toHaveLength(0);
  });

  it("preserves an existing session's stored study mode", async () => {
    mocks.topic.mockResolvedValue(topic("topic_created"));
    mocks.sessions.mockResolvedValue([{ session_id: "session_saved" }]);
    mocks.getSession.mockResolvedValue({
      session_id: "session_saved",
      messages: [],
      preferences: {
        workspace_mode: "mastery_path",
        mastery_path_id: "topic_created",
        mastery_session_mode: "study",
      },
    });
    render(view("topic_created", "session_saved"));
    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );
    expect(screen.getByTestId("server-id")).toHaveTextContent(
      "session_saved",
    );
    expect(starts()).toHaveLength(0);
  });

  it("refreshes the learning map without reloading an existing conversation", async () => {
    mocks.topic.mockResolvedValue(topic("topic_created"));
    mocks.sessions.mockResolvedValue([{ session_id: "session_saved" }]);
    mocks.getSession.mockResolvedValue({
      session_id: "session_saved",
      messages: [],
      preferences: {
        workspace_mode: "mastery_path",
        mastery_path_id: "topic_created",
        mastery_session_mode: "study",
      },
    });
    const rendered = render(view("topic_created", "session_saved"));
    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );
    const loads = mocks.getSession.mock.calls.length;
    const topics = mocks.topic.mock.calls.length;
    mocks.revision++;
    rendered.rerender(view("topic_created", "session_saved"));
    await waitFor(() =>
      expect(mocks.topic.mock.calls.length).toBeGreaterThan(topics),
    );
    expect(mocks.getSession).toHaveBeenCalledTimes(loads);
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
  });

  it("discards an in-flight session snapshot after switching paths", async () => {
    const pending = deferred<Record<string, unknown>>();
    mocks.topic.mockImplementation((id: string) =>
      Promise.resolve(topic(id)),
    );
    mocks.sessions.mockResolvedValue([{ session_id: "session_old" }]);
    mocks.getSession.mockReturnValue(pending.promise);
    const rendered = render(view("topic_old", "session_old"));
    await waitFor(() => expect(mocks.getSession).toHaveBeenCalled());
    const signal = mocks.getSession.mock.calls[0][1] as AbortSignal;
    rendered.rerender(view("topic_next"));
    await waitFor(() => expect(starts()).toHaveLength(1));
    expect(signal.aborted).toBe(true);
    await act(async () =>
      pending.resolve({ session_id: "session_old", messages: [] }),
    );
    expect(screen.getByTestId("server-id")).toHaveTextContent("none");
    expect(starts()).toHaveLength(1);
  });

  it("ignores an old membership response after navigating to a new draft", async () => {
    const membership = deferred<unknown[]>();
    mocks.topic.mockImplementation((id: string) =>
      Promise.resolve(topic(id)),
    );
    mocks.sessions.mockReturnValue(membership.promise);
    const rendered = render(view("topic_old", "old_session"));
    await waitFor(() => expect(mocks.sessions).toHaveBeenCalled());
    rendered.rerender(view("topic_next"));
    await waitFor(() => expect(starts()).toHaveLength(1));
    await act(async () =>
      membership.resolve([{ session_id: "old_session" }]),
    );
    expect(starts()).toHaveLength(1);
    expect(screen.getByTestId("error")).toBeEmptyDOMElement();
  });

  it("sends a picked llm_selection on the very first start_turn once", async () => {
    mocks.topic.mockResolvedValue(topic("topic_llm_pick"));
    setPendingPrompt("Design my outline", masteryOpeningScope("topic_llm_pick", "outline"));
    setPendingLLMSelection(
      "mastery.outline.topic_llm_pick",
      { profile_id: "profile_pick", model_id: "model_m" },
    );
    render(view("topic_llm_pick"));
    await waitFor(() => expect(starts()).toHaveLength(1));
    expect(starts()[0].llm_selection).toEqual({
      profile_id: "profile_pick",
      model_id: "model_m",
    });
    expect(starts()).toHaveLength(1);
  });

  it("keeps llm_selection null without a pending pick", async () => {
    mocks.topic.mockResolvedValue(topic("topic_llm_none"));
    setPendingPrompt("Design my outline", masteryOpeningScope("topic_llm_none", "outline"));
    render(view("topic_llm_none"));
    await waitFor(() => expect(starts()).toHaveLength(1));
    expect(starts()[0].llm_selection).toBeNull();
    expect(starts()).toHaveLength(1);
  });

  it("does not leak a pending model into another topic's first request", async () => {
    const old = deferred<ReturnType<typeof topic>>();
    const next = deferred<ReturnType<typeof topic>>();
    mocks.topic.mockImplementation((id: string) =>
      id === "topic_llm_old" ? old.promise : next.promise,
    );
    setPendingPrompt("Design my outline", masteryOpeningScope("topic_llm_old", "outline"));
    setPendingLLMSelection(
      "mastery.outline.topic_llm_old",
      { profile_id: "profile_old", model_id: "model_m" },
    );
    const rendered = render(view("topic_llm_old"));
    rendered.rerender(view("topic_llm_next"));
    await act(async () => old.resolve(topic("topic_llm_old")));
    expect(starts()).toHaveLength(0);
    await act(async () => next.resolve(topic("topic_llm_next")));
    await waitFor(() => expect(starts()).toHaveLength(1));
    expect(starts()[0].llm_selection).toBeNull();
    expect(starts()).toHaveLength(1);
  });

  it("keeps an existing outline session's persisted llm_selection", async () => {
    mocks.topic.mockResolvedValue(topic("topic_llm_saved"));
    mocks.sessions.mockResolvedValue([{ session_id: "session_llm_saved" }]);
    mocks.getSession.mockResolvedValue({
      session_id: "session_llm_saved",
      messages: [],
      preferences: {
        workspace_mode: "mastery_path",
        mastery_path_id: "topic_llm_saved",
        mastery_session_mode: "outline",
        llm_selection: { profile_id: "profile_saved", model_id: "model_n" },
      },
    });
    setPendingPrompt("Design my outline", masteryOpeningScope("topic_llm_saved", "outline"));
    setPendingLLMSelection(
      "mastery.outline.topic_llm_saved",
      { profile_id: "profile_saved", model_id: "model_m" },
    );
    render(view("topic_llm_saved", "session_llm_saved"));
    await waitFor(() => expect(starts()).toHaveLength(1));
    expect(starts()[0].llm_selection).toEqual({ profile_id: "profile_saved", model_id: "model_n" });
    expect(starts()).toHaveLength(1);
  });
});

it("only admits the exact committed draft and configuration", () => {
  const ready = {
    binding: { routeKey: "topic:new", draftKey: "draft-new" },
    routeKey: "topic:new",
    sessionKey: "draft-new",
    workspaceMode: "mastery_path",
    masteryPathId: "topic",
    pathId: "topic",
    masterySessionMode: "outline",
    requestedMode: "outline",
  };
  expect(isMasteryDraftSendReady(ready)).toBe(true);
  for (const override of [
    { binding: null },
    { sessionKey: "old-session" },
    { sessionKey: "draft-old" },
    { routeKey: "other:new" },
    { workspaceMode: "chat" },
    { masteryPathId: "other" },
    { masterySessionMode: "study" },
  ])
    expect(isMasteryDraftSendReady({ ...ready, ...override })).toBe(
      false,
    );
});


it("retries the named due items when the first submission is declined", () => {
  const pathId = "needs-retry";
  const prompt = "Review quadratics and parabolas";
  setPendingPrompt(prompt, masteryOpeningScope(pathId, "review"));
  const submit = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  const view = renderHook(({ busy }) => useMasteryOpening({
    pathId, topicReady: true, hasMessages: false, sessionLoading: false,
    sessionError: null, sessionMode: "review", isStreaming: busy, submit,
  }), { initialProps: { busy: false } });
  view.rerender({ busy: true });
  view.rerender({ busy: false });
  expect(submit.mock.calls).toEqual([[prompt], [prompt]]);
});

it("opens silently when the hand-off asked for no opening", () => {
  // The dashboard's due-review card only chooses where the review starts.
  // The conversation must open empty: no named items, and no fallback opener
  // either — the learner writes the first message themselves.
  const pathId = "silent-review";
  setPendingPrompt(NO_OPENING, masteryOpeningScope(pathId, "review"));
  const submit = vi.fn().mockReturnValue(true);
  const view = renderHook(({ busy }) => useMasteryOpening({
    pathId, topicReady: true, hasMessages: false, sessionLoading: false,
    sessionError: null, sessionMode: "review", isStreaming: busy, submit,
  }), { initialProps: { busy: false } });
  view.rerender({ busy: true });
  view.rerender({ busy: false });
  expect(submit).not.toHaveBeenCalled();
});
