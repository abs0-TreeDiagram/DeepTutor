import Link from 'next/link'
import { useEffect, useState } from 'react'
import { sessionRoute } from '@/lib/mastery-session'
import { collectArchivedConversations } from '@/lib/session-archive'
import { listAllSessions, updateSessionOrganization, type SessionSummary } from '@/lib/session-api'
import { notifySessionsChanged } from '@/lib/session-events'
import s from './projects.module.css'

/** Loading the archive should not fetch every conversation until this list is opened. */
export function ArchivedSessions({ readOnly }: { readOnly: boolean }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <details className={s.entry} onToggle={e => setExpanded(e.currentTarget.open)}>
      <summary>本工作区的归档对话</summary>
      {expanded && <SessionList readOnly={readOnly} />}
    </details>
  )
}

function SessionList({ readOnly }: { readOnly: boolean }) {
  const [sessions, setSessions] = useState<SessionSummary[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  useEffect(() => {
    let live = true
    void listAllSessions({ force: true })
      .then(list => {
        if (live) setSessions(list.filter(session => session.preferences?.archived))
      })
      .catch(() => {
        if (live) setError('暂时无法加载归档对话，请收起后重试。')
      })
    return () => {
      live = false
    }
  }, [])
  async function restore(session: SessionSummary) {
    setBusy(true)
    setError('')
    try {
      await updateSessionOrganization(session.session_id, { archived: false })
      const updated = await listAllSessions({ force: true })
      setSessions(updated.filter(item => item.preferences?.archived))
      notifySessionsChanged()
    } catch {
      setError('未能确认恢复结果，请重新加载对话列表。')
    } finally {
      setBusy(false)
    }
  }
  if (!sessions) return error ? <p role="alert">{error}</p> : <p role="status">正在读取对话…</p>
  const buckets = collectArchivedConversations({ sessions })
  const needle = query.trim().toLocaleLowerCase()
  const list = [...buckets.chat, ...buckets.mastery, ...buckets.reading]
    .filter(({ session }) => (session.title || '未命名对话').toLocaleLowerCase().includes(needle))
    .sort((a, b) => b.session.updated_at - a.session.updated_at)
  return (
    <div className={s.stack}>
      {sessions.length > 0 && (
        <input
          type="search"
          aria-label="搜索归档对话"
          placeholder="搜索对话标题"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
      )}
      {list.length === 0 && (
        <p className={s.hint}>{needle ? '没有符合条件的对话。' : '暂无归档对话。'}</p>
      )}
      {list.map(({ session, kind }) => (
        <div key={session.session_id} className={s.row}>
          <Link href={sessionRoute(session)} prefetch={false}>
            <small>
              {{ chat: '普通对话', mastery: '精通之路', reading: '沉浸式阅读' }[kind]} ·{' '}
            </small>
            {session.title || '未命名对话'}
          </Link>
          {!readOnly && (
            <button disabled={busy} onClick={() => void restore(session)}>
              恢复对话
            </button>
          )}
        </div>
      ))}
      {error && (
        <p className={s.error} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
