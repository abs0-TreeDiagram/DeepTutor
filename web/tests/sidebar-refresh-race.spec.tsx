import { act, render, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listAllSessions: vi.fn(),
  topics: vi.fn(),
  token: { value: 0 },
  shellProps: [] as Array<{ sessions?: Array<{ title: string }>; loadingSessions?: boolean }>,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/lib/workspace-scope", () => ({
  activeWorkspaceId: () => "",
  navigateTask: vi.fn(),
}));

vi.mock("@/lib/session-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-api")>()),
  listAllSessions: mocks.listAllSessions,
  deleteSession: vi.fn(),
  updateSessionTitle: vi.fn(),
  updateSessionOrganization: vi.fn(),
}));

vi.mock("@/lib/reading-workspace-api", () => ({
  fetchReadingCollectionIndex: () => Promise.resolve([]),
}));

vi.mock("@/lib/learning-api", () => ({
  fetchMasteryTopicIndex: mocks.topics,
}));

vi.mock("@/lib/session-events", () => ({
  subscribeSessionChanges: () => () => {},
}));

vi.mock("@/lib/session-unread", () => ({
  reconcileUnread: () => {},
}));

vi.mock("@/context/AppShellContext", () => ({
  useAppShell: () => ({ activeSessionId: null, setActiveSessionId: vi.fn() }),
}));

vi.mock("@/lib/learning-routes", () => ({
  readingCollectionRoute: () => "/reading",
}));

vi.mock("@/features/chat/ChatStateAdapter", () => ({
  useChatStateAdapter: () => ({
    newSession: () => {},
    configureSession: () => {},
    cancelStreamingTurn: () => {},
    selectedSessionId: null,
    sessionStatuses: {},
    sidebarRefreshToken: mocks.token.value,
  }),
}));

vi.mock("@/components/auth/LogoutButton", () => ({ LogoutButton: () => null }));
vi.mock("@/components/auth/AdminLink", () => ({ AdminLink: () => null }));
vi.mock("@/components/auth/ProfileLink", () => ({ ProfileLink: () => null }));

vi.mock("@/features/ui-layout/slots", () => ({
  LayoutSidebarShell: (props: { sessions?: Array<{ title: string }>; loadingSessions?: boolean }) => {
    mocks.shellProps.push(props);
    return null;
  },
}));

import WorkspaceSidebar from "@/components/sidebar/WorkspaceSidebar";
import UtilitySidebar from "@/components/sidebar/UtilitySidebar";

const row = (title: string) => ({
  session_id: "s1",
  title,
  updated_at: 1,
  created_at: 1,
  status: "completed" as const,
  preferences: {},
  content_workspace_id: "",
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  mocks.listAllSessions.mockReset();
  mocks.topics.mockReset().mockResolvedValue([]);
  mocks.shellProps.length = 0;
  mocks.token.value = 0;
});

it.each([WorkspaceSidebar, UtilitySidebar])(
  "%s hides archived courses and restores the original conversation preferences",
  async (Sidebar) => {
    const topic = { path_id: "algebra", name: "Algebra", emoji: "" };
    const pinned = {
      ...row("Pinned lesson"),
      preferences: { workspace_mode: "mastery_path", mastery_path_id: topic.path_id, pinned: true },
    };
    const rows = [
      pinned,
      { ...pinned, session_id: "single", preferences: { ...pinned.preferences, archived: true } },
      { ...row("Thread"), session_id: "thread", preferences: { parent_session_id: "s1" } },
      { ...row("Chat"), session_id: "chat" },
      { ...row("Unknown"), session_id: "unknown", preferences: { ...pinned.preferences, mastery_path_id: "missing" } },
    ];
    mocks.listAllSessions.mockResolvedValue(rows);
    mocks.topics.mockResolvedValue([{ ...topic, status: "archived" }]);
    render(<Sidebar />);
    const sessions = () => mocks.shellProps.at(-1)?.sessions;
    await waitFor(() => expect(sessions()).toEqual(rows.slice(3)));
    expect(mocks.topics).toHaveBeenCalledWith({ status: "all" });
    mocks.topics.mockResolvedValue([{ ...topic, status: "active" }]);
    await act(async () => { window.dispatchEvent(new Event("mastery-topics-changed")); });
    await waitFor(() => expect(sessions()).toEqual(rows));
    expect(sessions()?.[0]).toMatchObject({ preferences: { pinned: true } });
    expect(sessions()?.[1]).toMatchObject({ preferences: { archived: true } });
  },
);

it("a stale full-list response cannot overwrite the newer one", async () => {
  const first = deferred<ReturnType<typeof row>[]>();
  const second = deferred<ReturnType<typeof row>[]>();
  mocks.listAllSessions
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);

  const { rerender } = render(<WorkspaceSidebar />);
  await waitFor(() => expect(mocks.listAllSessions).toHaveBeenCalledTimes(1));

  mocks.token.value = 1;
  rerender(<WorkspaceSidebar />);
  await waitFor(() => expect(mocks.listAllSessions).toHaveBeenCalledTimes(2));

  await act(async () => {
    second.resolve([row("newer list")]);
  });
  await waitFor(() =>
    expect(mocks.shellProps.at(-1)?.sessions?.[0]?.title).toBe("newer list"),
  );

  // The request that started before the refresh lands last with older data;
  // the sidebar must ignore it and keep the newer response.
  await act(async () => {
    first.resolve([row("stale list")]);
  });
  expect(mocks.shellProps.at(-1)?.sessions?.[0]?.title).toBe("newer list");
});
