import { act, render, renderHook, waitFor } from "@testing-library/react";
import { useMainTranscript } from "@/features/chat/components/useMainTranscript";
import { useEffect } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import {
  ChatStateAdapterProvider,
  useChatStateAdapter,
} from "@/features/chat/ChatStateAdapter";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  sent: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/session-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-api")>()),
  getSession: mocks.getSession,
}));

vi.mock("@/features/chat/transport/UnifiedTurnClient", () => ({
  UnifiedTurnClient: class {
    connected = true;
    connect() {}
    disconnect() {}
    setResumeState() {}
    send(command: Record<string, unknown>) {
      mocks.sent.push(command);
    }
    sendAwaitingAck(command: Record<string, unknown>) {
      mocks.sent.push(command);
      return Promise.resolve(true);
    }
    cancelCurrentTurn() {
      return Promise.resolve(true);
    }
  },
}));

const session = (id: string) => ({
  id,
  session_id: id,
  title: id,
  created_at: 1,
  updated_at: 1,
  status: "completed" as const,
  active_turns: [],
  preferences: { language: "en" },
  messages: [],
});

let chat: ReturnType<typeof useChatStateAdapter> | null = null;

function Harness() {
  const adapter = useChatStateAdapter();
  useEffect(() => {
    chat = adapter;
  }, [adapter]);
  return null;
}

beforeEach(() => {
  mocks.sent.length = 0;
  mocks.getSession.mockReset().mockImplementation(async (id: string) => session(id));
  chat = null;
});

it("admits a delayed send into the session captured at click time", async () => {
  render(
    <ChatStateAdapterProvider>
      <Harness />
    </ChatStateAdapterProvider>,
  );
  await waitFor(() => expect(chat).not.toBeNull());

  await act(async () => {
    await chat!.loadSession("A");
    await chat!.loadSession("B");
  });
  expect(chat!.state.sessionId).toBe("B");

  await act(async () => {
    await (chat!.sendMessage as unknown as (...args: unknown[]) => Promise<unknown>)(
      "hello",
      [],
      undefined,
      undefined,
      undefined,
      { targetKey: "A" },
    );
  });

  const start = mocks.sent.find((command) => command.type === "start_turn");
  expect(start?.session_id).toBe("A");
});

it("continues the persisted mainline head even when only the daily greeting is shown", async () => {
  const sid = "life_main_send";
  const yesterday = Date.now() / 1000 - 86400;
  mocks.getSession.mockResolvedValue({
    ...session(sid),
    preferences: { lifelong_kind: "main" },
    messages: [
      { id: 51, role: "user", content: "hello", created_at: yesterday },
      { id: 52, role: "assistant", content: "hi", created_at: yesterday, parent_message_id: 51 },
    ],
  });
  const { result } = renderHook(() => {
    const adapter = useChatStateAdapter();
    const display = useMainTranscript(adapter.state, sid);
    return { adapter, display };
  }, { wrapper: ChatStateAdapterProvider });
  await act(async () => { await result.current.adapter.loadSession(sid); });
  expect(result.current.adapter.state.messages[0].createdAt).toBe(yesterday);
  expect(result.current.display.messages).toEqual([]);
  await act(async () => { await result.current.adapter.sendMessage("continue", []); });
  expect(mocks.sent.find(command => command.type === "start_turn")).toMatchObject({
    session_id: sid, config: { _lifelong_head: 52 }, parent_message_id: 52,
  });
  expect(result.current.display.messages.map(m => m.content)).toEqual(["continue", ""]);
  expect(result.current.adapter.state.messages).toHaveLength(4);
});

it("pins an answer to the question's conversation across a delayed send", async () => {
  mocks.getSession.mockImplementation(async (id: string) => ({
    ...session(id),
    status: "running",
    updated_at: Date.now() / 1000,
    active_turns: [{ turn_id: "turn-" + id }],
  }));
  render(<ChatStateAdapterProvider><Harness /></ChatStateAdapterProvider>);
  await waitFor(() => expect(chat).not.toBeNull());
  await act(async () => {
    await chat!.loadSession("A");
    await chat!.loadSession("B");
  });
  expect(chat!.state.sessionId).toBe("B");
  await act(async () => { await chat!.submitUserReply({ text: "yes" }, "A"); });
  expect(mocks.sent.at(-1)).toMatchObject({ type: "submit_user_reply", turn_id: "turn-A" });
  expect(await chat!.submitUserReply({ text: "late" }, "missing")).toBe(false);
});
