'use client'

import { useEffect, useState, useRef, useCallback, useMemo, type ReactNode } from 'react'
import {
  Sailboat,
  AudioLines,
  Plus,
  ChevronRight,
  Download,
  RefreshCw,
  ArrowLeft,
  Trash2,
  FileText,
  X,
  MonitorPlay,
  Video,
  Search,
  Sparkles,
  BookOpen,
  PanelLeft,
  MessagesSquare,
  LoaderCircle,
  Upload,
  BookmarkCheck,
} from 'lucide-react'
import { formatMediaTime as clock } from '@/lib/reading-media-time'
import Player from './Player'
import CaptionAlignment, { previewLesson, type Preview } from './CaptionAlignment'
import Dialogue from './Dialogue'
import {
  api,
  url,
  labels,
  bytes,
  mediaSize,
  type Remote,
  type Course,
  type Detail,
  type Lecture,
  type Kind,
  type Video as Stream,
  type Hit,
} from './library'
import s from './Yanhe.module.css'

const streams: Stream[] = ['screen', 'camera']
const errorText = (e: unknown) => (e instanceof Error ? e.message : '操作未完成。')
const friendly = (l: Lecture) =>
  [l.no_class ? '未上课' : l.studied ? '已学完' : '', l.date.slice(0, 16), l.title]
    .filter(Boolean)
    .join('　')
