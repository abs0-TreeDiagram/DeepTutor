'use client'

import {
  useCallback,
  useState,
  useEffect,
  useId,
  useMemo,
  useRef,
  useLayoutEffect,
  type ReactNode,
  type KeyboardEvent,
} from 'react'
import { useRouter } from 'next/navigation'
import {
  GitBranch,
  GitMerge,
  History,
  Network,
  ChevronsLeft,
  Search,
  CalendarPlus,
  ArrowUp,
  ArrowDown,
} from 'lucide-react'
import Link from 'next/link'
import MarkdownRenderer from '@/components/common/MarkdownRenderer'
import { timeline, type Topics, type Slice, type SliceItem } from '@/lib/lifelong'
import { listSessionThreads, type SessionSummary } from '@/lib/session-api'
import { TopicContext, MergeRecord, TopicMarker } from './TopicMarker'
import { ConversationSchedules } from '@/features/projects/ConversationSchedules'

type Props = {
  sid?: string | null
  projectId?: string
  scheduleRequest?: string
  selection: { messageId: string | number | null; text: string } | null
  children: ReactNode
  count: number
  revealHistory?: () => void
  earlierId?: number
  streaming: boolean
  onClosed: (id: string) => void
  onReload: (id: string, options: { revalidate: true }) => Promise<unknown>
}
type Panel = 'graph' | 'archive' | 'history' | 'fork' | 'merge' | 'abandon' | 'plan' | ''
type Control = Exclude<Panel, 'archive' | ''>
const labels = {
  fork: '新建话题分支',
  merge: '结束并合并',
  abandon: '放弃分支',
  plan: '定时任务',
  graph: '话题关系',
  archive: '已结束的话题',
  history: '回看历史',
}
const button =
  'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[var(--muted)] aria-expanded:bg-[var(--muted)] aria-expanded:font-medium disabled:opacity-50'
const primary =
  button +
  ' bg-[var(--foreground)] text-[var(--background)] hover:opacity-85 hover:!bg-[var(--foreground)]'
