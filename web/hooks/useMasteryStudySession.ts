"use client";

import { masterySessionRoute as existingMasterySessionRoute } from "@/lib/learning-routes";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  useChatStateAdapter,
  type SessionConfiguration,
} from "@/features/chat/ChatStateAdapter";
import { MASTERY_CAPABILITY_VALUE } from "@/features/capabilities/presentation";
import { useMasteryPathActivity } from "@/hooks/useMasteryPathActivity";
import {
  fetchMasteryTopic,
  fetchMasteryTopicSessions,
  type MasteryTopic,
} from "@/lib/learning-api";
import {
  isMasteryDraftSessionReady,
  isMasteryDraftSendReady,
} from "@/lib/mastery-study-route";
import { normalizeMasteryMode, type MasteryMode } from "@/lib/mastery-mode";
import { consumePendingLLMSelection } from "@/lib/pending-llm-selection";
import { MASTERY_WORKSPACE_MODE } from "@/lib/workspace-mode";

/**
 * Resolves which topic and which chat session a study route is showing.
 *
 * Route → session is a small state machine: a bare `/sessions` route opens a
 * draft and rewrites the URL once the session exists, while a route that
 * names a session must first prove that session belongs to this topic. Both
 * paths key their bookkeeping on the route so a fast topic switch can never
 * apply a stale answer to the wrong screen.
 */
