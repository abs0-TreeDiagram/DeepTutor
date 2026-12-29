'use client'

import { BookOpenText, ExternalLink, GitFork, RefreshCw } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { requestJson } from '@/shared/api/client'
import { Evidence } from './ForestInspector'
import { useForestText } from './useForest'
import s from './forest.module.css'

type Row = {
  id: string
  kind: 'activity' | 'background' | 'preference' | 'personal' | 'habit'
  node_id?: string
  title?: string
  source?: string
  at?: number
  text: string
  enabled: boolean
  stale?: boolean
}

type Page = { rows: Row[]; total: number }

export default function ConfirmedMemory({ layer }: { layer: 'L2' | 'L3' }) {
  const l = useForestText()
  const [page, setPage] = useState<Page>()
  const [view, setView] = useState({ query: '', offset: 0 })
  const [source, setSource] = useState('')
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
  const history = layer === 'L2'
  const labels = {
    activity: l('学习足迹', 'Activity'),
    background: l('本人自述', 'Self-report'),
    preference: l('学习偏好', 'Preference'),
    habit: l('学习习惯', 'Habit'),
    personal: l('个人信息', 'Personal information'),
  }
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ layer, offset: String(view.offset), query: view.query })
    const timer = setTimeout(
      () => {
        void requestJson<Page>('/api/memory/forest/layers?' + params, {
          signal: controller.signal,
          cache: 'no-store',
        })
          .then(data => {
            if (!controller.signal.aborted) setPage(data)
          })
          .catch(() => {
            if (!controller.signal.aborted) setError(true)
          })
          .finally(() => {
            if (!controller.signal.aborted) setLoading(false)
          })
      },
      view.query ? 180 : 0
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [layer, view])

  function load(offset: number, query = view.query) {
    setView({ offset, query })
    setSource('')
    setLoading(true)
    setError(false)
  }

  return (
    <section
      className={
        s.surface +
        ' min-h-0 overflow-auto rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5'
      }
    >
      <div className={s.row}>
        <h2>
          {history
            ? l('已确认的学习经历', 'Confirmed learning history')
            : l('已确认的背景与偏好', 'Confirmed background and preferences')}
        </h2>
        <Link href="/memory/forest" className={s.button + ' ml-auto'}>
          <GitFork size={15} /> {l('知识森林', 'Knowledge forest')}
        </Link>
        <button className={s.quiet} aria-label={l('刷新', 'Refresh')} onClick={() => load(0)}>
          <RefreshCw size={14} />
        </button>
      </div>
      <p className={s.hint + ' my-3'}>
        {history
          ? l(
              '按原学习时间排列，与知识森林同步。可在背景了解中补录对话或开启自动整理。',
              'Activities keep their original dates and sync with the forest. Import history or enable automatic processing in the background interview.'
            )
          : l(
              '同一主题的自述只显示一次。可在背景了解中管理个人资料和导师使用权限。',
              'Each self-report appears once. Manage personal details and tutor access in the background interview.'
            )}{' '}
        <Link href="/settings#memory" className="underline">
          {l('前往记忆设置', 'Memory settings')}
        </Link>
      </p>
      <input
        type="search"
        maxLength={200}
        aria-label={l('搜索已确认记录', 'Search confirmed records')}
        placeholder={l('搜索主题或内容', 'Search topics or text')}
        value={view.query}
        onChange={event => load(0, event.target.value)}
      />
      {error ? (
        <p role="alert" className="mt-5">
          {l('读取失败，请刷新重试。', 'Unable to load. Refresh to retry.')}
        </p>
      ) : loading ? (
        <p role="status" className="mt-5">
          {l('正在读取…', 'Loading…')}
        </p>
      ) : !page?.rows.length ? (
        <p className={s.hint + ' mt-5'}>
          {view.query
            ? l('未找到匹配的记录。', 'No matching records.')
            : l(
                '尚无已确认记录。可在记忆设置中打开「背景了解」，确认草案后会在此显示。',
                'Open the background interview in memory settings and confirm a draft to see it here.'
              )}
        </p>
      ) : (
        <>
          <div className={s.row + ' my-3'}>
            <span className={s.hint + ' mr-auto'}>
              {view.offset + 1}–{view.offset + page.rows.length} / {page.total}
            </span>
            {page.total > page.rows.length && (
              <>
                <button
                  className={s.quiet}
                  disabled={!view.offset}
                  onClick={() => load(Math.max(0, view.offset - 24))}
                >
                  {l('上一页', 'Previous')}
                </button>
                <button
                  className={s.quiet}
                  disabled={view.offset + page.rows.length >= page.total}
                  onClick={() => load(view.offset + page.rows.length)}
                >
                  {l('下一页', 'Next')}
                </button>
              </>
            )}
          </div>
          {page.rows.map(row => (
            <article key={row.id} className="border-t border-[var(--border)] py-4">
              <div className={s.row}>
                <span className={s.eyebrow}>{labels[row.kind]}</span>
                {row.at != null && (
                  <span className={s.hint}>{new Date(row.at * 1000).toLocaleDateString()}</span>
                )}
                {row.source && <span className={s.hint}>{row.source}</span>}
                {!row.enabled && (
                  <span className={s.hint}>{l('未授权导师使用', 'Tutor access off')}</span>
                )}
                {row.stale && <span className={s.hint}>{l('来源待复核', 'Check source')}</span>}
              </div>
              {row.node_id && (
                <Link
                  href={'/memory/forest?node=' + encodeURIComponent(row.node_id)}
                  className="mt-2 inline-flex items-center gap-1 text-sm font-medium hover:underline"
                >
                  {row.title} <ExternalLink size={13} />
                </Link>
              )}
              <p className="my-2 whitespace-pre-wrap text-sm leading-6">{row.text}</p>
              {row.kind === 'activity' && (
                <button
                  className={s.quiet}
                  aria-expanded={source === row.id}
                  onClick={() => setSource(source === row.id ? '' : row.id)}
                >
                  <BookOpenText size={14} />
                  {source === row.id
                    ? l('收起原文', 'Hide original')
                    : l('查看原文', 'Show original')}
                </button>
              )}
              {source === row.id && <Evidence id={row.id} />}
            </article>
          ))}
        </>
      )}
    </section>
  )
}
