'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen, ChevronDown, Loader2, PlayCircle, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { api, type Course } from '@/components/yanhe/library'
import { catalogTranslate } from '@/hooks/useTopicSourceLibrary'
import type { LLMSelection } from '@/features/chat/model/protocol'
import type { MasteryTopic } from '@/lib/learning-api'
import { scopedUrl } from '@/lib/workspace-scope'

function useCopy() {
  const { t, i18n } = useTranslation()
  return catalogTranslate(t, !!i18n?.language?.startsWith('zh'))
}

export function ClassroomPicker({
  value,
  onChange,
}: {
  value: string
  onChange: (id: string) => void
}) {
  const tr = useCopy()
  const [courses, setCourses] = useState<Course[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void api<Course[]>('').then(
      list => {
        if (!active) return
        setCourses(list)
        if (!list.some(c => c.id === value)) onChange('')
      },
      e => {
        if (active) setError(e.message)
      }
    )
    return () => {
      active = false
    }
    // The course inventory is refreshed when returning from the materials step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  if (error)
    return (
      <p role="alert" className="text-sm text-red-600">
        {error}
      </p>
    )
  if (!courses) return <Loader2 size={17} className="animate-spin" />
  return (
    <section className="space-y-3 text-sm">
      <p className="leading-6 text-[var(--muted-foreground)]">
        {tr(
          '每次更新大纲时，按已学完的课次加入章节。下一步可选知识库资料供导师讲解和出题。',
          'Each studied lecture becomes a chapter when you update the outline. Choose teaching materials in the next step.'
        )}
      </p>
      {!courses.length && (
        <a href={scopedUrl('/learning/yanhe')} className="text-[var(--primary)]">
          {tr('请先在延河之舟添加课程', 'Add a course in Yanhe first')}
        </a>
      )}
      {courses.map(course => (
        <label
          key={course.id}
          className={
            'flex cursor-pointer items-center gap-3 rounded-xl border p-3 transition hover:bg-[var(--muted)] ' +
            (course.id === value
              ? 'border-[var(--primary)] bg-[var(--primary)]/5'
              : 'border-[var(--border)]')
          }
        >
          <input
            type="radio"
            name="classroom"
            checked={course.id === value}
            onChange={() => onChange(course.id)}
          />
          <span className="min-w-0 flex-1">
            <strong className="block truncate font-medium">{course.title}</strong>
            <span className="text-xs text-[var(--muted-foreground)]">
              {[course.teacher, course.term].filter(Boolean).join(' · ')}
            </span>
          </span>
          <span className="shrink-0 text-xs text-[var(--muted-foreground)]">
            {tr('已学完', 'Studied')} {course.lectures.filter(l => l.studied && !l.no_class).length}
          </span>
        </label>
      ))}
    </section>
  )
}

type Engine = 'tutor' | 'codex'
interface Status {
  pending: string[]
  revision: number
  job: {
    engine: Engine
    running: boolean
    total: number
    done: number
    errors: { lecture_id?: string; number?: number; message: string }[]
  }
}

export function classroomHref(topic: MasteryTopic, moduleId?: string, pointId?: string) {
  const info = topic.classroom
  if (!info) return ''
  const params = new URLSearchParams({ course: info.course_id })
  const chapter = moduleId && info.chapters[moduleId]
  if (chapter) {
    params.set('lecture', chapter.lecture_id)
    const time = pointId ? chapter.starts[pointId] : undefined
    if (time !== undefined) {
      params.set('clock', 'subtitle')
      params.set('t', String(time))
    }
  }
  return scopedUrl('/learning/yanhe?' + params)
}

export function ReplayLink({
  topic,
  moduleId,
  pointId,
  label,
}: {
  topic: MasteryTopic
  moduleId: string
  pointId?: string
  label: string
}) {
  const tr = useCopy()
  const chapter = topic.classroom?.chapters[moduleId]
  if (!chapter || (pointId && chapter.starts[pointId] === undefined)) return null
  const title = tr('打开回放', 'Open recording') + ' · ' + label
  return (
    <a
      aria-label={title}
      title={title}
      href={classroomHref(topic, moduleId, pointId)}
      className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-xs text-[var(--primary)] hover:bg-[var(--primary)]/10"
    >
      <PlayCircle size={14} />
      {!pointId && tr('回放', 'Play')}
    </a>
  )
}

export function ClassroomUpdate({
  topic,
  selection,
  onRefresh,
}: {
  topic: MasteryTopic
  selection?: LLMSelection | null
  onRefresh?: () => void
}) {
  const tr = useCopy()
  const path = '/classroom/' + encodeURIComponent(topic.path_id)
  const [state, setState] = useState<Status | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [frames, setFrames] = useState(false)
  const [busy, setBusy] = useState(false)
  const [choice, setChoice] = useState<Engine | null>(null)
  const currentRequest = useRef(0)
  const engine = choice ?? state?.job.engine ?? 'tutor'
  const running = state?.job.running ?? false

  const request = useCallback(
    async (body?: unknown) => {
      const token = ++currentRequest.current
      try {
        const result = await api<Status>(path, body)
        if (token !== currentRequest.current) return
        setState(result)
        setError('')
        if (result.revision > topic.path_revision) {
          window.dispatchEvent(new Event('mastery-topics-changed'))
          onRefresh?.()
        }
      } catch (e) {
        if (token === currentRequest.current && e instanceof Error) setError(e.message)
      }
    },
    [path, topic.path_revision, onRefresh]
  )

  useEffect(() => {
    if (busy) return
    const refresh = () => void request()
    if (!error) refresh()
    window.addEventListener('focus', refresh)
    const timer = running ? window.setInterval(refresh, 3000) : null
    return () => {
      if (timer) window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [request, running, busy, error])

  useEffect(
    () => () => {
      ++currentRequest.current
    },
    [path]
  )

  const start = async (lecture?: string) => {
    if (busy || running) return
    setBusy(true)
    try {
      await request({ engine, use_frames: frames, lecture_id: lecture, llm_selection: selection })
    } finally {
      setBusy(false)
    }
  }
  const pending = state?.pending ?? []
  const errors =
    state?.job.errors.filter(e => !e.lecture_id || pending.includes(e.lecture_id)) ?? []
  const count = running ? String(state?.job.done) + '/' + state?.job.total : pending.length

  return (
    <div className="my-2 w-full min-w-0 text-left text-xs">
      <button
        type="button"
        aria-expanded={open}
        className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-2 text-[var(--primary)] hover:bg-[var(--muted)]"
        onClick={() => {
          setOpen(!open)
          if (!open && !busy) void request()
        }}
      >
        {running || busy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
        {running ? tr('正在更新', 'Updating') : tr('更新大纲', 'Update outline')}
        {state && <span className="tabular-nums">· {count}</span>}
        <ChevronDown size={13} />
      </button>
      {open && (
        <div className="mt-2 max-w-md space-y-2.5 rounded-lg border border-[var(--border)] bg-[var(--background)] p-3">
          <a
            href={classroomHref(topic)}
            className="inline-flex items-center gap-1 text-[var(--primary)]"
          >
            <BookOpen size={14} />
            {tr('在延河之舟查看课次', 'View lectures in Yanhe')}
          </a>
          <div className="flex gap-1 rounded-lg bg-[var(--muted)] p-1">
            {(['tutor', 'codex'] as const).map(id => (
              <button
                key={id}
                type="button"
                disabled={running || busy}
                aria-pressed={engine === id}
                onClick={() => setChoice(id)}
                className="flex-1 rounded-md px-1 py-1.5 aria-pressed:bg-[var(--card)] aria-pressed:shadow-sm"
              >
                {id === 'tutor' ? tr('DT 导师', 'DT tutor') : 'Codex'}
              </button>
            ))}
          </div>
          <p className="leading-5 text-[var(--muted-foreground)]">
            {tr(
              '仅将待加入课次的字幕、时间线及延河之舟的相关资料片段交给所选模型。',
              'The selected model receives captions, chapter outlines and related Yanhe materials for new lectures.'
            )}
          </p>
          <label className="flex items-start gap-1.5 leading-4">
            <input
              type="checkbox"
              checked={frames}
              disabled={running || busy}
              onChange={e => setFrames(e.target.checked)}
            />
            {tr(
              '允许图像描述模型每讲核对至多两帧画面',
              'Allow the vision model to read up to two frames per lecture'
            )}
          </label>
          <button
            disabled={!pending.length || running || busy}
            type="button"
            onClick={() => void start()}
            className="w-full rounded-lg bg-[var(--primary)] px-2 py-2 text-[var(--primary-foreground)] disabled:opacity-50"
          >
            {running
              ? tr('后台更新中', 'Updating in background')
              : pending.length
                ? tr('加入已学完的课次', 'Add studied lectures')
                : tr('暂无待加入的课次', 'No new lectures')}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-red-600">
          {error}
        </p>
      )}
      {!running &&
        errors.map((failure, i) => (
          <div key={failure.lecture_id ?? i} className="mt-2 leading-5" role="status">
            {failure.number && (
              <b>{tr('第 {{n}} 讲', 'Lecture {{n}}', { n: failure.number })} · </b>
            )}
            {failure.message}
            {failure.lecture_id && (
              <button
                className="ml-1 text-[var(--primary)]"
                type="button"
                disabled={busy}
                onClick={() => void start(failure.lecture_id)}
              >
                {tr('单独重试', 'Retry this lecture')}
              </button>
            )}
          </div>
        ))}
    </div>
  )
}

export function WaitingForLectures({
  topic,
  onRefresh,
}: {
  topic: MasteryTopic
  onRefresh?: () => void
}) {
  const tr = useCopy()
  return (
    <section className="mx-auto flex w-full max-w-md flex-col items-center justify-center gap-3 p-7 text-center">
      <BookOpen size={28} className="text-[var(--primary)]" />
      <h2 className="text-lg font-semibold">{tr('等待更新课堂大纲', 'Waiting for lectures')}</h2>
      <p className="text-sm leading-6 text-[var(--muted-foreground)]">
        {tr(
          '在延河之舟将一讲标为「已学完」，再回到这里更新大纲。',
          'Mark a lecture as studied in Yanhe, then update this outline.'
        )}
      </p>
      <a href={classroomHref(topic)} className="text-sm text-[var(--primary)]">
        {tr('打开延河之舟', 'Open Yanhe')}
      </a>
      {topic.metadata.status !== 'archived' && (
        <ClassroomUpdate topic={topic} onRefresh={onRefresh} />
      )}
    </section>
  )
}
