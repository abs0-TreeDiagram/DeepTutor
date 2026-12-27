'use client'

import Link from 'next/link'
import { useRef, useState } from 'react'
import { Archive, ArchiveRestore, Languages, Trash2 } from 'lucide-react'
import { LearningCardContent } from '@/components/learning/LearningCard'
import { act, deleteEnglish, type Course } from '@/lib/english'
import { englishCourseRoute } from '@/lib/learning-routes'
import { ConfirmDialog } from './ConfirmDialog'

export function EnglishCourseCard({
  course,
  refresh,
}: {
  course: Course
  refresh: () => Promise<void>
}) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const Icon = course.archived ? ArchiveRestore : Archive
  async function update(remove = false) {
    setBusy(true)
    setError('')
    try {
      if (remove) await deleteEnglish(course)
      else await act(course, { action: course.archived ? 'restore' : 'archive' })
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '操作未完成，请刷新后重试。')
    } finally {
      setBusy(false)
      setConfirm(false)
    }
  }
  return (
    <>
      <article className="mastery-map-card flex flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card)]">
        <Link
          href={englishCourseRoute(course.id)}
          className="flex flex-1 items-center gap-3 p-4 hover:bg-[var(--accent)]"
        >
          <LearningCardContent
            title={course.title}
            subtitle={course.interests || '阅读、写作与翻译'}
            icon={<Languages size={19} />}
            updatedAt={course.updated_at}
          />
        </Link>
        {error && (
          <p className="px-4 pb-2 text-xs text-red-600 dark:text-red-300" role="alert">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] px-4 py-2 text-xs text-[var(--muted-foreground)]">
          <span className="font-medium text-emerald-800 dark:text-emerald-300">英语学习</span>
          <span className="mr-auto">
            {course.article_count} 篇文章 · {course.term_count} 条积累
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void update()}
            className="inline-flex items-center gap-1 rounded-md p-1 hover:bg-[var(--accent)]"
          >
            <Icon size={14} />
            {course.archived ? '恢复' : '归档'}
          </button>
          <button
            type="button"
            className="rounded-md p-1 hover:bg-[var(--accent)]"
            aria-label={'删除英语课程「' + course.title + '」'}
            ref={trigger}
            disabled={busy}
            onClick={() => setConfirm(true)}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </article>
      {confirm && (
        <ConfirmDialog
          title={'删除英语课程「' + course.title + '」？'}
          description="本课的文章、讨论、积累和写作记录将永久删除，此操作无法撤销。"
          confirmLabel="删除课程"
          cancelLabel="取消"
          destructive
          busy={busy}
          onConfirm={() => void update(true)}
          onClose={() => setConfirm(false)}
          returnFocusRef={trigger}
        />
      )}
    </>
  )
}