function Panel({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = ref.current
    node?.showModal()
    return () => node?.close()
  }, [])
  return (
    <dialog ref={ref} className={s.modal} onCancel={close}>
      <div className={s.line}>
        <h2>{title}</h2>
        <button aria-label="关闭" onClick={close}>
          <X size={17} />
        </button>
      </div>
      {children}
    </dialog>
  )
}
function FileButton({
  children,
  accept,
  send,
}: {
  children: ReactNode
  accept: string
  send: (f: File) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <button onClick={() => input.current?.click()}>
        <Upload size={14} />
        {children}
      </button>
      <input
        ref={input}
        hidden
        type="file"
        accept={accept}
        onChange={e => {
          const f = e.target.files?.[0]
          if (f) send(f)
          e.target.value = ''
        }}
      />
    </>
  )
}
function Status({ lecture: l }: { lecture: Lecture }) {
  if (l.job?.state === 'running')
    return (
      <span role="status" className={s.running}>
        {labels[l.job.kind]} · {l.job.progress}%
      </span>
    )
  return (
    <span className={s.meta}>
      {[
        l.topics ? l.topics + ' 个主题' : l.lines ? '已有字幕' : '',
        l.media.screen ? '屏幕' : '',
        l.media.camera ? '教室' : '',
        l.position ? '看到 ' + clock(l.position) : '',
      ]
        .filter(Boolean)
        .join(' · ') || '未下载'}
    </span>
  )
}
function ImportCourse({
  create,
  close,
  busy,
  err,
}: {
  create: (item: Partial<Remote>) => void
  close: () => void
  busy: boolean
  err: string
}) {
  const [local, setLocal] = useState(false),
    [q, setQ] = useState(''),
    [rows, setRows] = useState<Remote[]>([]),
    [message, setMessage] = useState(''),
    [version, setVersion] = useState(0)
  useEffect(() => {
    let active = true
    if (local) return
    async function load() {
      setMessage('正在连接 AutoSlides…')
      const status = await api<{ signed_in: boolean; message: string }>('/status')
      if (!active) return
      if (!status.signed_in) {
        setMessage(status.message)
        return
      }
      const list = await api<Remote[]>('/available')
      if (active) {
        setRows(list)
        setMessage(list.length ? '' : '当前账号没有可导入的课程。')
      }
    }
    load().catch(e => {
      if (active) setMessage(errorText(e))
    })
    return () => {
      active = false
    }
  }, [local, version])
  return (
    <Panel title="添加课程" close={close}>
      <div className={s.tabs}>
        {['延河 2.0', '本地课程'].map((label, i) => (
          <button
            key={label}
            aria-pressed={local === !!i}
            onClick={() => {
              setQ('')
              setLocal(!!i)
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className={s.row}>
        <input
          autoFocus
          placeholder={local ? '填写课程名称' : '搜索课程或教师'}
          value={q}
          onChange={e => setQ(e.target.value)}
          maxLength={200}
        />
        {local ? (
          <button
            disabled={!q.trim() || busy}
            className={s.primary}
            onClick={() => create({ title: q.trim() })}
          >
            创建
          </button>
        ) : (
          <button aria-label="刷新课程" onClick={() => setVersion(v => v + 1)}>
            <RefreshCw size={15} />
          </button>
        )}
      </div>
      {local ? (
        <p>创建后可以自行导入录像、字幕和课件。</p>
      ) : message ? (
        <p role="status">{message}</p>
      ) : (
        <div className={s.options}>
          {rows
            .filter(item =>
              [item.title, item.teacher, item.term]
                .join(' ')
                .toLowerCase()
                .includes(q.trim().toLowerCase())
            )
            .map(item => (
              <button key={item.id} disabled={busy} onClick={() => create(item)}>
                <span>
                  {item.title}
                  <small>{[item.teacher, item.term].filter(Boolean).join(' · ')}</small>
                </span>
                <Plus size={16} />
              </button>
            ))}
        </div>
      )}
      {busy && <p>正在同步课次…</p>}
      {err && <p role="alert">{err}</p>}
    </Panel>
  )
}

export default function Yanhe() {
  const [courses, setCourses] = useState<Course[]>([]),
    [ready, setReady] = useState(false)
  const [cid, setCid] = useState(''),
    [lid, setLid] = useState(''),
    [data, setData] = useState<Detail>()
  const [panel, setPanel] = useState(''),
    [name, setName] = useState(''),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState('')
  const [tab, setTab] = useState('回放'),
    [query, setQuery] = useState(''),
    [hits, setHits] = useState<Hit[]>([])
  const [left, setLeft] = useState(true),
    [chat, setChat] = useState(true),
    [outline, setOutline] = useState(true)
  const [audio, setAudio] = useState(false),
    [frames, setFrames] = useState(false),
    [selected, setSelected] = useState<string[]>([])
  const [target, setTarget] = useState<{ seconds: number; seq: number }>()
  const tick = useRef(0),
    time = useRef(0),
    listRev = useRef(0),
    detailRev = useRef(0)
  const course = courses.find(c => c.id === cid),
    lecture = course?.lectures.find(l => l.id === lid)
  const [aligning, setAligning] = useState(false)
  const [audioSource, setAudioSource] = useState<Stream>('screen')
  const [draft, setDraft] = useState<Preview>()
  const lesson = data?.id === lid ? data : undefined
  const preview =
    aligning && draft && draft.id === lid && draft.revision === lesson?.revision ? draft : undefined
  const current = useMemo(
    () => (lesson && preview ? previewLesson(lesson, preview) : lesson),
    [lesson, preview]
  )
  const activeJob = courses.some(c => c.lectures.some(l => l.job?.state === 'running'))
  const working = lecture?.job?.state === 'running'
  const coursePath = '/courses/' + cid,
    path = '/lectures/' + lid
  const reload = useCallback(async () => {
    const seq = ++listRev.current
    const next = await api<Course[]>('')
    if (listRev.current === seq) {
      setCourses(next)
      setReady(true)
    }
  }, [])
  const loadDetail = useCallback(async (id: string) => {
    const seq = ++detailRev.current
    const next = await api<Detail>('/lectures/' + id)
    if (seq === detailRev.current) setData(next)
  }, [])
  const active = useRef(lid)
  useEffect(() => {
    active.current = lid
    detailRev.current++
    if (lid) loadDetail(lid).catch(e => setErr(errorText(e)))
  }, [lid, loadDetail])
  useEffect(() => {
    reload().catch(e => setErr(errorText(e)))
    if (new URLSearchParams(window.location.search).get('create') === '1') setPanel('course')
  }, [reload])
  const openedLink = useRef(false)
  const subtitleLink = useRef<{ id: string; seconds: number } | null>(null)
  useEffect(() => {
    if (!ready || openedLink.current) return
    openedLink.current = true
    const params = new URLSearchParams(window.location.search)
    const courseId = params.get('course')
    if (!courseId) return
    const book = courses.find(c => c.id === courseId)
    if (!book) return setErr('关联的延河之舟课程已不可用。')
    setCid(book.id)
    const lectureId = params.get('lecture')
    if (!lectureId) return
    const item = book.lectures.find(l => l.id === lectureId)
    if (!item) return setErr('该课次已不可用。')
    setLid(item.id)
    const at = Number(params.get('t') ?? NaN)
    time.current = item.position
    if (Number.isFinite(at) && at >= 0) {
      if (params.get('clock') === 'subtitle') {
        subtitleLink.current = { id: item.id, seconds: at }
        return
      }
      time.current = at
      setTarget({ seconds: at, seq: ++tick.current })
    }
  }, [courses, ready])
  useEffect(() => {
    const link = subtitleLink.current
    if (!link || !lesson || lesson.id !== link.id) return
    subtitleLink.current = null
    const clock = lesson.timing?.applied
    const seconds = Math.max(0, link.seconds * (clock?.scale ?? 1) + (clock?.offset ?? 0))
    time.current = seconds
    setTarget({ seconds, seq: ++tick.current })
  }, [lesson])
  useEffect(() => {
    if (!activeJob) return
    const id = window.setInterval(() => reload().catch(e => setErr(errorText(e))), 2500)
    return () => window.clearInterval(id)
  }, [activeJob, reload])
  const done = lecture?.job?.state === 'done' ? lecture.job.updated : 0
  useEffect(() => {
    if (lid && done) loadDetail(lid).catch(e => setErr(errorText(e)))
  }, [lid, done, loadDetail])
  function switchCourse(id: string) {
    setCid(id)
    setLid('')
    setData(undefined)
    setTab('回放')
    setQuery('')
    setErr('')
    setSelected([])
    setPanel('')
  }
  function open(id: string, seconds?: number) {
    if (lid !== id) {
      setAligning(false)
      setDraft(undefined)
      setData(undefined)
      setLid(id)
      setOutline(true)
    }
    time.current = seconds ?? course?.lectures.find(l => l.id === id)?.position ?? 0
    setTarget(seconds == null ? undefined : { seconds, seq: ++tick.current })
    setErr('')
    setPanel('')
  }
  async function act(fn: () => Promise<unknown>, close = true) {
    if (busy) return
    setBusy(true)
    setErr('')
    try {
      await fn()
      if (close) setPanel('')
      await reload()
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  function modal(key: string) {
    setErr('')
    setName('')
    setPanel(key)
  }
  const close = () => {
    if (!busy) modal('')
  }
  const create = (item: Partial<Remote>) =>
    act(async () => {
      const c = await api<{ id: string }>('/courses', { ...item, origin: item.id })
      switchCourse(c.id)
    })
  async function refreshLesson(id: string) {
    if (active.current === id) await loadDetail(id)
    await reload()
  }
  function start(kind: Kind) {
    if (
      kind === 'subtitles' &&
      lecture?.lines &&
      !window.confirm('不同的字幕将替换原文并清空旧大纲，书签和对话保留。继续吗？')
    )
      return
    void act(() => api(path + '/job', { kind, use_audio: audio, use_frames: frames }))
  }
  function showAlignment(show: boolean) {
    setDraft(undefined)
    setAligning(show)
  }
  function saveTiming(action: Preview['action'] | 'discard', delta: number) {
    if (!lesson) return
    void act(async () => {
      await api(path + '/timing', { action, delta, revision: lesson.revision })
      if (active.current === lid) {
        setDraft(undefined)
        await loadDetail(lid)
      }
    })
  }
  function send(file: File, kind?: Kind) {
    if (
      kind === 'subtitles' &&
      lecture?.lines &&
      !window.confirm('不同的字幕将替换原文并清空旧大纲，书签和对话保留。继续吗？')
    )
      return
    const form = new FormData()
    form.append('file', file)
    void act(async () => {
      await api(kind ? path + '/upload/' + kind : coursePath + '/materials', form)
      if (kind && active.current === lid) await loadDetail(lid)
    }, false)
  }
  const removeVideos = (rows: Lecture[], kind?: Stream) => {
    const pairs = rows.flatMap(l =>
      streams.filter(k => l.media[k] && (!kind || k === kind)).map(k => ({ l, k }))
    )
    if (
      !pairs.length ||
      !window.confirm(
        '移除 ' +
          pairs.length +
          ' 路录像？只删除由 DT 托管的视频，外部录像仅解除关联。字幕、大纲、进度、对话和书签保留。再次下载取决于平台可用性。'
      )
    )
      return
    void act(async () => {
      try {
        for (const { l, k } of pairs)
          await api('/lectures/' + l.id + '/video/' + k, undefined, 'DELETE')
      } finally {
        setSelected([])
        if (lid && active.current === lid) await loadDetail(lid)
        await reload()
      }
    }, false)
  }
  useEffect(() => {
    if (!query.trim() || !cid) {
      setHits([])
      return
    }
    let stopped = false
    const timeout = setTimeout(
      () =>
        api<Hit[]>('/courses/' + cid + '/search?q=' + encodeURIComponent(query.trim()))
          .then(r => {
            if (!stopped) setHits(r)
          })
          .catch(e => {
            if (!stopped) setErr(errorText(e))
          }),
      280
    )
    return () => {
      stopped = true
      clearTimeout(timeout)
    }
  }, [cid, query])
  const lessons = course?.lectures.filter(l => !l.no_class) ?? []
  const attendance = (l: Lecture) => (
    <select
      className={s.attendance}
      aria-label={`学习状态 · ${l.title} ${l.date}`}
      disabled={busy}
      value={l.no_class ? 'no_class' : l.studied ? 'studied' : 'unmarked'}
      data-studied={!!l.studied}
      onChange={e => {
        const status = e.target.value
        void act(() => api('/lectures/' + l.id + '/status', { status }), false)
      }}
    >
      <option value="unmarked">未标记</option>
      <option value="studied">已学完</option>
      <option value="no_class">未上课</option>
    </select>
  )
  const chooser = (
    <div className={s.options}>
      {course?.lectures.map((l, i) => (
        <div key={l.id} className={s.lectureRow} data-skipped={l.no_class}>
          <button aria-current={l.id === lid} onClick={() => open(l.id)}>
            <span>
              <small>
                第 {i + 1} 讲　{l.date.slice(0, 16)}
              </small>
              {l.title}
              <Status lecture={l} />
            </span>
          </button>
          {attendance(l)}
        </div>
      ))}
    </div>
  )
  const searching = (
    <>
      <div className={s.row}>
        <Search size={16} />
        <input
          aria-label="搜索本课"
          maxLength={200}
          value={query}
          placeholder="查找字幕、大纲、资料和书签"
          onChange={e => setQuery(e.target.value)}
        />
      </div>
      {query.trim() && (
        <div className={s.options}>
          {hits.map((h, i) => (
            <button
              disabled={!h.lecture}
              key={i}
              onClick={() => h.lecture && open(h.lecture, h.start)}
            >
              <span>
                <small>
                  {h.title} · {h.kind} {h.lecture ? clock(h.start) : ''}
                </small>
                {h.text}
              </span>
            </button>
          ))}
          {!hits.length && <p>未找到相关记录。</p>}
        </div>
      )}
    </>
  )
  const reader = course && lecture && (
    <>
      <div className={s.bar}>
        <button
          onClick={() => {
            setLid('')
            setData(undefined)
            setQuery('')
            void reload()
          }}
        >
          <ArrowLeft size={15} />
          {course.title}
        </button>
        <strong>{friendly(lecture)}</strong>
        <div className={s.row}>
          {attendance(lecture)}
          <button aria-label="显示或隐藏大纲" aria-pressed={left} onClick={() => setLeft(v => !v)}>
            <PanelLeft size={16} />
          </button>
          <button onClick={() => modal('files')}>
            <Download size={15} />
            录像与字幕
          </button>
          <button
            disabled={!current?.cues.length}
            aria-pressed={aligning}
            onClick={() => showAlignment(!aligning)}
          >
            <AudioLines size={15} />
            字幕对齐{lesson?.timing?.proposal && !aligning ? ' · 待确认' : ''}
          </button>
          <button
            disabled={working || !lecture.lines || !!preview}
            onClick={() => modal('rebuild')}
          >
            <Sparkles size={15} />
            重建
          </button>
          <button
            aria-pressed={chat && !aligning}
            onClick={() => {
              if (aligning) {
                showAlignment(false)
                setChat(true)
              } else setChat(v => !v)
            }}
          >
            <MessagesSquare size={16} />
            导师
          </button>
        </div>
      </div>
      {working && (
        <div className={s.notice}>
          <Status lecture={lecture} />
          　可以离开本页，任务将在服务运行期间继续。
        </div>
      )}
      {lecture.job?.state === 'failed' && (
        <div role="alert" className={s.notice}>
          {lecture.job.error}
        </div>
      )}
      {current?.warnings.length ? (
        <details className={s.notice}>
          <summary>重建时有 {current.warnings.length} 处需要留意</summary>
          {current.warnings.map((w, i) => (
            <p key={i}>{w}</p>
          ))}
        </details>
      ) : null}
      {!current ? (
        <p>正在读取课次…</p>
      ) : (
        <div
          className={s.studio}
          style={
            {
              '--rail': left ? 'minmax(190px, 18%)' : '[no-rail]',
              '--chat': chat || aligning ? 'minmax(300px, 27%)' : '[no-chat]',
            } as React.CSSProperties
          }
        >
          {left && (
            <aside className={s.outline}>
              <div className={s.tabs}>
                <button aria-pressed={outline} onClick={() => setOutline(true)}>
                  课堂大纲
                </button>
                <button aria-pressed={!outline} onClick={() => setOutline(false)}>
                  全部课次
                </button>
              </div>
              {outline ? (
                <>
                  {current.chapters.length ? (
                    current.chapters.map((c, i) => (
                      <section key={i}>
                        <button onClick={() => open(lid, c.start)}>
                          <time>{clock(c.start)}</time>
                          <strong>{c.title}</strong>
                        </button>
                        {c.summary && <p>{c.summary}</p>}
                        {c.children?.map((v, j) => (
                          <button key={j} className={s.sub} onClick={() => open(lid, v.start)}>
                            <time>{clock(v.start)}</time>
                            {v.title}
                          </button>
                        ))}
                      </section>
                    ))
                  ) : (
                    <p>
                      {lecture.lines
                        ? '点击「重建」整理课堂主题。'
                        : '先从「录像与字幕」获取字幕。'}
                    </p>
                  )}
                </>
              ) : (
                chooser
              )}
            </aside>
          )}
          <div className={s.stage}>
            {!lecture.media.camera && !lecture.media.screen && (
              <button className={s.primary} onClick={() => modal('files')}>
                <Download size={16} />
                下载或导入录像
              </button>
            )}
            <Player
              key={lid}
              sessionId={lid}
              screenUrl={lecture.media.screen ? url(path + '/video/screen') : undefined}
              cameraUrl={lecture.media.camera ? url(path + '/video/camera') : undefined}
              initialTime={current.position}
              initialDuration={lecture.duration}
              seekTo={target}
              cues={current.cues}
              chapters={current.chapters}
              bookmarks={current.bookmarks}
              onAudioSource={setAudioSource}
              onTime={v => {
                time.current = v
              }}
              onProgress={(seconds, duration) => {
                void api(path + '/progress', { seconds, duration }).catch(e => setErr(errorText(e)))
              }}
              onBookmark={async b => {
                await api(path + '/bookmarks', b)
                await refreshLesson(lid)
              }}
              onDeleteBookmark={async id => {
                await api(path + '/bookmarks/' + id, undefined, 'DELETE')
                await refreshLesson(lid)
              }}
            />
          </div>
          {aligning && lesson && (
            <aside className={s.chat} aria-label="字幕对齐设置">
              <CaptionAlignment
                key={lid + ':' + lesson.revision}
                lesson={lesson}
                shown={current}
                source={lecture.media[audioSource] ? audioSource : undefined}
                preview={preview}
                busy={working || busy}
                setPreview={setDraft}
                analyze={(source, speech) => {
                  setDraft(undefined)
                  void act(() => api(path + '/job', { kind: 'align', source, use_audio: speech }))
                }}
                save={saveTiming}
                seek={at => open(lid, at)}
                close={() => showAlignment(false)}
              />
            </aside>
          )}
          {chat && (
            <aside className={s.chat} style={aligning ? { display: 'none' } : undefined}>
              <Dialogue
                sessionId={lid}
                turns={current.turns}
                getTime={() => time.current}
                onSeek={open}
                onAsk={async (question, seconds, use_frames) => {
                  await api(path + '/ask', { question, seconds, use_frames })
                  await refreshLesson(lid)
                }}
              />
            </aside>
          )}
        </div>
      )}
    </>
  )
  const folder = course && !lecture && (
    <>
      <header className={s.header}>
        <button onClick={() => switchCourse('')}>
          <ArrowLeft size={16} />
          全部课程
        </button>
        <div className={s.line}>
          <div>
            <h1>{course.title}</h1>
            <p>
              {[course.teacher, course.term, lessons.length + ' 节回放']
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <div className={s.row}>
            <a href={url(coursePath + '/export')} download>
              <Download size={14} />
              导出课堂记录
            </a>
            {course.origin && (
              <button disabled={busy} onClick={() => act(() => api(coursePath + '/sync', {}))}>
                <RefreshCw size={15} />
                同步课次
              </button>
            )}
            <button onClick={() => modal('local')} className={s.primary}>
              <Plus size={15} />
              本地回放
            </button>
          </div>
        </div>
      </header>
      <div className={s.tabs}>
        {['回放', '课程资料', '全部书签', '存储管理', '检索'].map(v => (
          <button key={v} onClick={() => setTab(v)} aria-pressed={tab === v}>
            {v}
          </button>
        ))}
      </div>
      {tab === '回放' &&
        (!course.lectures.length ? (
          <p>暂无回放，可以添加本地录像或稍后重新同步。</p>
        ) : (
          <div className={s.list}>
            {course.lectures.map((l, i) => (
              <div key={l.id} className={s.lectureRow} data-skipped={l.no_class}>
                <button onClick={() => open(l.id)}>
                  <span className={s.no}>{String(i + 1).padStart(2, '0')}</span>
                  <span className={s.info}>
                    <strong>{l.title}</strong>
                    <small>{l.date.slice(0, 16) || '本地回放'}</small>
                  </span>
                  <Status lecture={l} />
                  <ChevronRight size={17} />
                </button>
                {attendance(l)}
              </div>
            ))}
          </div>
        ))}
      {tab === '课程资料' && (
        <>
          <div className={s.line}>
            <p>上传课件或教材，供重建和导师按需查阅。文本提取失败时仍可下载原件。</p>
            <FileButton accept=".pdf,.ppt,.pptx,.txt,.md,.docx" send={f => send(f)}>
              添加资料
            </FileButton>
          </div>
          {course.materials.map(m => (
            <div key={m.id} className={s.file}>
              <FileText size={16} />
              <a href={url('/materials/' + m.id)} download>
                {m.name}
              </a>
              <small>
                {bytes(m.size)} · {m.pages ? m.pages + ' 页或段' : '仅保存原件'}
              </small>
              <button
                aria-label={'移除' + m.name}
                onClick={() => {
                  if (window.confirm('移除这份课程资料？'))
                    void act(() => api('/materials/' + m.id, undefined, 'DELETE'))
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
        </>
      )}
      {tab === '全部书签' && (
        <div className={s.options}>
          {!course.bookmarks.length && <p>观看时按 B 标记当前时刻，按两次 Shift + B 标记一段。</p>}
          {course.bookmarks.map(b => (
            <button key={b.id} onClick={() => open(b.lecture, b.start)}>
              <BookmarkCheck size={16} />
              <span className={s.info}>
                <small>
                  {course.lectures.find(l => l.id === b.lecture)?.title} · {clock(b.start)}
                  {b.end != null ? ' – ' + clock(b.end) : ''}　{b.tag}
                </small>
                {b.note || '返回课堂'}
              </span>
            </button>
          ))}
        </div>
      )}
      {tab === '存储管理' && (
        <>
          <div className={s.line}>
            <p>
              托管视频占用{' '}
              {bytes(
                course.lectures.reduce(
                  (n, l) =>
                    n + Object.values(l.media).reduce((a, m) => a + (m?.managed ? m.size : 0), 0),
                  0
                )
              )}
              。外部录像仅解除关联。
            </p>
            <button
              disabled={busy || !selected.length}
              onClick={() => removeVideos(course.lectures.filter(l => selected.includes(l.id)))}
            >
              <Trash2 size={16} />
              移除所选录像
            </button>
          </div>
          {course.lectures
            .filter(l => mediaSize(l) > 0)
            .map(l => (
              <label key={l.id} className={s.file}>
                <input
                  type="checkbox"
                  checked={selected.includes(l.id)}
                  onChange={e =>
                    setSelected(
                      e.target.checked ? [...selected, l.id] : selected.filter(id => id !== l.id)
                    )
                  }
                />
                {friendly(l)}
                <small>
                  {bytes(mediaSize(l))} ·{' '}
                  {Object.values(l.media).some(m => !m.managed) ? '含外部关联' : 'DT 托管'}
                </small>
              </label>
            ))}
        </>
      )}
      {tab === '检索' && searching}
    </>
  )
  return (
    <div className={s.root}>
      {err && !panel && (
        <div role="alert" className={s.notice}>
          {err}
          <button
            onClick={() => {
              setErr('')
              void (lid ? refreshLesson(lid) : reload()).catch(e => setErr(errorText(e)))
            }}
          >
            刷新
          </button>
        </div>
      )}
      {busy && !panel && (
        <span className={s.notice}>
          <LoaderCircle className="animate-spin" size={15} /> 正在处理…
        </span>
      )}
      {reader || (
        <main className={s.page}>
          {folder || (
            <>
              <div className={s.hero}>
                <div className={s.row}>
                  <Sailboat size={27} />
                  <h1>延河之舟</h1>
                </div>
                <button className={s.primary} onClick={() => modal('course')}>
                  <Plus size={16} />
                  添加课程
                </button>
              </div>
              {!ready ? (
                <p>正在读取课程…</p>
              ) : !courses.length ? (
                <div className={s.empty}>
                  <MonitorPlay size={38} strokeWidth={1.3} />
                  <h2>从一节课堂回放开始</h2>
                  <p>连接已登录的 AutoSlides，或导入本地视频和字幕。整理大纲后，随时向导师提问。</p>
                  <button onClick={() => modal('course')}>
                    选择课程 <ChevronRight size={15} />
                  </button>
                </div>
              ) : (
                <div className={s.grid}>
                  {courses.map(c => (
                    <button key={c.id} onClick={() => switchCourse(c.id)}>
                      <span className={s.line}>
                        <BookOpen size={21} />
                        <ChevronRight size={16} />
                      </span>
                      <strong>{c.title}</strong>
                      <span>
                        {[c.teacher, c.term].filter(Boolean).join(' · ') ||
                          (c.origin ? '延河 2.0' : '本地课程')}
                      </span>
                      <small>
                        {c.lectures.filter(l => !l.no_class).length} 节回放{'　'}
                        {c.lectures.filter(l => !l.no_class && l.topics).length} 节已重建　
                        {c.bookmarks.length} 条书签
                      </small>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </main>
      )}
      {panel === 'course' && <ImportCourse create={create} busy={busy} close={close} err={err} />}
      {panel === 'local' && (
        <Panel title="添加本地回放" close={close}>
          <input
            autoFocus
            placeholder="回放标题"
            value={name}
            maxLength={200}
            onChange={e => setName(e.target.value)}
          />
          <button
            className={s.primary}
            disabled={!name.trim() || busy}
            onClick={() =>
              act(async () => {
                const r = await api<{ id: string }>(coursePath + '/lectures', {
                  title: name.trim(),
                })
                open(r.id)
              })
            }
          >
            创建
          </button>
          {err && <p role="alert">{err}</p>}
        </Panel>
      )}
      {panel === 'files' && lecture && (
        <Panel title="录像与字幕" close={close}>
          <p>由 DT 发起的新下载将尽量移入课程托管。AutoSlides 已有文件仅作外部关联。</p>
          {([...streams, 'subtitles'] as const).map(k => {
            const m = k !== 'subtitles' ? lecture.media[k] : undefined
            return (
              <div key={k} className={s.file}>
                {k === 'subtitles' ? (
                  <FileText size={16} />
                ) : k === 'camera' ? (
                  <Video size={16} />
                ) : (
                  <MonitorPlay size={16} />
                )}
                <span className={s.info}>
                  {labels[k]}
                  <small>
                    {m
                      ? bytes(m.size) + ' · ' + (m.managed ? 'DT 托管' : '外部关联')
                      : k === 'subtitles' && lecture.lines
                        ? lecture.lines + ' 条'
                        : '未获取'}
                  </small>
                </span>
                {m && k !== 'subtitles' ? (
                  <button disabled={working || busy} onClick={() => removeVideos([lecture], k)}>
                    {m.managed ? '移除' : '解除关联'}
                  </button>
                ) : (
                  <>
                    {lecture.origin && (
                      <button disabled={working || busy} onClick={() => start(k)}>
                        <Download size={14} />
                        {k === 'subtitles' && lecture.lines ? '更新' : '下载'}
                      </button>
                    )}
                    {!working && !busy && (
                      <FileButton
                        accept={k === 'subtitles' ? '.srt,.vtt' : '.mp4,.m4v,.webm,.mov'}
                        send={f => send(f, k)}
                      >
                        导入
                      </FileButton>
                    )}
                  </>
                )}
              </div>
            )
          })}
          {busy && <p>文件传输中…</p>}
          {err && <p role="alert">{err}</p>}
          <small>只有单路录像时，可尝试另一种画面。更换字幕前请先导出需要保留的重建结果。</small>
        </Panel>
      )}
      {panel === 'rebuild' && lecture && (
        <Panel title="重建课堂回放" close={close}>
          <p>
            将字幕和相关课件文本交给后台任务模型，校正术语并划分课堂主题。新结果完成后才替换现有大纲，原始字幕始终保留。
          </p>
          {mediaSize(lecture) > 0 && (
            <>
              <label className={s.row}>
                <input type="checkbox" checked={audio} onChange={e => setAudio(e.target.checked)} />
                将疑难音频片段发送给已配置的语音识别模型
              </label>
              <label className={s.row}>
                <input
                  type="checkbox"
                  checked={frames}
                  onChange={e => setFrames(e.target.checked)}
                />
                将关键画面发送给视觉模型核对板书
              </label>
            </>
          )}
          <button className={s.primary} disabled={busy || working} onClick={() => start('rebuild')}>
            <Sparkles size={16} />
            开始重建
          </button>
          {err && <p role="alert">{err}</p>}
        </Panel>
      )}
    </div>
  )
}
