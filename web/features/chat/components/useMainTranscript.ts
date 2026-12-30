import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChatState, MessageItem } from '@/features/chat/ChatStateAdapter'
import { hasPendingUserCard } from '@/lib/ask-user-state'
import { browserStorage } from '@/shared/storage'

type Input = Pick<
  ChatState,
  | 'sessionId'
  | 'isLearningMain'
  | 'messages'
  | 'isStreaming'
  | 'waitingForInput'
  | 'lastTurnFailed'
  | 'submissionFailed'
>

type Visit = {
  sid: string
  since: number
  hidden: Set<MessageItem['id']>
  protectedIds: Set<MessageItem['id']>
  expanded?: boolean
}

const fallback = new Map<string, string>()

function beginVisit(sid: string, messages: MessageItem[], pending: boolean): Visit {
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  // Each account has its own unique main session. Store only the local calendar date.
  const key = 'deeptutor:main-visit:' + sid
  const day = midnight.toDateString()
  const first = (browserStorage.readRaw('local', key) ?? fallback.get(key)) !== day
  if (first && !browserStorage.writeRaw('local', key, day)) fallback.set(key, day)
  const since = (first ? now : midnight).getTime() / 1000

  // A pending answer or an unsent question needs its controls even across midnight.
  let start = messages.length
  if (pending && start) {
    start--
    while (start && messages[start].role !== 'user') start--
  }
  return {
    sid,
    since,
    hidden: new Set(first ? messages.slice(0, start).map(m => m.id) : []),
    protectedIds: new Set(messages.slice(start).map(m => m.id)),
  }
}

/** A display window only. The adapter retains the full live path and its original head. */
export function useMainTranscript(state: Input, routeId?: string | null, targeted = false) {
  const { messages, sessionId, isLearningMain } = state
  const sid = isLearningMain && sessionId === routeId ? sessionId : null
  const pending =
    state.isStreaming ||
    state.waitingForInput ||
    state.lastTurnFailed ||
    state.submissionFailed ||
    (!!sid && hasPendingUserCard(messages.at(-1)?.events))
  const opened = useRef<string | null>(null)
  const [visit, setVisit] = useState<Visit>()

  useLayoutEffect(() => {
    if (opened.current === sid) return
    opened.current = sid
    setVisit(sid ? beginVisit(sid, messages, pending) : undefined)
  }, [sid, messages, pending])

  return useMemo(() => {
    if (!sid || targeted || visit?.expanded) return { messages }
    if (visit?.sid !== sid) return { messages: [] }
    const visible = messages.filter(
      m =>
        m.failedSubmission ||
        visit.protectedIds.has(m.id) ||
        (!visit.hidden.has(m.id) && (m.createdAt == null || m.createdAt >= visit.since))
    )
    const parent = Number(messages[0]?.parentMessageId)
    if (visible.length === messages.length) {
      // The live slice is bounded. Let the existing paged reader handle older records.
      return { messages, earlierId: parent > 0 ? parent : undefined }
    }
    return { messages: visible, revealHistory: () => setVisit({ ...visit, expanded: true }) }
  }, [sid, messages, targeted, visit])
}
