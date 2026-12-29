'use client'

import { useState, useEffect, useMemo, useRef, useLayoutEffect, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import {
  GitBranch,
  GitMerge,
  History,
  Network,
  X,
  CalendarPlus,
  ArrowUp,
  ArrowDown,
} from 'lucide-react'
import Link from 'next/link'
import MarkdownRenderer from '@/components/common/MarkdownRenderer'
import { timeline, type Topics, type Slice, type SliceItem } from '@/lib/lifelong'
import { listSessionThreads, type SessionSummary } from '@/lib/session-api'
import { TopicContext, MergeRecord, TopicMarker } from './TopicMarker'

type Props = {
  sid?: string | null
  selection: { messageId: string | number | null; text: string } | null
  children: ReactNode
  count: number
  streaming: boolean
  onClosed: (id: string) => void
  onReload: (id: string, options: { revalidate: true }) => Promise<unknown>
}
type Panel = 'graph' | 'archive' | 'history' | 'fork' | 'merge' | 'abandon' | 'plan' | ''
const button =
  'inline-flex shrink-0 items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[var(--muted)] disabled:opacity-50'
const primary =
  button +
  ' bg-[var(--foreground)] text-[var(--background)] hover:opacity-85 hover:!bg-[var(--foreground)]'
const field = 'min-w-0 rounded-lg border border-[var(--border)] bg-transparent px-3 py-2 text-sm'
const when = (ts: number) =>
  new Date(ts * 1000).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

export function LifelongFrame(props: Props) {
  if (!props.sid?.startsWith('life_')) return props.children
  return <Frame key={props.sid} {...props} sid={props.sid} />
}

function Frame({
  sid,
  selection,
  count,
  streaming,
  onClosed,
  onReload,
  children,
}: Props & { sid: string }) {
  const router = useRouter()
  const [topics, setTopics] = useState<Topics>()
  const [threads, setThreads] = useState<SessionSummary[]>([])
  const [panel, show] = useState<Panel>('')
  const [anchor, setAnchor] = useState<number>()
  const [quote, setQuote] = useState('')
  const [title, setTitle] = useState('')
  const [thread, setThread] = useState<string>()
  const [summary, setSummary] = useState('')
  const [questions, setQuestions] = useState('')
  const [expected, setExpected] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState<number>()
  const [versions, setVersions] = useState<Set<number>>(new Set())
  const [stamp, setStamp] = useState(count)
  const [reload, refresh] = useState(0)
  const current = topics?.lines.find(t => t.session_id === sid)
  const main = topics?.main === sid
  const closed = current && current.state !== 'open'
  const records = useMemo(
    () => (main ? (topics?.lines.filter(t => t.state === 'merged') ?? []) : []),
    [main, topics]
  )
  const reader = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const args = new URLSearchParams(location.search)
    if (args.get('timeline') === 'archive') show('archive')
    const mid = Number(args.get('message') || args.get('message_id'))
    if (mid > 0) {
      setTarget(mid)
      show('history')
    }
    const update = () => refresh(n => n + 1)
    window.addEventListener('focus', update)
    return () => window.removeEventListener('focus', update)
  }, [])
  useEffect(() => {
    let live = true
    if (streaming) return
    void timeline<Topics>('?active=' + encodeURIComponent(sid))
      .then(data => {
        if (!live) return
        setTopics(data)
        setVersions(new Set(data.inspect ?? []))
        const item = data.lines.find(t => t.session_id === sid)
        onClosed(item?.state === 'open' ? '' : sid)
      })
      .catch(e => {
        if (live) setError(e.message)
      })
    return () => {
      live = false
    }
  }, [sid, count, streaming, onClosed, reload])
  useEffect(() => {
    if (!streaming && count > 90 && !panel) {
      const root = reader.current?.querySelector('[data-chat-scroll-root]')
      if (!root) return
      const trim = () => {
        if (
          root.scrollHeight - root.scrollTop - root.clientHeight < 120 &&
          !window.getSelection()?.toString()
        )
          void onReload(sid, { revalidate: true })
      }
      const timer = setTimeout(trim, 800)
      root.addEventListener('scrollend', trim)
      return () => {
        clearTimeout(timer)
        root.removeEventListener('scrollend', trim)
      }
    }
  }, [count, panel, streaming, onReload, sid])
  function display(next: Panel) {
    setError('')
    show(next)
    if (next === 'graph' || next === 'archive') {
      refresh(n => n + 1)
      void listSessionThreads(sid)
        .then(setThreads)
        .catch(() => setThreads([]))
    }
    if (next === 'history') setStamp(count)
    if (next === 'merge' || next === 'abandon') setExpected(current?.head ?? null)
  }
  function fork(mid?: number, text = '', side?: SessionSummary) {
    setAnchor(mid)
    setThread(side?.session_id)
    setQuote(text.slice(0, 8000))
    setTitle(side?.title ?? '')
    display('fork')
  }
  function inspect(mid?: number) {
    setTarget(mid)
    display('history')
  }
  async function act(operation: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function commit() {
    if (panel === 'plan') {
      router.push('/projects?' + new URLSearchParams({ plan: '1', task: title, source: sid }))
      return
    }
    const result = await timeline<{ session_id: string }>(
      '/' + sid + (panel === 'fork' ? '/fork' : '/close'),
      panel === 'fork'
        ? { title, quote, anchor, thread }
        : { state: panel === 'merge' ? 'merged' : 'abandoned', expected, summary, questions }
    )
    router.push('/chat/' + result.session_id)
  }
  const graph = panel === 'graph' || panel === 'archive'
  const form = panel === 'fork' || panel === 'plan' || panel === 'merge' || panel === 'abandon'
  const labels = {
    fork: '新建话题分支',
    merge: '结束并合并',
    abandon: '放弃分支',
    plan: '安排项目任务',
    graph: '话题关系',
    archive: '已结束的话题',
    history: '回看历史',
    '': '',
  }
  return (
    <TopicContext.Provider value={{ fork, records, versions, inspect }}>
      <div className="relative flex min-h-0 flex-1 flex-col" ref={reader}>
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--border)] px-4 py-1.5">
          {current && !main && (
            <Link className={button} href={'/chat/' + topics?.main}>
              返回主线
            </Link>
          )}
          <button className={button} onClick={() => display('graph')}>
            <Network size={14} />
            话题图
          </button>
          <button className={button} onClick={() => inspect()}>
            <History size={14} />
            历史
          </button>
          <button
            className={button}
            onMouseDown={e => e.preventDefault()}
            onClick={() => fork(Number(selection?.messageId) || undefined, selection?.text)}
          >
            <GitBranch size={14} />
            {selection ? '从选文分出' : closed ? '从此继续' : '新分支'}
          </button>
          <button
            className={button}
            onClick={() => {
              setTitle('')
              display('plan')
            }}
          >
            <CalendarPlus size={14} />
            安排任务
          </button>
          {current && !main && !closed && (
            <>
              <button
                className={button + ' ml-auto'}
                disabled={streaming}
                onClick={() => display('merge')}
              >
                <GitMerge size={14} />
                结束并合并
              </button>
              <button className={button} disabled={streaming} onClick={() => display('abandon')}>
                放弃
              </button>
            </>
          )}
          {closed && (
            <span className="shrink-0 px-2 text-xs">
              {current.state === 'merged' ? '已合并' : '已放弃'} · 原文只读
            </span>
          )}
        </div>
        {!panel && error && (
          <p role="alert" className="p-2 text-sm text-[var(--destructive)]">
            {error}
          </p>
        )}
        {!panel &&
          records
            .filter(r => !r.merged_at)
            .map(item => <MergeRecord key={item.session_id} item={item} />)}
        <div className="relative flex min-h-0 flex-1 flex-col">
          {children}
          {panel && (
            <section
              role="region"
              aria-label={labels[panel]}
              className="absolute inset-0 z-30 flex min-h-0 flex-col overflow-auto bg-[var(--background)]"
            >
              <div className="mx-auto flex w-full max-w-[960px] shrink-0 items-center gap-2 px-5 py-3">
                <h2 className="mr-auto font-medium">{labels[panel]}</h2>
                {graph && (
                  <button
                    className={button}
                    onClick={() => display(panel === 'graph' ? 'archive' : 'graph')}
                  >
                    {panel === 'graph' ? '查看归档' : '全部话题'}
                  </button>
                )}
                <button className={button} disabled={busy} onClick={() => display('')}>
                  <X size={14} />
                  {panel === 'history'
                    ? stamp !== count || streaming
                      ? '有新消息，返回最新'
                      : '返回对话'
                    : '关闭'}
                </button>
              </div>
              {error && (
                <p
                  role="alert"
                  className="mx-auto max-w-[760px] p-3 text-sm text-[var(--destructive)]"
                >
                  {error}
                </p>
              )}
              {graph && topics && (
                <Graph
                  topics={topics}
                  sid={sid}
                  archive={panel === 'archive'}
                  threads={threads}
                  promote={t => fork(undefined, '', t)}
                  inspect={inspect}
                />
              )}
              {panel === 'history' && (
                <HistoryView
                  sid={sid}
                  target={target}
                  closed={!!closed}
                  reload={() =>
                    act(async () => {
                      await onReload(sid, { revalidate: true })
                      refresh(n => n + 1)
                      display('')
                    })
                  }
                />
              )}
              {form && (
                <form
                  className="mx-auto flex w-full max-w-[660px] flex-col gap-4 px-5 py-3 text-sm"
                  onSubmit={e => {
                    e.preventDefault()
                    void act(commit)
                  }}
                >
                  {(panel === 'fork' || panel === 'plan') && (
                    <>
                      {quote && (
                        <blockquote className="max-h-32 overflow-auto border-l-2 pl-4 whitespace-pre-wrap text-[var(--muted-foreground)]">
                          {quote}
                        </blockquote>
                      )}
                      <input
                        autoFocus
                        required
                        className={field}
                        maxLength={panel === 'fork' ? 100 : 500}
                        placeholder={panel === 'fork' ? '给讨论起个名字' : '希望定期完成什么任务？'}
                        value={title}
                        onChange={e => setTitle(e.target.value)}
                      />
                      <p>
                        {panel === 'plan'
                          ? '进入项目页确认资料、排期和写入范围。'
                          : thread
                            ? '沿用这次侧聊的上下文。侧聊原文保留。'
                            : '只带入分出位置之前的近期上下文。你随时可以回来。'}
                      </p>
                    </>
                  )}
                  {panel === 'abandon' && (
                    <p>原文保存在归档区。主线和全局记忆都不会收到这次讨论。</p>
                  )}
                  {panel === 'merge' && (
                    <>
                      <p>确认后将以下内容附在主线最新位置，原讨论保留在归档区。</p>
                      <button
                        type="button"
                        className={button + ' self-start border border-[var(--border)]'}
                        disabled={busy}
                        onClick={() =>
                          act(async () => {
                            const draft = await timeline<{ summary: string; questions: string }>(
                              '/' + sid + '/draft',
                              { expected }
                            )
                            setSummary(draft.summary)
                            setQuestions(draft.questions)
                          })
                        }
                      >
                        {busy ? '正在处理…' : '请导师拟一份可修改的草案'}
                      </button>
                      <textarea
                        required
                        maxLength={4000}
                        rows={5}
                        className={field}
                        placeholder="带回主线的结论"
                        value={summary}
                        onChange={e => setSummary(e.target.value)}
                      />
                      <textarea
                        maxLength={2000}
                        rows={3}
                        className={field}
                        placeholder="仍待解决的问题（可选）"
                        value={questions}
                        onChange={e => setQuestions(e.target.value)}
                      />
                    </>
                  )}
                  <button className={primary + ' self-end'} disabled={busy}>
                    {panel === 'plan' ? '前往项目确认' : labels[panel]}
                  </button>
                </form>
              )}
            </section>
          )}
        </div>
      </div>
    </TopicContext.Provider>
  )
}
function Graph({
  topics,
  sid,
  archive,
  threads,
  promote,
  inspect,
}: {
  topics: Topics
  sid: string
  archive: boolean
  threads: SessionSummary[]
  promote: (t: SessionSummary) => void
  inspect: (mid?: number) => void
}) {
  const [filter, setFilter] = useState('')
  const rows = topics.lines.filter(
    t =>
      (!archive || t.state !== 'open') &&
      (t.title + ' ' + t.summary).toLowerCase().includes(filter.trim().toLowerCase())
  )
  function jump(id: string, mid: number | null) {
    return id === sid ? (
      <button className="underline" onClick={() => inspect(mid ?? undefined)}>
        原位置
      </button>
    ) : (
      <Link className="underline" href={'/chat/' + id + (mid ? '?message=' + mid : '')}>
        原位置
      </Link>
    )
  }
  return (
    <div className="mx-auto w-full max-w-[960px] px-5 pb-8 text-sm">
      <input
        className={field + ' mb-4 w-full'}
        placeholder="查找话题或已合并的结论"
        value={filter}
        onChange={e => setFilter(e.target.value)}
      />
      {!rows.length && <p>没有匹配的话题。</p>}
      {rows.map(t => {
        const from = topics.lines.find(p => p.session_id === t.source)
        const color =
          t.state === 'abandoned' ? '#928b83' : t.state === 'merged' ? '#0d9488' : '#5486da'
        return (
          <div key={t.session_id} className="flex items-stretch gap-3">
            <svg
              width="56"
              viewBox="0 0 56 80"
              preserveAspectRatio="none"
              aria-hidden="true"
              className="min-h-20 shrink-0 self-stretch"
            >
              <path d="M10 0V80" stroke="currentColor" opacity=".35" strokeWidth="2" />
              {t.source && (
                <path
                  d={
                    'M10 10 C10 27 42 13 42 40' +
                    (t.state === 'merged' ? ' C42 65 10 52 10 70' : '')
                  }
                  fill="none"
                  stroke={color}
                  strokeWidth={2}
                />
              )}
              <circle cx={t.source ? 42 : 10} cy={40} r={5} fill={color} />
              {t.state === 'merged' && <circle cx="10" cy="70" r="4" fill={color} />}
            </svg>
            <div className="my-2 min-w-0 flex-1 self-center rounded-xl border border-[var(--border)] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Link className="font-medium hover:underline" href={'/chat/' + t.session_id}>
                  {t.title}
                </Link>
                <span className="text-xs text-[var(--muted-foreground)]">
                  {t.session_id === sid ? '当前 · ' : ''}
                  {when(t.created_at)}
                </span>
                {t.source && (
                  <span style={{ color }} className="ml-auto text-xs">
                    {t.state === 'merged'
                      ? '已合并'
                      : t.state === 'abandoned'
                        ? '已放弃'
                        : '进行中'}
                  </span>
                )}
              </div>
              {t.source && (
                <div className="mt-2 flex flex-wrap gap-2 text-xs text-[var(--muted-foreground)]">
                  <span>
                    分自 {from?.title ?? '侧聊'} {t.start_pos ? '· 第 ' + t.start_pos + ' 条' : ''}
                  </span>
                  {from && jump(t.source, t.anchor)}
                  {t.closed && (
                    <span>
                      {when(t.closed)} {t.state === 'merged' ? '并入主线' : '放弃'}
                    </span>
                  )}
                  {t.merged_at && jump(topics.main, t.merged_at)}
                </div>
              )}
              {t.state === 'merged' && <MergeRecord item={t} />}
            </div>
          </div>
        )
      })}
      {!archive &&
        threads.map(t => (
          <button className={button} key={t.session_id} onClick={() => promote(t)}>
            将侧聊「{t.title}」转为分支
          </button>
        ))}
    </div>
  )
}

