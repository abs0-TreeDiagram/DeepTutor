'use client'

import { useState } from 'react'
import { ThumbsDown, ThumbsUp } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { feedbackRequest, type Rating, type SavedFeedback } from '@/lib/teaching-feedback'
import { notify } from '@/lib/notifications'

/** Only one persisted tutor response may own a selection. */
export function feedbackTarget() {
  const selection = typeof window === 'undefined' ? null : window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  const start = range.startContainer
  const el = start instanceof Element ? start : start.parentElement
  const source = el?.closest<HTMLElement>(
    '[data-chat-message-role="assistant"][data-chat-message-id]'
  )
  if (!source?.contains(range.endContainer)) return null
  for (const tree of source.querySelectorAll('[data-followup-tree]')) {
    if (range.intersectsNode(tree)) return null
  }
  const id = source.dataset.chatMessageId
  return id && !/^(?:0|-[0-9]+)$/.test(id) ? id : null
}

function Reason({ saved, dismiss }: { saved: SavedFeedback; dismiss: () => void }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="mt-2 grid w-[min(270px,65vw)] gap-2"
      onSubmit={async event => {
        event.preventDefault()
        const reason = new FormData(event.currentTarget).get('reason')
        setBusy(true)
        try {
          await feedbackRequest('/' + saved.id, 'PATCH', { reason })
          dismiss()
        } catch {
          setBusy(false)
          notify(t('feedback.error'), { tone: 'error' })
        }
      }}
    >
      <textarea
        name="reason"
        rows={3}
        aria-label={t('feedback.reason')}
        maxLength={2000}
        defaultValue={saved.reason}
        autoFocus
        className="rounded-lg border bg-[var(--background)] p-2"
      />
      <button type="submit" disabled={busy} className="justify-self-end text-[var(--primary)]">
        {t('Save')}
      </button>
    </form>
  )
}

export function TeachingFeedback({
  session,
  text,
  dismiss,
}: {
  session?: string | null
  text: string
  dismiss: () => void
}) {
  const { t } = useTranslation()
  const message = session && feedbackTarget()
  if (!session || !message) return null
  const choose = async (rating: Rating) => {
    dismiss()
    try {
      const saved = await feedbackRequest<SavedFeedback>('', 'POST', {
        session,
        message,
        quote: text,
        rating,
      })
      notify(t('feedback.saved', { id: saved.id }), {
        durationMs: 8500,
        actions: close => (
          <div className="mt-1 flex gap-3 text-[var(--primary)]">
            <button
              type="button"
              onClick={() => {
                close()
                notify(t('feedback.reason') + ' #' + saved.id, {
                  durationMs: 0,
                  actions: done => <Reason saved={saved} dismiss={done} />,
                })
              }}
            >
              {t('feedback.reason')}
            </button>
            {saved.previous !== rating && (
              <button
                type="button"
                onClick={async () => {
                  close()
                  try {
                    if (saved.previous)
                      await feedbackRequest('/' + saved.id, 'PATCH', { rating: saved.previous })
                    else await feedbackRequest('/' + saved.id, 'DELETE')
                  } catch {
                    notify(t('feedback.error'), { tone: 'error' })
                  }
                }}
              >
                {t('Undo')}
              </button>
            )}
          </div>
        ),
      })
    } catch {
      notify(t('feedback.error'), { tone: 'error' })
    }
  }
  return (
    <>
      {(['good', 'bad'] as const).map(rating => {
        const Icon = rating === 'good' ? ThumbsUp : ThumbsDown
        const label = rating === 'good' ? t('feedback.good') : t('feedback.bad')
        return (
          <button
            key={rating}
            type="button"
            title={label}
            aria-label={label}
            className="inline-flex h-full shrink-0 items-center gap-1 px-2 text-[12.5px] hover:opacity-80"
            onClick={() => void choose(rating)}
          >
            <Icon size={14} aria-hidden />
            <span className="max-[640px]:hidden">{label}</span>
          </button>
        )
      })}
    </>
  )
}