export function useMasteryStudySession(
  pathId: string,
  routeSessionId?: string,
  /**
   * What a conversation opened on this route is for. Only meaningful for a
   * new one: an existing conversation's kind was decided when it was opened
   * and is read back from the server, because letting a URL restate it would
   * let a link hand a session tools its kind withholds.
   */
  requestedMode: MasteryMode = "study",
) {
  const router = useRouter();
  const { t } = useTranslation();
  const {
    state,
    newSession,
    configureSession,
    loadSession,
    showCachedSession,
  } = useChatStateAdapter();

  const currentRouteKey = `${pathId}:${routeSessionId || `new:${requestedMode}`}`;
  const [loadedTopic, setTopic] = useState<{
    routeKey: string;
    sessionId?: string;
    mode?: MasteryMode;
    topic: MasteryTopic;
  } | null>(null);
  const topic = loadedTopic?.routeKey === currentRouteKey ? loadedTopic.topic : null;
  const archived = topic?.metadata?.status === "archived";
  const [topicError, setTopicError] = useState<string | null>(null);
  const [sessionResolution, setSessionResolution] = useState<{
    routeKey: string;
    error: string | null;
  } | null>(null);
  const [draftBinding, setDraftBinding] = useState<{
    routeKey: string;
    draftKey: string;
    previousSessionId: string | null;
  } | null>(null);
  const initializedRouteRef = useRef("");
  // Retain the one-time handoff across StrictMode setup replay, but not route changes.
  const openingSelectionRef = useRef<{
    routeKey: string;
    selection: ReturnType<typeof consumePendingLLMSelection>;
  } | null>(null);
  useEffect(() => {
    if (
      openingSelectionRef.current !== null &&
      openingSelectionRef.current.routeKey !== currentRouteKey
    ) {
      openingSelectionRef.current = null;
    }
  }, [currentRouteKey]);
  const sessionLoadRef = useRef<AbortController | null>(null);
  const activity = useMasteryPathActivity(pathId || null);
  const [settledTurns, refreshStep] = useReducer((count: number) => count + 1, 0);

  // A draft can change mode before its first message. Never borrow the chat
  // adapter's previous selection while opening a draft or another session.
  const draftBound = isMasteryDraftSessionReady({
    guard: draftBinding,
    routeKey: currentRouteKey,
    sessionId: state.sessionId,
    masteryPathId: state.masteryPathId,
    pathId,
  });
  const sessionId = routeSessionId || (draftBound ? state.sessionId ?? undefined : undefined);
  const selected = sessionId
    ? state.sessionId === sessionId && state.masteryPathId === pathId
    : draftBinding?.routeKey === currentRouteKey && draftBinding.draftKey === state.sessionKey;
  const mode = selected
    ? normalizeMasteryMode(state.masterySessionMode)
    : routeSessionId ? undefined : requestedMode;
  const sessionMode = mode ?? "study";
  // Keep the transcript mounted while refetching, without attributing notes
  // or highlights to the previous mode's objective.
  const currentStep = loadedTopic?.mode === mode && loadedTopic?.sessionId === sessionId
    ? topic?.next
    : undefined;

  useEffect(() => {
    window.addEventListener("mastery-topics-changed", activity.refresh);
    return () => window.removeEventListener("mastery-topics-changed", activity.refresh);
  }, [activity.refresh]);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the route-owned request state before fetching.
    setTopicError(null);
    void fetchMasteryTopic(pathId, {
      cache: "no-store", signal: controller.signal, sessionId, masteryMode: mode,
    })
      .then((result) => {
        if (!controller.signal.aborted && result.path_id === pathId)
          setTopic({ routeKey: currentRouteKey, sessionId, mode, topic: result });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setTopicError(
          reason instanceof Error
            ? reason.message
            : t("The learning map could not be loaded"),
        );
      });
    return () => controller.abort();
  }, [activity.revision, currentRouteKey, mode, pathId, sessionId, settledTurns, t]);

  // A turn that just ended is the moment the map is most likely to have moved:
  // grading an answer and recording an assessment both happen inside one. The
  // socket normally says so first — but it is the only thing that does, and it
  // is the part most likely to be missing, since a reverse proxy that will not
  // upgrade WebSockets fails silently. Without this the rail then sits frozen
  // until the learner happens to switch windows and come back, which is the
  // one thing someone working through a question never does.
  const wasStreamingRef = useRef(false);
  const refreshActivity = activity.refresh;
  useEffect(() => {
    const streaming = state.isStreaming;
    if (wasStreamingRef.current && !streaming) {
      refreshActivity();
      // The conversation's target can move without a course revision.
      refreshStep();
    }
    wasStreamingRef.current = streaming;
  }, [refreshActivity, state.isStreaming]);

  const knowledgeBases = useMemo(
    () =>
      topic?.sources
        .filter(
          (source) =>
            source.kind === "knowledge_base" &&
            source.available &&
            source.source_id,
        )
        .map((source) => source.source_id) ?? [],
    [topic],
  );
  const sessionConfiguration = useMemo<SessionConfiguration>(
    () => ({
      workspaceMode: MASTERY_WORKSPACE_MODE,
      // Sent only when opening a new conversation; a route that names an
      // existing one leaves the stored kind alone (see the parameter's note).
      ...(routeSessionId ? {} : { masterySessionMode: requestedMode }),
      // The study screen runs one action: the tutor loop. Stated here, at the
      // session's source of truth, rather than only asserted by the composer —
      // otherwise every configuration pass would reset it to chat and the
      // composer would set it back, once per render.
      capability: MASTERY_CAPABILITY_VALUE,
      masteryPathId: pathId,
      knowledgeBases,
    }),
    [knowledgeBases, pathId, requestedMode, routeSessionId],
  );

  // Only leaving the route cancels its load. A refreshed learning map must
  // not reload the conversation while a turn is streaming (#1392).
  useEffect(
    () => () => {
      sessionLoadRef.current?.abort();
      initializedRouteRef.current = "";
    },
    [currentRouteKey],
  );

  useEffect(() => {
    if (!topic || (archived && !routeSessionId)) return;
    const routeKey = currentRouteKey;
    if (initializedRouteRef.current === routeKey) return;
    initializedRouteRef.current = routeKey;

    if (!routeSessionId) {
      let configuration = sessionConfiguration;
      if (topic.classroom) {
        configuration = {
          ...sessionConfiguration,
          llmSelection: topic.classroom.llm_selection,
          masterySessionMode: requestedMode === "outline" ? "study" : requestedMode,
        };
      } else if (requestedMode === "outline") {
        if (
          openingSelectionRef.current === null ||
          openingSelectionRef.current.routeKey !== routeKey
        ) {
          openingSelectionRef.current = {
            routeKey,
            selection: consumePendingLLMSelection(`mastery.outline.${pathId}`),
          };
        }
        configuration = {
          ...sessionConfiguration,
          llmSelection: openingSelectionRef.current.selection,
        };
      }
      const draftKey = newSession(configuration);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- record the draft created for this route.
      setDraftBinding({
        routeKey,
        draftKey,
        previousSessionId: state.sessionId,
      });
      return;
    }

    const controller = new AbortController();
    sessionLoadRef.current = controller;

    void fetchMasteryTopicSessions(pathId, { cache: "no-store" })
      .then((topicSessions) => {
        if (controller.signal.aborted) return;
        if (
          !topicSessions.some(
            (candidate) => candidate.session_id === routeSessionId,
          )
        ) {
          throw new Error(
            t(
              "This session belongs to a different topic. Open a session from this topic instead.",
            ),
          );
        }
        const cached = showCachedSession(routeSessionId);
        if (cached) {
          configureSession(
            sessionConfiguration,
            routeSessionId,
          );
        }
        return loadSession(routeSessionId, {
          signal: controller.signal,
          revalidate: Boolean(cached),
        });
      })
      .then(() => {
        if (controller.signal.aborted) return;
        configureSession(
          sessionConfiguration,
          routeSessionId,
        );
        setSessionResolution({ routeKey, error: null });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setSessionResolution({
          routeKey,
          error:
            reason instanceof Error
              ? reason.message
              : t("This learning session could not be opened"),
        });
      });
  }, [
    archived,
    configureSession,
    currentRouteKey,
    loadSession,
    newSession,
    pathId,
    requestedMode,
    routeSessionId,
    sessionConfiguration,
    showCachedSession,
    state.sessionId,
    t,
    topic,
  ]);

  useEffect(() => {
    const newSessionId = state.sessionId;
    if (archived || routeSessionId || !newSessionId || !draftBound) return;
    const destination = new URL(existingMasterySessionRoute(pathId, newSessionId), window.location.origin);
    router.replace(
      `${destination.pathname}${destination.search}`,
      { scroll: false },
    );
  }, [
    archived,
    draftBound,
    pathId,
    routeSessionId,
    router,
    state.sessionId,
  ]);

  const sessionError =
    sessionResolution?.routeKey === currentRouteKey
      ? sessionResolution.error
      : null;
  const bindingMatches =
    topic?.path_id === pathId &&
    state.workspaceMode === MASTERY_WORKSPACE_MODE &&
    state.masteryPathId === pathId;
  const sessionLoading = routeSessionId
    ? sessionResolution?.routeKey !== currentRouteKey ||
      (!sessionError && (!bindingMatches || state.sessionId !== routeSessionId))
    : !bindingMatches ||
      !(
        isMasteryDraftSendReady({
          binding: draftBinding,
          routeKey: currentRouteKey,
          sessionKey: state.sessionKey,
          workspaceMode: state.workspaceMode,
          masteryPathId: state.masteryPathId,
          pathId,
          masterySessionMode: state.masterySessionMode,
          requestedMode: sessionMode,
        }) ||
        draftBound
      );

  return {
    topic,
    currentStep,
    archived,
    topicError,
    knowledgeBases,
    sessionError,
    sessionLoading,
    sessionMode,
  };
}
