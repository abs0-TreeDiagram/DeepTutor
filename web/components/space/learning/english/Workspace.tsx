'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  BookOpen,
  BookMarked,
  PenLine,
  Loader2,
  Settings2,
  RefreshCw,
  X,
} from 'lucide-react'
import {
  act,
  loadReading,
  loadShelf,
  type Course,
  type Reading,
  type Result,
  type Shelf,
} from '@/lib/english'
import { MASTERY_HOME } from '@/lib/learning-routes'
import { useLLMOptions } from '@/hooks/useLLMOptions'
import ModelSelector from '@/components/chat/home/ModelSelector'
import { CourseCompanionSelect } from '@/components/chat/home/CompanionChoices'
import { Modal, type Study } from './common'
import { Library } from './Library'
import { Reader } from './Reader'
import { Collection } from './Collection'
import { WritingDesk } from './WritingDesk'
import css from './workspace.module.css'

const views = [
  ['library', '选读', BookOpen],
  ['collection', '我的积累', BookMarked],
  ['writing', '写作与翻译', PenLine],
] as const
type View = (typeof views)[number][0] | 'reader'

function Settings({
  course,
  pending,
  run,
  close,
  error,
}: {
  course: Course
  close: () => void
  error: string
} & Pick<Study, 'pending' | 'run'>) {
  const { t } = useTranslation()
  const [title, setTitle] = useState(course.title)
  const [interests, setInterests] = useState(course.interests)
  const [llm, setLlm] = useState(course.llm_selection)
  const [companion, setCompanion] = useState(course.companion ?? '')
  const { options, activeDefault, loading, error: modelError, refresh } = useLLMOptions()
  return (
    <Modal title="英语学习设置" close={close} busy={!!pending}>
      <label className="mb-4 block">
        名称
        <input
          data-modal-initial-focus
          className={css.field + ' mt-1'}
          value={title}
          maxLength={100}
          onChange={e => setTitle(e.target.value)}
        />
      </label>
      <label className="mb-4 block">
        感兴趣的话题和备考方向
        <textarea
          className={css.field + ' mt-1'}
          rows={4}
          value={interests}
          maxLength={1200}
          onChange={e => setInterests(e.target.value)}
        />
      </label>
      <p className={css.sub}>{t('companion.course')}</p>
      <CourseCompanionSelect value={companion} onChange={setCompanion} disabled={!!pending} />
      <p className={css.sub}>导师模型</p>
      <ModelSelector
        options={options}
        activeDefault={activeDefault}
        value={llm}
        loading={loading}
        error={modelError}
        onChange={setLlm}
        onRefresh={() => void refresh({ force: true })}
        allowSystemDefault
        pinned
        placement="dialog"
      />
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-300">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end">
        <button
          type="button"
          className={css.primary}
          disabled={!!pending || !title.trim()}
          onClick={async () => {
            if (
              await run({
                action: 'edit',
                title: title.trim(),
                interests: interests.trim(),
                llm_selection: llm,
                ...(companion !== (course.companion ?? '') ? { companion } : {}),
              })
            )
              close()
          }}
        >
          保存设置
        </button>
      </div>
    </Modal>
  )
}

export function EnglishWorkspace({ courseId }: { courseId: string }) {
  return <Workspace key={courseId} id={courseId} />
}

