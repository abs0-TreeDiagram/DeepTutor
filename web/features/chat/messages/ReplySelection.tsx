'use client'

import { useTranslation } from 'react-i18next'
import { CornerDownRight } from 'lucide-react'

// The selection menu is a portal. Bind the action to the actual source
// element so two open transcripts cannot receive the same quotation.
function selectedTree() {
  const sel = typeof window !== 'undefined' ? window.getSelection() : null
  if (!sel?.rangeCount || sel.isCollapsed) return null
  const range = sel.getRangeAt(0)
  const start = range.startContainer
  const el = start instanceof Element ? start : start.parentElement
  const inner = el?.closest('[data-followup-answer]')
  if (inner?.contains(range.endContainer)) return inner
  const source = el?.closest('[data-chat-message-role="assistant"]')
  if (!source?.contains(range.endContainer)) return null
  const target = source.querySelector('[data-followup-tree="enabled"]')
  return target && !range.intersectsNode(target) ? target : null
}

export function ReplySelection({ text, dismiss }: { text: string; dismiss: () => void }) {
  const { t } = useTranslation()
  const target = selectedTree()
  if (!target) return null
  return (
    <button
      type="button"
      title={t('replyTree.quote')}
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap px-2 text-[13px] hover:opacity-80"
      onClick={() => {
        if (!target.isConnected) return
        target.dispatchEvent(new CustomEvent('dt:followup', { detail: text }))
        dismiss()
      }}
    >
      <CornerDownRight size={14} aria-hidden />
      {t('replyTree.label')}
    </button>
  )
}
