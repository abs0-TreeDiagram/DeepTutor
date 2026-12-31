'use client'

import { ArrowLeft, ArrowUp, ChevronRight, Loader2, Square, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import AssistantResponse from '@/components/common/AssistantResponse'
import { useSubmitDraft } from '@/components/common/DraftTextarea'
import { getSession } from '@/lib/session-api'
import { isQuoteAttachment, quoteText } from '@/lib/quote-attachments'
import { pendingReadSave } from '@/lib/read-range-api'
import { shouldAppendEventContent } from '@/lib/stream'
import { UnifiedTurnClient } from '../transport/UnifiedTurnClient'
import type { ReplyIndex } from './ReplyTree'
import {
  followupCommand,
  indexNodes,
  subtree,
  treeRequest,
  type TreeNode,
  type TreeConfig,
  type Draft,
} from './reply-tree'

const link =
  'inline-flex min-h-8 items-center gap-1 rounded-lg px-2 py-1 text-[13px] text-[var(--primary)] hover:bg-[var(--muted)] disabled:opacity-50'
const blank = { body: '', quote: '' }
const active = (status: string) => ['queued', 'running', 'pending', 'starting'].includes(status)

function Composer({
  draft,
  save,
  send,
  focus,
  model,
}: {
  draft: Draft
  save: (draft: Draft) => void
  send: (draft: Draft) => void
  focus: number
  model: string
}) {
  const { t } = useTranslation()
  const {
    field: { ref, onChange },
    getValue,
    hasText,
    focus: focusInput,
  } = useSubmitDraft(draft.body)
  useEffect(() => {
    if (focus) focusInput()
  }, [focus, focusInput])
  return (
    <form
      className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 focus-within:border-[var(--primary)]"
      onSubmit={e => {
        e.preventDefault()
        if (hasText) send({ quote: draft.quote, body: getValue() })
      }}
    >
      {draft.quote && (
        <div className="mb-2 flex items-start gap-2 border-l-2 border-[var(--primary)] pl-2 text-sm">
          <span className="line-clamp-3 min-w-0 flex-1 whitespace-pre-wrap break-words">
            {draft.quote}
          </span>
          <button
            type="button"
            aria-label={t('replyTree.unquote')}
            onClick={() => save({ body: getValue(), quote: '' })}
          >
            <X size={15} />
          </button>
        </div>
      )}
      <textarea
        ref={ref}
        rows={1}
        className="block field-sizing-content max-h-48 min-h-9 w-full resize-y bg-transparent px-1 text-[15px] leading-6 outline-none"
        aria-label={t('replyTree.input')}
        placeholder={t('replyTree.input')}
        onChange={e => {
          onChange(e)
          save({ quote: draft.quote, body: e.currentTarget.value })
        }}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault()
            e.stopPropagation()
            e.currentTarget.form?.requestSubmit()
          }
        }}
      />
      <div className="flex items-center justify-between gap-2">
        <span className="px-1 text-xs text-[var(--muted-foreground)]" title={model}>
          {t('replyTree.sync')}
        </span>
        <button
          type="submit"
          disabled={!hasText}
          aria-label={t('replyTree.send')}
          className="inline-flex size-8 items-center justify-center rounded-full bg-[var(--primary)] text-[var(--primary-foreground)] disabled:opacity-40"
        >
          <ArrowUp size={17} />
        </button>
      </div>
    </form>
  )
}

type Answer = { question: string; quote: string; content: string; busy: boolean; loading?: boolean }