function Workspace({ id }: { id: string }) {
  const [shelf, setShelf] = useState<Shelf>()
  const [reading, setReading] = useState<Reading>()
  const [view, setView] = useState<View>('library')
  const [settings, setSettings] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<Study['pending']>('load')
  const [refresh, setRefresh] = useState(0)
  const lock = useRef(false)
  const course = shelf?.course
  useEffect(() => {
    let active = true
    loadShelf(id)
      .then(next => {
        if (active) setShelf(next)
      })
      .catch(reason => {
        if (active) setError(String(reason instanceof Error ? reason.message : reason))
      })
      .finally(() => {
        if (active) setPending(null)
      })
    return () => {
      active = false
    }
  }, [id, refresh])

  function reload() {
    if (pending) return
    setPending('load')
    setError('')
    if (view === 'reader') setView('library')
    setReading(undefined)
    setRefresh(k => k + 1)
  }

  async function transact<T>(operation: NonNullable<Study['pending']>, task: () => Promise<T>) {
    if (pending || lock.current) return
    lock.current = true
    setPending(operation)
    setError('')
    try {
      return await task()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPending(null)
      lock.current = false
    }
  }

  function openArticle(articleId: string) {
    void transact('read', async () => {
      const article = await loadReading(id, articleId)
      setReading(article)
      setView('reader')
    })
  }
  function show(result: Result) {
    setShelf(result)
    if (result.reading) {
      setReading(result.reading)
      setView('reader')
    }
  }
  const run: Study['run'] = async cmd => {
    if (!course || course.archived) return
    return transact(cmd.action, async () => {
      const next = await act(course, cmd)
      setShelf(next)
      if (next.reading && next.reading.id === reading?.id) setReading(next.reading)
      return next
    })
  }
  const study = shelf && { shelf, pending, run, openArticle }
  const back = () => setView('library')
  return (
    <div className={css.space}>
      <header className={css.header}>
        <Link
          href={MASTERY_HOME}
          className="inline-flex shrink-0 items-center gap-1 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
        >
          <ArrowLeft size={14} />
          精通之路
        </Link>
        <div className="min-w-0 flex-1 border-l border-[var(--border)] pl-3">
          <h1 className="truncate font-semibold">{course?.title || '英语学习'}</h1>
          {course?.archived && <span className={css.sub}>已归档，仅可查看</span>}
        </div>
        {study && (
          <nav aria-label="英语学习" className={css.tabs}>
            {views.map(([key, label, Icon]) => (
              <button
                type="button"
                key={key}
                disabled={!!pending}
                aria-pressed={key === view || (key === 'library' && view === 'reader')}
                onClick={() => setView(key)}
              >
                <Icon size={15} />
                {label}
              </button>
            ))}
          </nav>
        )}
        <div className="flex shrink-0 items-center gap-1">
          {pending ? (
            <Loader2 role="status" aria-label="处理中" size={16} className="mx-2 animate-spin" />
          ) : (
            <button type="button" className={css.icon} aria-label="刷新书架" onClick={reload}>
              <RefreshCw size={15} />
            </button>
          )}
          {course && !course.archived && (
            <button
              type="button"
              aria-label="英语学习设置"
              className={css.icon}
              disabled={!!pending}
              onClick={() => {
                setError('')
                setSettings(true)
              }}
            >
              <Settings2 size={17} />
            </button>
          )}
        </div>
      </header>
      {error && !settings && (
        <div
          role="alert"
          className="flex items-center gap-3 border-b border-red-500/15 bg-red-500/5 px-5 py-2 text-sm text-red-600 dark:text-red-300"
        >
          <span className="min-w-0 flex-1">{error}</span>
          <button type="button" className="underline" onClick={reload} disabled={!!pending}>
            重新加载
          </button>
          {study && (
            <button type="button" onClick={() => setError('')} aria-label="关闭提示">
              <X size={15} />
            </button>
          )}
        </div>
      )}
      {settings && course && (
        <Settings
          course={course}
          run={run}
          pending={pending}
          close={() => {
            setSettings(false)
            setError('')
          }}
          error={error}
        />
      )}
      {study && (
        <>
          {view === 'library' && <Library {...study} show={show} />}
          {view === 'reader' && reading && (
            <Reader {...study} key={reading.id} reading={reading} back={back} />
          )}
          {view === 'collection' && <Collection {...study} />}
          {view === 'writing' && <WritingDesk {...study} />}
        </>
      )}
    </div>
  )
}
