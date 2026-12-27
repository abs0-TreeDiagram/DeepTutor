import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, RefreshCw } from 'lucide-react'
import MarkdownRenderer from '@/components/common/MarkdownRenderer'
import type { MainPost, ProjectClient } from '@/lib/mastery-projects'

export function ProjectHistory({
  client,
  open,
  selected,
  onSelect,
  disabled,
}: {
  client: ProjectClient
  open: boolean
  selected: string[]
  onSelect: (ids: string[]) => void
  disabled: boolean
}) {
  const { i18n } = useTranslation()
  const zh = !!i18n?.language?.startsWith('zh')
  const [rows, setRows] = useState<MainPost[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState('')
  const [request, setRequest] = useState<{ before?: string }>({})
  const [loaded, setLoaded] = useState(false)
  const loading = open && !loaded && !error

  useEffect(() => {
    if (!open || loaded) return
    let active = true
    client
      .history(request.before)
      .then(result => {
        if (!active) return
        setRows(rows => (request.before ? [...result.messages, ...rows] : result.messages))
        setError('')
        setHasMore(result.has_more)
        setLoaded(true)
      })
      .catch(err => {
        if (active) setError(String(err))
      })
    return () => {
      active = false
    }
  }, [client, open, request, loaded])

  return (
    <div className="space-y-3 text-xs leading-5">
      <div className="flex items-start gap-2 text-[var(--muted-foreground)]">
        <p className="flex-1">
          {zh
            ? '可选取至多 6 条主对话原文，随下次讨论或评分一起发送。'
            : 'Select up to six main chat messages for the next discussion or grading request.'}
        </p>
        <button
          type="button"
          disabled={loading || disabled}
          title={zh ? '刷新主对话' : 'Refresh main chat'}
          onClick={() => {
            onSelect([])
            setError('')
            setLoaded(false)
            setRequest({})
          }}
        >
          <RefreshCw className="size-3.5" />
        </button>
      </div>
      {loading && <Loader2 className="size-4 animate-spin" />}
      {error && (
        <p role="alert" className="text-red-600">
          {error}
        </p>
      )}
      {loaded && !rows.length && <p>{zh ? '暂无主对话记录。' : 'No main chat messages yet.'}</p>}
      {[...rows].reverse().map(post => {
        const checked = selected.includes(post.id)
        return (
          <div key={post.id} className="space-y-1.5 border-t border-[var(--border)] pt-3">
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                className="accent-[var(--primary)]"
                checked={checked}
                disabled={disabled || (!checked && selected.length >= 6)}
                onChange={() =>
                  onSelect(
                    checked
                      ? selected.filter(id => id !== post.id)
                      : rows.filter(p => selected.includes(p.id) || p.id === post.id).map(p => p.id)
                  )
                }
              />
              {post.role === 'user' ? (zh ? '我' : 'Me') : zh ? '导师' : 'Tutor'}
            </label>
            {post.content.length > 240 ? (
              <details>
                <summary className="cursor-pointer whitespace-pre-wrap break-words text-[var(--muted-foreground)]">
                  {post.content.slice(0, 140)}…
                </summary>
                <MarkdownRenderer
                  content={post.content}
                  allowHtml={false}
                  enableImages={false}
                  enableMermaid={false}
                  variant="compact"
                />
              </details>
            ) : (
              <MarkdownRenderer
                content={post.content}
                allowHtml={false}
                enableImages={false}
                enableMermaid={false}
                variant="compact"
              />
            )}
          </div>
        )
      })}
      {hasMore && rows.length > 0 && (
        <button
          type="button"
          disabled={loading}
          onClick={() => {
            setError('')
            setLoaded(false)
            setRequest({ before: rows[0].id })
          }}
          className="w-full py-2 text-[var(--primary)]"
        >
          {zh ? '更早的消息' : 'Earlier messages'}
        </button>
      )}
    </div>
  )
}