const field =
  'min-w-0 max-w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-[13px]'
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
  projectId,
  scheduleRequest,
  selection,
  count,
  revealHistory,
  earlierId,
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
  const [planDraft, setPlanDraft] = useState('')
  const [planVisited, setPlanVisited] = useState(false)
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
  const toolbar = useRef<HTMLDivElement>(null)
  const sidebar = useRef<HTMLElement>(null)
  const panelId = useId()
  const [drawer, setDrawer] = useState(false)
  const isOpen = panel !== ''
  const active = panel === 'archive' ? 'graph' : panel
  const pin = useRef<{ root: HTMLElement; node: HTMLElement; top: number } | null>(null)

  // The app sidebar and Dito can both be open, so the viewport is not a
  // reliable measure of the space still available for the conversation.
  useLayoutEffect(() => {
    const host = reader.current
    if (!host) return
    const measure = () => setDrawer(host.clientWidth > 0 && host.clientWidth < 840)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  // The chat disables browser scroll anchoring for streaming. Keep the same
  // visible paragraph when docking the panel rewraps earlier replies.
  const rememberReadingPosition = useCallback(() => {
    const root = reader.current?.querySelector<HTMLElement>('[data-chat-scroll-root]')
    if (
      !root ||
      root.scrollTop === 0 ||
      root.scrollHeight - root.clientHeight - root.scrollTop < 80
    )
      return
    const line = root.getBoundingClientRect().top + 48
    const visible = (parent: HTMLElement, selector: string) =>
      Array.from(parent.querySelectorAll<HTMLElement>(selector)).find(
        el => el.getBoundingClientRect().bottom > line
      )
    const message = visible(root, '[data-chat-message-id]')
    if (message) {
      const node = visible(message, 'p, pre, li, tr, h1, h2, h3') ?? message
      pin.current = { root, node, top: node.getBoundingClientRect().top }
    }
  }, [])

  useLayoutEffect(() => {
    const saved = pin.current
    pin.current = null
    if (saved?.node.isConnected) {
      saved.root.scrollTop += saved.node.getBoundingClientRect().top - saved.top
    }
  }, [isOpen])

  useLayoutEffect(() => {
    const rail = sidebar.current
    if (!rail) return
    rail.scrollTop = 0
    if (drawer && !rail.contains(document.activeElement)) rail.focus({ preventScroll: true })
  }, [panel, drawer])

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
    if (scheduleRequest === undefined) return
    setPlanDraft(scheduleRequest)
    setPlanVisited(true)
    show('plan')
  }, [scheduleRequest])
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
  const display = useCallback(
    (next: Panel) => {
      if (!drawer && Boolean(next) !== isOpen) rememberReadingPosition()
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
    },
    [drawer, isOpen, rememberReadingPosition, sid, count, current?.head]
  )
  const fork = useCallback(
    (mid?: number, text = '', side?: SessionSummary) => {
      if (busy) return
      setAnchor(mid)
      setThread(side?.session_id)
      setQuote(text.slice(0, 8000))
      setTitle(side?.title ?? '')
      display('fork')
    },
    [busy, display]
  )
  const inspect = useCallback(
    (mid?: number) => {
      if (busy) return
      setTarget(mid)
      display('history')
    },
    [busy, display]
  )
  const topicActions = useMemo(
    () => ({ fork, records, versions, inspect }),
    [fork, records, versions, inspect]
  )
  function collapse() {
    if (busy) return
    setPlanDraft('')
    setPlanVisited(false)
    toolbar.current
      ?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')
      ?.focus({ preventScroll: true })
    display('')
  }
  function dismiss(event: KeyboardEvent) {
    if (
      isOpen &&
      !busy &&
      event.key === 'Escape' &&
      !event.nativeEvent.isComposing &&
      !event.defaultPrevented
    ) {
      event.stopPropagation()
      collapse()
    }
  }
  function control(key: Control) {
    const expanded = active === key
    return {
      type: 'button' as const,
      'aria-expanded': expanded,
      'aria-controls': expanded ? panelId : undefined,
      disabled: busy || (streaming && (key === 'merge' || key === 'abandon')),
      onClick() {
        if (key === 'plan') setPlanVisited(true)
        if (expanded) collapse()
        else if (key === 'history') inspect()
        else if (key === 'fork') fork(Number(selection?.messageId) || undefined, selection?.text)
        else display(key)
      },
    }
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
    const result = await timeline<{ session_id: string }>(
      '/' + sid + (panel === 'fork' ? '/fork' : '/close'),
      panel === 'fork'
        ? { title, quote, anchor, thread }
        : { state: panel === 'merge' ? 'merged' : 'abandoned', expected, summary, questions }
    )
    router.push('/chat/' + result.session_id)
  }
  const graph = panel === 'graph' || panel === 'archive'
  const form = panel === 'fork' || panel === 'merge' || panel === 'abandon'
  return (
    <TopicContext.Provider value={topicActions}>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" ref={reader}>
        <div
          ref={toolbar}
          onKeyDown={dismiss}
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--border)] px-3 py-1.5"
        >
          {current && !main && (
            <Link className={button} href={'/chat/' + topics?.main}>
              返回主线
            </Link>
          )}
          <button className={button} {...control('graph')}>
            <Network size={14} />
            话题图
          </button>
          <button className={button} {...control('history')}>
            <History size={14} />
            历史
          </button>
          <button className={button} onMouseDown={e => e.preventDefault()} {...control('fork')}>
            <GitBranch size={14} />
            {selection ? '从选文分出' : closed ? '从此继续' : '新分支'}
          </button>
          {!closed && (
            <button className={button} {...control('plan')}>
              <CalendarPlus size={14} />
              安排任务
            </button>
          )}
          {(revealHistory || earlierId) && (
            <button
              type="button"
              className={button + ' ml-auto text-[var(--muted-foreground)]'}
              onClick={revealHistory ?? (() => inspect(earlierId))}
            >
              <ArrowUp size={14} />
              加载历史记录
            </button>
          )}
          {current && !main && !closed && (
            <>
              <button className={button + ' ml-auto'} {...control('merge')}>
                <GitMerge size={14} />
                结束并合并
              </button>
              <button className={button} {...control('abandon')}>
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
        <div className="relative flex min-h-0 min-w-0 flex-1">
          {panel && drawer && (
            <div
              aria-hidden="true"
              data-topic-backdrop=""
              className="absolute inset-0 z-30 bg-[var(--overlay)]"
              onClick={collapse}
            />
          )}
          {panel && (
            <aside
              id={panelId}
              ref={sidebar}
              tabIndex={-1}
              onKeyDown={dismiss}
              aria-label={labels[panel]}
              className={
                'flex min-h-0 min-w-0 shrink-0 flex-col overflow-y-auto overscroll-contain border-r border-[var(--border)] bg-[var(--background)] text-[13px] outline-none [overflow-wrap:anywhere] ' +
                (drawer
                  ? 'absolute inset-y-0 left-0 z-40 w-[368px] max-w-[90%] shadow-xl'
                  : 'w-[clamp(308px,31%,396px)]')
              }
            >
              <div className="sticky top-0 z-10 flex w-full shrink-0 items-center gap-1 bg-[var(--background)] px-4 pb-2 pt-3">
                <h2 className="mr-auto font-semibold">{labels[panel]}</h2>
                {graph && (
                  <button
                    className={button}
                    onClick={() => display(panel === 'graph' ? 'archive' : 'graph')}
                  >
                    {panel === 'graph' ? '查看归档' : '全部话题'}
                  </button>
                )}
                {panel === 'history' && (stamp !== count || streaming) && (
                  <span className="mr-2 text-xs text-[var(--muted-foreground)]" role="status">
                    对话有更新
                  </span>
                )}
                <button
                  type="button"
                  className={button + ' text-[var(--muted-foreground)]'}
                  disabled={busy}
                  onClick={collapse}
                  aria-label="收起侧栏"
                >
                  <ChevronsLeft size={16} />
                </button>
              </div>
              {error && (
                <p role="alert" className="px-4 pb-3 text-[var(--destructive)]">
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
                      revealHistory?.()
                      refresh(n => n + 1)
                      display('')
                    })
                  }
                />
              )}
              {planVisited && !closed && (
                <div className="px-4 pb-4" hidden={panel !== 'plan'}>
                  <ConversationSchedules
                    embedded
                    sessionId={sid}
                    projectId={projectId}
                    draft={planDraft}
                    onClose={collapse}
                  />
                </div>
              )}
              {form && (
                <form
                  key={panel}
                  className="flex w-full flex-col gap-3 px-4 pb-5 pt-1 leading-relaxed"
                  onSubmit={e => {
                    e.preventDefault()
                    void act(commit)
                  }}
                >
                  {panel === 'fork' && (
                    <>
                      {quote && (
                        <blockquote className="max-h-40 overflow-auto whitespace-pre-wrap border-l-2 border-[var(--border)] pl-3 text-[var(--muted-foreground)]">
                          {quote}
                        </blockquote>
                      )}
                      <label className="flex flex-col gap-1.5">
                        话题名称
                        <input
                          autoFocus
                          required
                          className={field}
                          maxLength={100}
                          placeholder="给讨论起个名字"
                          value={title}
                          onChange={e => setTitle(e.target.value)}
                        />
                      </label>
                      <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
                        {thread
                          ? '分支会沿用这次侧聊的上下文。侧聊原文保留。'
                          : '分支会带入截至分出位置的近期对话。'}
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
                        className={button + ' border border-[var(--border)]'}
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
                  <button
                    type="submit"
                    className={primary + ' min-h-9'}
                    disabled={
                      busy || (panel === 'merge' && streaming) || (panel === 'abandon' && streaming)
                    }
                  >
                    {labels[panel]}
                  </button>
                </form>
              )}
            </aside>
          )}
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" inert={isOpen && drawer}>
            {records
              .filter(r => !r.merged_at)
              .map(item => (
                <MergeRecord key={item.session_id} item={item} />
              ))}
            {children}
          </div>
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
  function jump(id: string, mid: number | null, text: string) {
    const style =
      'text-left text-[var(--muted-foreground)] underline-offset-2 hover:text-[var(--foreground)] hover:underline'
    return id === sid ? (
      <button type="button" className={style} onClick={() => inspect(mid ?? undefined)}>
        {text}
      </button>
    ) : (
      <Link className={style} href={'/chat/' + id + (mid ? '?message=' + mid : '')}>
        {text}
      </Link>
    )
  }
  return (
    <>
      <div className="shrink-0 px-4 pb-3">
        <input
          className={field + ' w-full'}
          aria-label="查找话题或已合并的结论"
          placeholder="查找话题或已合并的结论"
          value={filter}
          onChange={e => setFilter(e.target.value)}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-6">
        {!rows.length && (
          <p className="p-2 text-[var(--muted-foreground)]">
            {archive && !filter ? '还没有已结束的话题。' : '没有匹配的话题。'}
          </p>
        )}
        <ul>
          {rows.map(t => {
            const from = topics.lines.find(p => p.session_id === t.source)
            const here = t.session_id === sid
            const color =
              t.state === 'abandoned'
                ? 'var(--muted-foreground)'
                : t.state === 'merged'
                  ? '#0d9488'
                  : 'var(--primary)'
            const origin =
              '分自「' +
              (from?.title ?? '侧聊') +
              '」' +
              (t.start_pos ? '第 ' + t.start_pos + ' 条' : '')
            return (
              <li
                key={t.session_id}
                className={
                  'relative flex items-start gap-1.5 rounded-lg px-2 py-2.5 before:absolute before:inset-y-0 before:left-[13px] before:w-px before:bg-[var(--border)] first:before:top-5 last:before:bottom-[calc(100%-20px)] ' +
                  (here ? 'bg-[color-mix(in_srgb,var(--primary)_7%,transparent)]' : '')
                }
              >
                <svg width="27" height="22" aria-hidden="true" className="relative shrink-0">
                  {t.source && (
                    <path
                      d={
                        t.state === 'merged'
                          ? 'M5.5 0 C5.5 7 21 1 21 10 S5.5 14 5.5 21'
                          : 'M5.5 0 C5.5 7 21 1 21 10'
                      }
                      stroke={color}
                      strokeWidth={1.25}
                      fill="none"
                    />
                  )}
                  <circle
                    cx={t.source ? 21 : 5.5}
                    cy="10"
                    r={here ? 4 : 3}
                    fill={here ? 'var(--background)' : color}
                    stroke={color}
                    strokeWidth="1.5"
                  />
                </svg>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-1.5">
                    <Link
                      aria-current={here ? 'page' : undefined}
                      className="min-w-0 flex-1 font-medium leading-5 hover:underline"
                      href={'/chat/' + t.session_id}
                    >
                      {t.title}
                    </Link>
                    {(here || t.source) && (
                      <span className="shrink-0 text-[11px] text-[var(--muted-foreground)]">
                        {here
                          ? '当前'
                          : t.state === 'merged'
                            ? '已合并'
                            : t.state === 'abandoned'
                              ? '已放弃'
                              : '进行中'}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-col items-start gap-0.5 text-[11.5px] leading-[1.6] text-[var(--muted-foreground)]">
                    <span>{when(t.created_at)}</span>
                    {t.source && (from ? jump(t.source, t.anchor, origin) : <span>{origin}</span>)}
                    {t.closed && (
                      <span>
                        {when(t.closed)} {t.state === 'merged' ? '并入主线' : '放弃'}
                        {t.merged_at && (
                          <>
                            　
                            {jump(
                              topics.main,
                              t.merged_at,
                              t.end_pos ? '第 ' + t.end_pos + ' 条' : '合并位置'
                            )}
                          </>
                        )}
                      </span>
                    )}
                  </div>
                  {t.state === 'merged' && <MergeRecord item={t} compact />}
                </div>
              </li>
            )
          })}
        </ul>
        {!archive && threads.length > 0 && (
          <div className="mt-4 border-t border-[var(--border)] px-2 pt-3">
            <h3 className="mb-1 text-xs font-medium text-[var(--muted-foreground)]">
              从侧聊建立分支
            </h3>
            {threads.map(t => (
              <button
                className={button + ' w-full !justify-start text-left'}
                key={t.session_id}
                onClick={() => promote(t)}
              >
                <GitBranch className="shrink-0" size={13} />
                <span className="min-w-0">{t.title}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </>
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
  // Measure the rows leading to a search result before scrolling to it.
  // Offscreen height estimates can move the match outside the narrow column.
  const hitIndex = items.findIndex(row => row.id === hit)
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
        className="flex w-full shrink-0 flex-col gap-2 px-4 pb-2"
        onSubmit={e => {
          e.preventDefault()
          search()
        }}
      >
        <input
          className={field + ' w-full'}
          aria-label="查找历史原文"
          maxLength={200}
          placeholder="查找历史原文"
          value={q}
          onChange={e => setQ(e.target.value)}
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            aria-label="起始日期"
            className={field + ' flex-1 basis-32'}
            type="date"
            value={date}
            onChange={e => setDate(e.target.value)}
          />
          <button disabled={waiting} className={primary}>
            <Search size={13} />
            定位
          </button>
          {q && hit && (
            <button disabled={waiting} type="button" className={button} onClick={() => search(hit)}>
              下一处
            </button>
          )}
        </div>
      </form>
      <p
        role="status"
        className="shrink-0 px-4 pb-2 text-xs leading-relaxed text-[var(--muted-foreground)]"
      >
        {error ||
          (waiting
            ? '正在读取…'
            : closed
              ? '已结束的话题保留原文。'
              : '回看期间发言，仍会接续最新对话。')}
      </p>
      <div
        ref={root}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        onScroll={e => {
          const box = e.currentTarget
          if (box.scrollTop < 220 && edges.older) move(true)
          else if (edges.newer && box.scrollHeight - box.scrollTop - box.clientHeight < 220)
            move(false)
        }}
      >
        <div className="px-2.5 pb-6">
          {edges.older && (
            <button className={button} onClick={() => move(true)}>
              <ArrowUp size={14} />
              更早
            </button>
          )}
          {items.map((i, index) => (
            <article
              key={i.id}
              data-history={i.id}
              className={
                'my-1.5 min-w-0 rounded-lg px-2.5 py-2 ' +
                (index > hitIndex
                  ? '[content-visibility:auto] [contain-intrinsic-size:auto_160px] '
                  : '') +
                (i.id === hit
                  ? 'ring-2 ring-teal-500'
                  : i.role === 'user'
                    ? 'bg-[var(--muted)]'
                    : '')
              }
            >
              <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-[var(--muted-foreground)]">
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
              <div className="min-w-0 overflow-x-auto">
                <MarkdownRenderer
                  content={i.content}
                  variant="compact"
                  allowHtml={false}
                  enableImages={false}
                  enableMermaid={false}
                />
              </div>
              {i.truncated && (
                <button className={button} onClick={() => void expand(i.id)}>
                  展开原文
                </button>
              )}
              <TopicMarker id={i.id} inHistory />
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
