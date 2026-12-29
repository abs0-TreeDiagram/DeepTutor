'use client'
import { createContext, useContext } from 'react'
import Link from 'next/link'
import { GitBranch, GitMerge } from 'lucide-react'
import { textFromDomSelection } from '@/lib/selection-text'
import type { Topic } from '@/lib/lifelong'

export const TopicContext = createContext<{
  fork: (mid: number, quote?: string) => void
  records: Topic[]
  versions: Set<number>
  inspect: (mid: number) => void
} | null>(null)

export function MergeRecord({ item, compact }: { item: Topic; compact?: boolean }) {
  return (
    <details
      className={
        compact
          ? 'mt-1.5 text-xs leading-relaxed'
          : 'my-3 rounded-xl border border-[var(--border)] px-4 py-3 text-sm'
      }
    >
      <summary className="cursor-pointer">
        <GitMerge className="mr-1 inline text-teal-600" size={compact ? 13 : 16} />
        {compact ? '合并记录' : item.title + ' · 已合并'}
      </summary>
      <div className="mt-3 whitespace-pre-wrap break-words">{item.summary}</div>
      {item.questions && (
        <p className="my-2 whitespace-pre-wrap break-words text-[var(--muted-foreground)]">
          未决问题　{item.questions}
        </p>
      )}
      <Link className="mt-2 inline-block underline" href={'/chat/' + item.session_id}>
        查看原讨论
      </Link>
    </details>
  )
}

export function TopicMarker({ id, inHistory }: { id?: number | string; inHistory?: boolean }) {
  const ctx = useContext(TopicContext)
  if (!ctx || !id || !(Number(id) > 0)) return null
  return (
    <div className="mt-1 text-xs text-[var(--muted-foreground)]">
      <button
        type="button"
        className="inline-flex items-center gap-1 rounded px-1 py-1 hover:bg-[var(--muted)]"
        onMouseDown={e => e.preventDefault()}
        onClick={e => {
          const selection = window.getSelection()
          const host = e.currentTarget.closest('[data-history],[data-chat-message-id]')
          const quote =
            selection?.anchorNode && host?.contains(selection.anchorNode)
              ? textFromDomSelection(selection)
              : ''
          ctx.fork(Number(id), quote)
        }}
      >
        <GitBranch size={13} /> 从这里分出
      </button>
      {!inHistory && ctx.versions.has(Number(id)) && (
        <button className="ml-3 underline" onClick={() => ctx.inspect(Number(id))}>
          查看原文与版本
        </button>
      )}
      {ctx.records
        .filter(r => r.merged_at === Number(id))
        .map(r => (
          <MergeRecord key={r.session_id} item={r} compact={inHistory} />
        ))}
    </div>
  )
}