function HistoryView({
  sid,
  target,
  closed,
  reload,
}: {
  sid: string
  target?: number
  closed: boolean
  reload: () => void
}) {
  const [items, setItems] = useState<SliceItem[]>([])
  const [edges, setEdges] = useState({ older: false, newer: false })
  const [q, setQ] = useState('')
  const [date, setDate] = useState('')
  const [hit, setHit] = useState<number>()
  const [error, setError] = useState('')
  const [waiting, setWaiting] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ id: number; top: number } | null>(null)
  const epoch = useRef(0)
  const loading = useRef(false)
  const endpoint = '/' + sid + '/history?'
  async function load(params: Record<string, string>, dir?: 'up' | 'down') {
    if (dir && loading.current) return
    const turn = ++epoch.current
    loading.current = true
    setWaiting(true)
    setError('')
    try {
      const page = await timeline<Slice>(endpoint + new URLSearchParams(params))
      if (turn !== epoch.current) return
      const box = root.current
      if (dir && box) {
        if (window.getSelection()?.toString()) return
        const first = Array.from(box.querySelectorAll<HTMLElement>('[data-history]')).find(
          e => e.getBoundingClientRect().bottom > box.getBoundingClientRect().top
        )
        anchor.current = first
          ? { id: Number(first.dataset.history), top: first.getBoundingClientRect().top }
          : null
        const list = dir === 'up' ? [...page.items, ...items] : [...items, ...page.items]
        const keep = dir === 'up' ? list.slice(0, 120) : list.slice(-120)
        if (anchor.current && !keep.some(row => row.id === anchor.current?.id)) return
        setItems(keep)
        setEdges({
          older: dir === 'up' ? page.older : edges.older || list.length > 120,
          newer: dir === 'down' ? page.newer : edges.newer || list.length > 120,
        })
      } else {
        anchor.current = null
        setItems(page.items)
        setHit(page.target ?? undefined)
        setEdges({ older: page.older, newer: page.newer })
      }
    } catch (e) {
      if (turn === epoch.current) setError((e as Error).message)
    } finally {
      if (turn === epoch.current) {
        loading.current = false
        setWaiting(false)
      }
    }
  }
  useEffect(() => {
    void load(target ? { target: String(target) } : {})
    return () => {
      epoch.current++
    }
  }, [sid, target])
  useLayoutEffect(() => {
    const box = root.current
    if (!box) return
    const pin = anchor.current
    const el = box.querySelector<HTMLElement>('[data-history="' + (pin?.id ?? hit) + '"]')
    if (el && pin) box.scrollTop += el.getBoundingClientRect().top - pin.top
    else if (el)
      box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 18
    else box.scrollTop = 0
  }, [items, hit])
  function move(up: boolean) {
    if (items.length)
      void (up
        ? load({ before: String(items[0].id) }, 'up')
        : load({ after: String(items[items.length - 1].id) }, 'down'))
  }
  function search(after?: number) {
    void load({
      query: q,
      ...(date ? { date: String(new Date(date + 'T00:00:00').getTime() / 1000) } : {}),
      ...(after ? { after: String(after) } : {}),
    })
  }
  async function expand(id: number) {
    try {
      const page = await timeline<Slice>(endpoint + 'full=true&target=' + id)
      const el = root.current?.querySelector<HTMLElement>('[data-history="' + id + '"]')
      if (el) anchor.current = { id, top: el.getBoundingClientRect().top }
      setItems(old => old.map(m => (m.id === id ? page.items[0] : m)))
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <>
      <form
        className="mx-auto flex w-full max-w-[960px] flex-wrap items-center gap-2 px-5 pb-2"
        onSubmit={e => {
          e.preventDefault()
          search()
        }}
      >
        <input
          aria-label="起始日期"
          className={field}
          type="date"
          value={date}
          onChange={e => setDate(e.target.value)}
        />
        <input
          className={field + ' flex-1'}
          maxLength={200}
          placeholder="查找历史原文"
          value={q}
          onChange={e => setQ(e.target.value)}
        />
        <button disabled={waiting} className={primary}>
          定位
        </button>
        {q && hit && (
          <button disabled={waiting} type="button" className={button} onClick={() => search(hit)}>
            下一处
          </button>
        )}
      </form>
      <p className="mx-auto w-full max-w-[960px] px-5 pb-2 text-xs text-[var(--muted-foreground)]">
        {error ||
          (waiting
            ? '正在读取…'
            : closed
              ? '已结束的话题保留原文。'
              : '在下方发言仍会接续最新对话。')}
      </p>
      <div
        ref={root}
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={e => {
          const box = e.currentTarget
          if (box.scrollTop < 220 && edges.older) move(true)
          else if (edges.newer && box.scrollHeight - box.scrollTop - box.clientHeight < 220)
            move(false)
        }}
      >
        <div className="mx-auto max-w-[960px] px-5 pb-6">
          {edges.older && (
            <button className={button} onClick={() => move(true)}>
              <ArrowUp size={14} />
              更早
            </button>
          )}
          {items.map(i => (
            <article
              key={i.id}
              data-history={i.id}
              className={
                'my-3 rounded-lg p-3 [content-visibility:auto] [contain-intrinsic-size:auto_160px] ' +
                (i.id === hit
                  ? 'ring-2 ring-teal-500'
                  : i.role === 'user'
                    ? 'bg-[var(--muted)]'
                    : '')
              }
            >
              <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-[var(--muted-foreground)]">
                <span>
                  {i.role === 'user' ? '我' : '导师'} · {when(i.created_at)} · 第 {i.pos} 条
                </span>
                {!closed && i.variants.length > 1 && (
                  <select
                    aria-label="切换回复版本"
                    value={i.id}
                    onChange={e => {
                      void timeline('/' + sid + '/version', {
                        mid: i.id,
                        selected: Number(e.target.value),
                      })
                        .then(reload)
                        .catch(err => setError(err.message))
                    }}
                  >
                    {i.variants.map((id, k) => (
                      <option key={id} value={id}>
                        版本 {k + 1} / {i.variants.length}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <MarkdownRenderer
                content={i.content}
                allowHtml={false}
                enableImages={false}
                enableMermaid={false}
              />
              {i.truncated && (
                <button className={button} onClick={() => void expand(i.id)}>
                  展开原文
                </button>
              )}
              <TopicMarker id={i.id} />
            </article>
          ))}
          {edges.newer && (
            <button className={button} onClick={() => move(false)}>
              <ArrowDown size={14} />
              更晚
            </button>
          )}
        </div>
      </div>
    </>
  )
}
