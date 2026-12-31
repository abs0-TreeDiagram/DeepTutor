'use client'

import { useTranslation } from 'react-i18next'
import { useEffect, useRef, type RefObject } from 'react'
import { SelectionSpeechToolbar } from '@/components/voice/SelectionSpeechToolbar'
import { capture, paint } from '@/lib/study-marks'
import { buildVisiblePath, type BranchSelections, type MessageId } from '@/lib/message-branches'
import { newNote, nextFork, replyPoint, type StudyNote, type StudyStyle } from '@/lib/study-notes'
import { isPersistedMessageId } from '@/lib/optimistic-id'
import type { MessageItem } from '@/features/chat/ChatStateAdapter'
import type { useNotebook } from './StudyNotebook'

const selector = '[data-chat-message-role="assistant"][data-chat-message-id]'
type Book = ReturnType<typeof useNotebook>

export function StudyMarkLayer({
  rootRef,
  session,
  course,
  point,
  book,
  messages,
  busy,
  branches,
  switchBranch,
  jump,
  done,
  pointIds = [],
  onAskDito,
}: {
  onAskDito?: (quote: string, sourceMessageId: MessageId | null) => void
  pointIds?: string[]
  rootRef: RefObject<HTMLDivElement | null>
  session: string
  course: string
  point: string
  book: Book
  messages: MessageItem[]
  busy: boolean
  branches: BranchSelections
  switchBranch: (parent: MessageId | null, child: MessageId) => void
  jump: string
  done: () => void
}) {
  const { t } = useTranslation()
  const { entries, refresh, setError } = book
  const previous = useRef(0)
  // Live text deltas do not change which branch owns a saved note.
  const jumpMessages = jump && !busy ? messages : undefined
  useEffect(() => {
    if (previous.current > messages.length && !busy) void refresh()
    if (!busy) previous.current = messages.length
  }, [messages.length, busy, refresh])

  useEffect(() => {
    const root = rootRef.current
    if (!root || !session) return
    const marks = entries.filter(n => n.session === session && n.sourceCourse === course)
    if (!marks.length) return
    const byMessage = new Map<string, StudyNote[]>()
    for (const note of marks) {
      if (!note.message) continue
      const group = byMessage.get(note.message) ?? []
      group.push(note)
      byMessage.set(note.message, group)
    }
    const focus = marks.find(n => n.id === jump)
    if (focus && jumpMessages?.length) {
      const visible = buildVisiblePath(jumpMessages, branches).messages
      const fork = nextFork(jumpMessages, visible, focus.message)
      if (fork && branches[String(fork[0])] !== fork[1]) {
        switchBranch(...fork)
        return
      }
    }
    let scheduled = 0,
      settling = 0
    const timeout =
      focus && !busy
        ? window.setTimeout(() => {
            if (settling) return
            const el = Array.from(root.querySelectorAll<HTMLElement>(selector)).find(
              node => node.dataset.chatMessageId === focus.message
            )
            el?.scrollIntoView({ block: 'center' })
            setError(el ? t('studyNotes.partial') : t('studyNotes.missing'))
            done()
          }, 4000)
        : undefined
    const draw = () => {
      const groups: [Element, StudyNote[]][] = []
      root.querySelectorAll<HTMLElement>(selector).forEach(el => {
        const match = byMessage.get(el.dataset.chatMessageId ?? "")
        if (match?.length && el.querySelector('.dt-markable-reply')) groups.push([el, match])
      })
      const range = paint(groups, jump)
      if (range && !busy && !settling) {
        const bounds = range.getBoundingClientRect()
        root.scrollBy({
          top: bounds.top - root.getBoundingClientRect().top - root.clientHeight * 0.3,
        })
        settling = window.setTimeout(done, 1800)
      }
    }
    const queue = () => {
      cancelAnimationFrame(scheduled)
      scheduled = requestAnimationFrame(draw)
    }
    const observer = new MutationObserver(records => {
      for (const change of records) {
        const target = change.target
        const el = target instanceof Element ? target : target.parentElement
        const row = el?.closest<HTMLElement>(selector)
        // Outside a reply, only adding/replacing a message subtree can
        // move an anchor. Inside a reply ignore edits to unrelated turns.
        if (row ? byMessage.has(row.dataset.chatMessageId ?? "") :
          [...change.addedNodes, ...change.removedNodes].some(
            node => node instanceof Element && (node.matches(selector) || node.querySelector(selector))
          )) {
          queue()
          return
        }
      }
    })
    observer.observe(root, { childList: true, characterData: true, subtree: true })
    queue()
    return () => {
      observer.disconnect()
      clearTimeout(settling)
      clearTimeout(timeout)
      cancelAnimationFrame(scheduled)
      paint([])
    }
  }, [
    entries,
    rootRef,
    course,
    session,
    branches,
    jumpMessages,
    busy,
    switchBranch,
    jump,
    done,
    setError,
    t,
  ])

  async function mark(style: StudyStyle, edit = false) {
    const selection = document.getSelection()
    const container = selection?.anchorNode
    const el = (
      container instanceof Element ? container : container?.parentElement
    )?.closest<HTMLElement>(selector)
    if (!el || !selection || !rootRef.current?.contains(el)) return
    const message = messages.find(m => String(m.id) === el.dataset.chatMessageId)
    if (!session || !message || !isPersistedMessageId(message.id)) {
      book.setError(t('studyNotes.pending'))
      return
    }
    const excerpt = capture(el, selection)
    if (!excerpt) return
    if (excerpt.quote.length > 40000) {
      book.setError(t('studyNotes.shorter'))
      return
    }
    selection.removeAllRanges()
    const existing = entries.find(
      n =>
        n.session === session &&
        n.message === String(message.id) &&
        n.quote === excerpt.quote &&
        n.start === excerpt.start
    )
    const note: StudyNote = existing
      ? { ...existing, style: edit ? existing.style : style }
      : {
          ...newNote(course, replyPoint(message.events, pointIds, point)),
          ...excerpt,
          session,
          message: String(message.id),
          sourceCourse: course,
          style,
        }
    if (edit || book.draft || !globalThis.CSS?.highlights) {
      book.show(note.course, note.point, note)
      return
    }
    await book.commit(note)
  }

  return (
    <>
      <SelectionSpeechToolbar
        feedbackSessionId={session}
        rootRef={rootRef}
        markReply={busy ? undefined : mark}
        onAskDito={onAskDito && ((text, rawId) => {
          const id = rawId ? messages.find(m => String(m.id) === rawId)?.id : undefined
          onAskDito(text, isPersistedMessageId(id) ? id : null)
        })}
      />
      {!book.open && book.error && (
        <button
          type="button"
          role="alert"
          className="absolute bottom-3 left-3 rounded-lg bg-[var(--card)] p-3 text-sm shadow"
          onClick={() => book.setError('')}
        >
          {book.error}　{t('Close')}
        </button>
      )}
    </>
  )
}
