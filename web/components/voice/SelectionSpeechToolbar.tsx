'use client'

import { useEffect, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { MessagesSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useSideCompanion } from '@/hooks/useCompanion'
import { textFromDomSelection } from '@/lib/selection-text'
import Tooltip from '@/shared/ui/Tooltip'
import { ReplySelection } from '@/features/chat/messages/ReplySelection'
import { TeachingFeedback } from '@/features/chat/messages/TeachingFeedback'
import { PlayAudioButton } from './SpeechButton'

type Passage = {
  text: string
  left: number
  top: number
  markable: boolean
  source?: HTMLElement
}

/** Learning transcripts can opt into persistent annotations alongside speech. */
export function SelectionSpeechToolbar({ rootRef, markReply, onAskDito, feedbackSessionId }: {
  feedbackSessionId?: string
  rootRef: RefObject<HTMLDivElement | null>
  markReply?: (style: "yellow" | "green" | "blue" | "underline" | "plain", edit?: boolean) => void
  onAskDito?: (text: string, messageId: string | undefined) => void
}) {
  const { t } = useTranslation()
  const canMark = Boolean(markReply)
  const canAsk = Boolean(onAskDito)
  const { ask } = useSideCompanion('', canAsk)
  const [passage, setPassage] = useState<Passage | null>(null)

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const update = () => {
      const selection = window.getSelection()
      const focused = document.activeElement
      if (
        !selection ||
        selection.isCollapsed ||
        !selection.rangeCount ||
        focused?.matches('input,textarea,[contenteditable="true"]')
      ) {
        setPassage(null)
        return
      }
      const range = selection.getRangeAt(0)
      if (!root.contains(range.commonAncestorContainer)) {
        setPassage(null)
        return
      }
      const text = textFromDomSelection(selection).trim()
      const rects = range.getClientRects()
      const rect = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect()
      if (
        !text ||
        !rect.width ||
        !rect.height ||
        rect.bottom < 0 ||
        rect.top > window.innerHeight
      ) {
        setPassage(null)
        return
      }
      const top = rect.top >= 60 ? rect.top - 48 : rect.bottom + 8
      const anchor = range.startContainer.parentElement?.closest('[data-chat-message-role="assistant"]')
      const markable = !!anchor?.contains(range.endContainer) &&
        !!range.startContainer.parentElement?.closest('.dt-markable-reply') &&
        !!range.endContainer.parentElement?.closest('.dt-markable-reply')
      // Anchor a cross-message quote where the drag began, including backwards selections.
      const message = (node: Node | null) =>
        (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>(
          '[data-chat-message-role]'
        )
      const source = canAsk && message(selection.focusNode)
        ? message(selection.anchorNode) ?? undefined
        : undefined
      const width = (markable && canMark ? 286 : 40) + (source ? 98 : 0)
        + (anchor ? 64 : 0) + (anchor && feedbackSessionId ? 192 : 0)
      setPassage({
        text,
        markable,
        source,
        left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
        top: Math.max(12, Math.min(top, window.innerHeight - 52)),
      })
    }
    const clear = () => {
      const selection = window.getSelection()
      if (
        !selection ||
        selection.isCollapsed ||
        !selection.rangeCount ||
        !root.contains(selection.getRangeAt(0).commonAncestorContainer)
      )
        setPassage(null)
    }
    root.addEventListener('mouseup', update)
    root.addEventListener('keyup', update)
    root.addEventListener('pointerup', update)
    root.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    document.addEventListener('selectionchange', clear)
    return () => {
      root.removeEventListener('mouseup', update)
      root.removeEventListener('keyup', update)
      root.removeEventListener('pointerup', update)
      root.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      document.removeEventListener('selectionchange', clear)
    }
  }, [rootRef, canMark, canAsk, feedbackSessionId])

  useEffect(() => {
    if (!passage) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setPassage(null)
      window.getSelection()?.removeAllRanges()
    }
    document.addEventListener('keydown', escape, true)
    return () => document.removeEventListener('keydown', escape, true)
  }, [passage])

  if (!passage) return null
  return createPortal(
    <div
      role="toolbar"
      aria-label={t('Selected text')}
      onPointerDown={event => event.preventDefault()}
      className="fixed z-[70] flex h-10 max-w-[calc(100vw-16px)] items-center overflow-x-auto whitespace-nowrap rounded-xl bg-[var(--foreground)] text-[var(--background)] shadow-lg [&>button]:shrink-0"
      style={{ left: passage.left, top: passage.top }}
    >
      <ReplySelection text={passage.text} dismiss={() => {
        window.getSelection()?.removeAllRanges()
        setPassage(null)
      }}/>
      <TeachingFeedback session={feedbackSessionId} text={passage.text} dismiss={() => {
        window.getSelection()?.removeAllRanges()
        setPassage(null)
      }}/>
      {passage.source && onAskDito && (
        <button
          type="button"
          aria-label={ask}
          className="inline-flex h-full items-center gap-1.5 px-2.5 text-[13px] font-medium hover:opacity-80"
          onClick={() => {
            if (passage.source && rootRef.current?.contains(passage.source)) {
              onAskDito(passage.text, passage.source.dataset.chatMessageId)
            }
            window.getSelection()?.removeAllRanges()
            setPassage(null)
          }}
        >
          <MessagesSquare size={15} aria-hidden />
          <span className="max-[380px]:hidden">{ask}</span>
        </button>
      )}
      {passage.markable && markReply && <>
        {([["yellow",t("studyNotes.highlightYellow"),"#f6ca53"],["green",t("studyNotes.highlightGreen"),"#64d4a3"],["blue",t("studyNotes.highlightBlue"),"#86bfff"]] as const).map(([style,label,color]) =>
          <Tooltip key={style} label={label} side="top">
            <button aria-label={label} className="grid size-8 place-items-center"
              onClick={() => markReply(style)}><span className="size-4 rounded-full" style={{background:color}}/></button>
          </Tooltip>)}
        <Tooltip label={t("Underline")} side="top">
          <button aria-label={t("Underline")} className="size-8 underline underline-offset-4" onClick={() => markReply("underline")}>U</button>
        </Tooltip>
        <button className="px-2 text-sm" onClick={() => markReply("plain",true)}>{t("studyNotes.comment")}</button>
        <button className="px-2 text-sm" onClick={() => markReply("plain")}>{t("studyNotes.excerpt")}</button>
      </>}
      <PlayAudioButton
        key={passage.text}
        content={passage.text}
        autoPlayFresh={false}
        selection
        className="inline-flex size-10 items-center justify-center rounded-xl transition hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
      />
    </div>,
    document.body
  )
}