export default function ReplyPane({
  index,
  message,
  rows,
  config,
  readOnly,
  open,
  seed,
}: {
  index: ReplyIndex
  message: string
  rows: TreeNode[]
  config: TreeConfig
  readOnly: boolean
  open: boolean
  seed: { text: string } | null
}) {
  const { t } = useTranslation()
  const { byId, children } = useMemo(() => indexNodes(rows), [rows])
  const [cursor, setCursor] = useState<string | null>(null)
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [error, setError] = useState('')
  const [removal, setRemoval] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [focus, setFocus] = useState(0)
  const [drafts] = useState(() => new Map<string | null, Draft>())
  const bindQuote = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || !cursor) return
      const quote = (event: Event) => {
        drafts.set(cursor, {
          body: drafts.get(cursor)?.body ?? '',
          quote: (event as CustomEvent<string>).detail,
        })
        setFocus(n => n + 1)
      }
      element.addEventListener('dt:followup', quote)
      return () => element.removeEventListener('dt:followup', quote)
    },
    [cursor, drafts]
  )
  const [sending, setSending] = useState(false)
  const live = useRef<UnifiedTurnClient | null>(null)
  const loading = useRef<AbortController | null>(null)
  const seen = useRef<typeof seed>(null)
  const box = useRef<HTMLDivElement>(null)
  const current = cursor ? byId.get(cursor) : undefined
  const direct = children.get(cursor) ?? []
  const stopWatching = useCallback(() => {
    loading.current?.abort()
    loading.current = null
    live.current?.disconnect()
    live.current = null
  }, [])
  useEffect(() => stopWatching, [stopWatching])

  const update = (node: TreeNode) => {
    const list = index.nodes(message)
    index.update(
      message,
      list.some(row => row.id === node.id)
        ? list.map(row => (row.id === node.id ? node : row))
        : [...list, node]
    )
  }

  // Keep one live subscription for the visible path. Returning to the parent
  // only releases the viewer. The durable turn keeps running on the server.
  function watch(parent: string | null, draft: Draft, resume?: TreeNode) {
    if (live.current) return
    let node = resume
    let failure = ''
    setSending(!resume)
    setError('')
    setRemoval(null)
    setAnswer({ question: draft.body, quote: draft.quote, content: '', busy: true })
    function finish(status: string, reason = '') {
      if (live.current !== client) return
      live.current = null
      client.disconnect()
      setSending(false)
      if (node) {
        update({ ...node, status })
        setAnswer(old => old && { ...old, busy: false })
      } else {
        setAnswer(answer)
        void index.load()
      }
      if (status !== 'completed') setError(reason || failure || t('replyTree.interrupted'))
    }
    const client = new UnifiedTurnClient(
      event => {
        if (live.current !== client) return
        if (event.type === 'session' && !node) {
          const id = String(event.session_id || event.metadata.session_id || '')
          if (!id) return
          node = {
            id,
            message_id: message,
            parent_id: parent,
            question: draft.body,
            status: 'running',
            turn_id: String(event.turn_id || event.metadata.turn_id || ''),
            created_at: Date.now() / 1000,
          }
          setSending(false)
          drafts.delete(parent)
          update(node)
          setCursor(id)
        } else if (shouldAppendEventContent(event)) {
          setAnswer(old => old && { ...old, content: old.content + event.content })
        } else if (event.type === 'error') {
          failure = event.content
          if (event.metadata.turn_terminal || event.source === 'transport') finish('failed')
        } else if (event.type === 'done') {
          finish(String(event.metadata.status || 'completed'))
        }
      },
      () => finish('failed')
    )
    live.current = client
    if (resume) client.setResumeState(resume.turn_id, 0)
    client.connect()
    if (!resume) {
      void Promise.resolve(pendingReadSave(index.session))
        .catch(() => {})
        .then(async () => {
          if (live.current !== client) return
          try {
            const ok = await client.sendAwaitingAck(
              followupCommand(index.session, message, parent, draft, config)
            )
            if (!ok) finish('failed')
          } catch {
            finish('failed')
          }
        })
    }
  }

  function navigate(id: string | null) {
    stopWatching()
    setError('')
    setRemoval(null)
    setCursor(id)
    setAnswer(null)
    if (box.current && box.current.getBoundingClientRect().top < 0) {
      box.current.scrollIntoView({ block: 'start' })
    }
    const row = id && byId.get(id)
    if (!row) return
    const ctrl = new AbortController()
    loading.current = ctrl
    setAnswer({ question: row.question, content: '', quote: '', busy: false, loading: true })
    void getSession(row.id, ctrl.signal)
      .then(session => {
        if (ctrl.signal.aborted) return
        const user = session.messages.find(m => m.role === 'user')
        const bot = session.messages.find(m => m.role === 'assistant')
        const question = user?.content || row.question
        const quote = (user?.attachments ?? []).filter(isQuoteAttachment).map(quoteText).join('\n')
        if (active(row.status) && row.turn_id) {
          watch(row.parent_id, { body: question, quote }, row)
        } else {
          setAnswer({ question, quote, content: bot?.content ?? '', busy: false })
          if (!bot || row.status !== 'completed') setError(t('replyTree.interrupted'))
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setError(t('replyTree.loadError'))
      })
  }

  useEffect(() => {
    if (!seed || seen.current === seed || sending || deleting) return
    seen.current = seed
    stopWatching()
    drafts.set(null, { body: drafts.get(null)?.body ?? '', quote: seed.text })
    setCursor(null)
    setAnswer(null)
    setError('')
    setRemoval(null)
    setFocus(n => n + 1)
  }, [seed, stopWatching, drafts, sending, deleting])

  async function remove(id: string) {
    if (deleting) return
    setDeleting(true)
    setError('')
    try {
      const { deleted_ids } = await treeRequest(index.session, id)
      const ids = new Set(deleted_ids ?? [])
      ids.forEach(key => drafts.delete(key))
      index.update(
        message,
        index.nodes(message).filter(n => !ids.has(n.id))
      )
      setRemoval(null)
    } catch (exc) {
      setError(t('replyTree.deleteError') + ' ' + String(exc))
    } finally {
      setDeleting(false)
    }
  }

  const depth = useMemo(() => {
    let node = current
    let d = 0
    while (node && d < byId.size) {
      d++
      node = node.parent_id ? byId.get(node.parent_id) : undefined
    }
    return d
  }, [byId, current])
  if (!open) return null
  return (
    <div ref={box} className="min-w-0 scroll-mt-16 px-3 pb-3 sm:px-4">
      {cursor && (
        <div className="flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border)] py-1.5">
          <button
            type="button"
            className={link}
            disabled={deleting || sending}
            onClick={() => navigate(current?.parent_id ?? null)}
          >
            <ArrowLeft size={14} />
            {t('replyTree.back')}
          </button>
          <span className="text-xs text-[var(--muted-foreground)]">
            {t('replyTree.depth', { depth })}
          </span>
          {depth > 1 && (
            <button
              type="button"
              className={link}
              disabled={deleting || sending}
              onClick={() => navigate(null)}
            >
              {t('replyTree.root')}
            </button>
          )}
        </div>
      )}
      {answer && (
        <div className="mb-2 min-w-0 space-y-2 [overflow-wrap:anywhere]">
          <div className="ml-auto w-fit max-w-[95%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-[var(--muted)] px-3 py-2 text-sm">
            {answer.quote && (
              <div className="mb-1 border-l-2 border-[var(--primary)] pl-2 text-[var(--muted-foreground)]">
                {answer.quote}
              </div>
            )}
            {answer.question}
          </div>
          <div
            ref={bindQuote}
            data-followup-answer={
              !readOnly && !answer.busy && current?.status === 'completed' ? '' : undefined
            }
          >
            {answer.content && (
              <AssistantResponse
                content={answer.content}
                language={config.language}
                isStreaming={answer.busy}
              />
            )}
          </div>
          {answer.busy && (
            <div
              role="status"
              className="flex items-center gap-2 text-sm text-[var(--muted-foreground)]"
            >
              <Loader2 className="animate-spin" size={15} />
              {t('replyTree.answering')}
              <button
                type="button"
                className={link}
                onClick={() => {
                  void live.current
                    ?.cancelCurrentTurn()
                    .catch(() => setError(t('replyTree.loadError')))
                }}
              >
                <Square size={12} />
                {t('replyTree.stop')}
              </button>
            </div>
          )}
          {answer.loading && !error && <Loader2 size={16} className="animate-spin" />}
          {answer.loading && error && (
            <button type="button" className={link} onClick={() => navigate(cursor)}>
              {t('Retry')}
            </button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="pb-2 text-sm text-[var(--destructive)]">
          {error}
        </p>
      )}
      {!answer?.busy &&
        direct.map(row => {
          const size = children.get(row.id)?.length ?? 0
          return (
            <div
              key={row.id}
              className="flex flex-wrap items-center gap-1 border-t border-[var(--border)] py-1 text-sm"
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-2 text-left hover:bg-[var(--muted)]"
                disabled={deleting}
                onClick={() => navigate(row.id)}
              >
                <ChevronRight size={14} className="shrink-0" />
                <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {row.question}
                </span>
                {size > 0 && (
                  <span className="shrink-0 text-xs text-[var(--muted-foreground)]">
                    {t('replyTree.label')} {size}
                  </span>
                )}
                {active(row.status) && <Loader2 size={13} className="animate-spin" />}
              </button>
              {!readOnly && (
                <button
                  type="button"
                  className="rounded-lg p-2 text-[var(--muted-foreground)] hover:text-[var(--destructive)]"
                  aria-label={t('replyTree.delete', { question: row.question })}
                  disabled={deleting}
                  onClick={() => setRemoval(row.id)}
                >
                  <Trash2 size={15} />
                </button>
              )}
              {!readOnly && removal === row.id && (
                <div
                  className="flex w-full flex-wrap items-center justify-end gap-2 px-1"
                  role="alert"
                >
                  <span className="mr-auto">
                    {t('replyTree.confirm', { total: subtree(children, row.id).size })}
                  </span>
                  <button
                    type="button"
                    className={link}
                    disabled={deleting}
                    onClick={() => setRemoval(null)}
                  >
                    {t('Cancel')}
                  </button>
                  <button
                    type="button"
                    className="rounded px-2 py-1 text-[var(--destructive)]"
                    disabled={deleting}
                    onClick={() => void remove(row.id)}
                  >
                    {t('Delete')}
                  </button>
                </div>
              )}
            </div>
          )
        })}
      {!readOnly &&
        !answer?.busy &&
        !answer?.loading &&
        (!cursor || current?.status === 'completed') && (
          <Composer
            key={cursor ?? ''}
            draft={drafts.get(cursor) ?? blank}
            save={draft => {
              const previous = drafts.get(cursor)?.quote
              drafts.set(cursor, draft)
              if (previous && !draft.quote) setFocus(n => n + 1)
            }}
            send={draft => watch(cursor, draft)}
            focus={focus}
            model={config.model?.model_id ?? ''}
          />
        )}
    </div>
  )
}
