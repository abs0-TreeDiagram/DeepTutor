"use client";

import { activeWorkspaceId, navigateTask } from "@/lib/workspace-scope";
import { sessionWorkspaceId } from "@/lib/session-api";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { LayoutSidebarShell } from "@/features/ui-layout/slots";
import { LogoutButton } from "@/components/auth/LogoutButton";
import { AdminLink } from "@/components/auth/AdminLink";
import { ProfileLink } from "@/components/auth/ProfileLink";
import { useAppShell } from "@/context/AppShellContext";
import {
  deleteSession,
  listAllSessions,
  updateSessionOrganization,
  updateSessionTitle,
  type SessionOrganizationPatch,
  type SessionSummary,
} from "@/lib/session-api";
import {
  fetchReadingCollectionIndex,
  type ReadingCollectionLabel,
} from "@/lib/reading-workspace-api";
import {
  fetchMasteryTopicIndex,
  type MasteryTopicLabel,
} from "@/lib/learning-api";
import { sessionRoute } from "@/lib/mastery-session";
import { subscribeSessionChanges } from "@/lib/session-events";
import { sessionsOutsideArchivedTopics } from "@/lib/sidebar-entries";

export default function UtilitySidebar() {
  const { t } = useTranslation();
  const router = useRouter();
  const { activeSessionId, setActiveSessionId } = useAppShell();
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [masteryTopics, setMasteryTopics] = useState<MasteryTopicLabel[]>([]);
  const [readingCollections, setReadingCollections] = useState<
    ReadingCollectionLabel[]
  >([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const hasLoadedSessionsRef = useRef(false);
  const refreshRequestRef = useRef(0);

  const refreshSessions = useCallback(async () => {
    const request = ++refreshRequestRef.current;
    if (!hasLoadedSessionsRef.current) {
      setLoadingSessions(true);
    }
    try {
      // Retain previously known archive flags when the topic index is unavailable.
      const [nextSessions, nextTopics, nextCollections] =
        await Promise.all([
          listAllSessions({ force: true }),
          fetchMasteryTopicIndex({ status: "all" }).catch(() => null),
          fetchReadingCollectionIndex().catch(() => [] as ReadingCollectionLabel[]),
        ]);
      if (request !== refreshRequestRef.current) return;
      setSessions(nextSessions);
      if (nextTopics) setMasteryTopics(nextTopics);
      setReadingCollections(nextCollections);
      hasLoadedSessionsRef.current = true;
    } catch (error) {
      console.error("Failed to load sessions", error);
    } finally {
      if (request === refreshRequestRef.current) setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  // A conversation can be archived, restored or deleted from a route the
  // sidebar knows nothing about — Settings › Archive being the reason this
  // exists. Without it the list keeps hiding a conversation that was just
  // restored two panes away.
  useEffect(() => {
    const unsubscribe = subscribeSessionChanges(refreshSessions);
    window.addEventListener("mastery-topics-changed", refreshSessions);
    return () => {
      unsubscribe();
      window.removeEventListener("mastery-topics-changed", refreshSessions);
    };
  }, [refreshSessions]);

  // A study conversation opens on its own path — see ``sessionRoute``.
  const handleSelectSession = useCallback(
    async (sessionId: string) => {
      setActiveSessionId(sessionId);
      const session = sessions.find((item) => item.session_id === sessionId);
      navigateTask(session ? sessionRoute(session) : `/chat/${sessionId}`, router.push);
    },
    [router, sessions, setActiveSessionId],
  );

  const handleRenameSession = useCallback(
    async (sessionId: string, title: string) => {
      const updated = await updateSessionTitle(sessionId, title, sessionWorkspaceId(sessions.find(item => item.session_id === sessionId)));
      setSessions((prev) =>
        prev.map((session) =>
          session.session_id === sessionId
            ? {
                ...session,
                title: updated.title,
                updated_at: updated.updated_at,
              }
            : session,
        ),
      );
    },
    [sessions],
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      if (!window.confirm(t("Permanently delete this chat and its tutor threads? This cannot be undone."))) return;
      await deleteSession(sessionId, sessionWorkspaceId(sessions.find(item => item.session_id === sessionId)));
      setSessions((prev) =>
        prev.filter((session) => session.session_id !== sessionId),
      );
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
      }
    },
    [activeSessionId, setActiveSessionId, t, sessions],
  );

  const handleOrganizeSession = useCallback(
    async (sessionId: string, patch: SessionOrganizationPatch) => {
      const updated = await updateSessionOrganization(sessionId, patch, sessionWorkspaceId(sessions.find(item => item.session_id === sessionId)));
      // A conversation moved to another workspace has left this list.
      const movedAway = "workspace_id" in patch &&
        (updated.preferences?.workspace_id || "") !== activeWorkspaceId();
      setSessions((previous) =>
        movedAway
          ? previous.filter((session) => session.session_id !== sessionId)
          : previous.map((session) =>
              session.session_id === sessionId
                ? { ...session, updated_at: updated.updated_at, preferences: updated.preferences }
                : session,
            ),
      );
    },
    [sessions],
  );

  return (
    <LayoutSidebarShell
      showSessions
      sessions={sessionsOutsideArchivedTopics(sessions, masteryTopics)}
      masteryTopics={masteryTopics}
      readingCollections={readingCollections}
      activeSessionId={activeSessionId}
      loadingSessions={loadingSessions}
      onNewChat={() => setActiveSessionId(null)}
      onSelectSession={handleSelectSession}
      onRenameSession={handleRenameSession}
      onDeleteSession={handleDeleteSession}
      onOrganizeSession={handleOrganizeSession}
      footerSlot={(collapsed) => (
        <>
          <ProfileLink collapsed={collapsed} />
          <AdminLink collapsed={collapsed} />
          <LogoutButton collapsed={collapsed} />
        </>
      )}
    />
  );
}
