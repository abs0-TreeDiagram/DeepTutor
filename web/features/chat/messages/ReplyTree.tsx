'use client'

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, memo } from 'react'
import dynamic from 'next/dynamic'
import { ChevronDown, ChevronRight, MessagesSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { treeRequest, type TreeConfig, type TreeNode } from './reply-tree'

const Pane = dynamic(() => import('./ReplyPane'), { ssr: false })
const empty: TreeNode[] = []

// One request for the transcript, including when older turns are paged in.
// Persisted answers and live subscriptions are opened only on demand.
function createIndex(session: string) {
  const roots = new Map<string, TreeNode[]>()
  const listeners = new Set<() => void>()
  let version = 0
  let loaded = false
  let error = ''
  let request: AbortController | null = null
  function notify() {
    version++
    for (const cb of listeners) cb()
  }
  async function load() {
    request?.abort()
    const ctrl = new AbortController()
    request = ctrl
    try {
      const response = await treeRequest(session, undefined, ctrl.signal)
      if (ctrl.signal.aborted) return
      roots.clear()
      for (const node of response.nodes ?? []) {
        const key = String(node.message_id)
        if (!roots.has(key)) roots.set(key, [])
        roots.get(key)!.push(node)
      }
      loaded = true
      error = ''
    } catch (exc) {
      if (ctrl.signal.aborted) return
      error = String(exc)
    }
    notify()
  }
  return {
    session,
    load,
    stop: () => request?.abort(),
    subscribe(cb: () => void) {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    revision: () => version,
    get loaded() {
      return loaded
    },
    get error() {
      return error
    },
    nodes: (id: string) => roots.get(id) ?? empty,
    update(id: string, rows: TreeNode[]) {
      roots.set(id, rows)
      notify()
    },
  }
}
export type ReplyIndex = ReturnType<typeof createIndex>

export function useReplyIndex(session: string | null) {
  const index = useMemo(() => (session ? createIndex(session) : null), [session])
  useEffect(() => {
    if (!index) return
    void index.load()
    return index.stop
  }, [index])
  return index
}

export const ReplyTree = memo(function ReplyTree({
  index,
  message,
  config,
  readOnly,
}: {
  index: ReplyIndex
  message: string
  config: TreeConfig
  readOnly: boolean
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [visited, setVisited] = useState(false)
  const [seed, setSeed] = useState<{ text: string } | null>(null)
  useSyncExternalStore(index.subscribe, index.revision, index.revision)
  const rows = index.nodes(message)
  const count = useMemo(() => rows.filter(row => !row.parent_id).length, [rows])
  const bind = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || readOnly) return
      const activate = (event: Event) => {
        setSeed({ text: (event as CustomEvent<string>).detail })
        setVisited(true)
        setOpen(true)
        node.scrollIntoView({ block: 'nearest' })
      }
      node.addEventListener('dt:followup', activate)
      return () => node.removeEventListener('dt:followup', activate)
    },
    [readOnly]
  )
  if (readOnly && !rows.length) return null
  return (
    <div
      ref={bind}
      data-followup-tree={readOnly ? 'readonly' : 'enabled'}
      className={
        open ? 'mt-3 rounded-xl border border-[var(--border)] bg-[var(--muted)]/30' : 'mt-1'
      }
    >
      <button
        type="button"
        aria-expanded={open}
        className="inline-flex min-h-8 items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
        onClick={() => {
          setVisited(true)
          setOpen(!open)
        }}
      >
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <MessagesSquare size={14} />
        {t('replyTree.label')}
        {count > 0 && <span className="tabular-nums">{count}</span>}
      </button>
      {open && index.error && (
        <div role="alert" className="p-3 text-sm">
          {t('replyTree.loadError')} {index.error}
          <button type="button" className="ml-2 underline" onClick={() => void index.load()}>
            {t('Retry')}
          </button>
        </div>
      )}
      {open && !index.loaded && !index.error && (
        <div role="status" className="px-4 pb-3">
          …
        </div>
      )}
      {visited && index.loaded && (
        <Pane {...{ index, message, rows, config, readOnly, open, seed }} />
      )}
    </div>
  )
})
