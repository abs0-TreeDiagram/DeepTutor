'use client'

import { NotebookButton } from './StudyNotebook'
import { useStudyProgress } from './StudyProgress'
import { pageGridClass } from '@/components/layout/FeaturePage'
import {
  LearningShell,
  LearningEmptyState,
  LearningErrorState,
  LearningSkeleton,
} from '@/components/learning/LearningShell'

import Link from 'next/link'
import { useState, useCallback, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Archive, ArrowRight, Compass, Plus, Sparkles } from 'lucide-react'

import type { MasteryTopic } from '@/lib/learning-api'
import {
  masteryOpeningScope,
  masteryOpeningMessage,
  masterySessionRoute,
} from '@/lib/mastery-mode'
import { setPendingPrompt } from '@/lib/pending-prompt'

import { libraryItemKey } from '@/lib/learning-library'
import { topicDisplayName } from './format'
import { TopicMapCard } from './TopicMapCard'
import { EnglishCourseCard } from './EnglishCourseCard'
import { listEnglish, type Course } from '@/lib/english'

export function TopicAtlas({
  topics,
  loading,
  error,
  onCreate,
  onRetry,
}: {
  topics: MasteryTopic[]
  loading: boolean
  error: string | null
  onCreate: (trigger: HTMLButtonElement) => void
  onRetry: () => void
}) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<'active' | 'archived'>('active')
  const [courses, setCourses] = useState<Course[]>([])
  const [coursesError, setCoursesError] = useState('')
  const request = useRef(0)
  const refreshEnglish = useCallback(() => {
    const id = ++request.current
    return listEnglish().then(
      result => {
        if (id === request.current) {
          setCourses(result)
          setCoursesError('')
        }
      },
      reason => {
        if (id === request.current) {
          setCoursesError(reason instanceof Error ? reason.message : '英语课程列表加载失败。')
        }
      }
    )
  }, [])
  useEffect(() => {
    void refreshEnglish()
    return () => { request.current++ }
  }, [refreshEnglish])
  const visibleCourses = courses.filter(course => course.archived === (status === 'archived'))
  const archivedCourses = courses.filter(course => course.archived).length
  const activeTopics = topics.filter(topic => topic.metadata.status !== 'archived')
  const archivedTopics = topics.filter(topic => topic.metadata.status === 'archived')
  const visibleTopics = status === 'active' ? activeTopics : archivedTopics
  const dueCount = activeTopics.reduce(
    (count, topic) => count + topic.reviews.filter(review => review.due).length,
    0
  )
  const dueTopics = activeTopics.filter(topic => topic.reviews.some(review => review.due))
  const firstDueTopic = dueTopics[0]
  const stats = useStudyProgress({ topics: activeTopics.filter(topic => topic.map.counts.total > 0) })

  return (
    <LearningShell
      className="mastery-shell"
      title={t('Mastery Path')}
      subtitle={t(
        "Work through each topic's knowledge points, then pick up any session where you left off."
      )}
      tabs={
        <div className="inline-flex gap-1 rounded-lg bg-[var(--muted)] p-1">
          {([
            ['active', t('mastery.archive.active'), activeTopics.length + courses.length - archivedCourses],
            ['archived', t('mastery.archive.archived'), archivedTopics.length + archivedCourses],
          ] as const).map(([value, label, count]) => (
            <button
              key={value}
              type="button"
              aria-pressed={status === value}
              onClick={() => setStatus(value)}
              className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-[13px] font-medium transition ${
                status === value
                  ? 'bg-[var(--background)] text-[var(--foreground)] shadow-sm'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
            >
              {label}{' '}
              {!loading && <span className="text-xs tabular-nums opacity-75">{count}</span>}
            </button>
          ))}
        </div>
      }
      action={
        <div className="flex flex-wrap items-center gap-2">
        {status === 'active' && stats.button}
        <NotebookButton />
        <button
          type="button"
          onClick={event => onCreate(event.currentTarget)}
          className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-5 text-sm font-medium text-[var(--primary-foreground)]  transition hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2"
        >
          <Plus className="h-4 w-4" />
          {t('New topic')}
        </button>
        </div>
      }
    >
      {stats.dialog}
      {status === 'active' && dueCount > 0 && (
        <section className="mb-6 flex flex-col gap-3 rounded-lg border border-[var(--border)] bg-[var(--muted-foreground)]/[0.07] px-4 py-3.5 text-sm text-[var(--foreground)] sm:flex-row sm:items-center">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--muted-foreground)]/15 text-[var(--muted-foreground)]">
            <Sparkles className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-medium">
              {t('{{beacons}} reviews are due across {{count}} topics', {
                beacons: dueCount,
                count: dueTopics.length,
              })}
            </div>
            <div className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              {t('Open their maps for a short review without losing your main route.')}
            </div>
          </div>
          {firstDueTopic && (
            <Link
              // Straight into a review session: "start review" that lands on
              // a dashboard makes the learner find the door twice, and a
              // review sitting is a different kind of conversation from the
              // study one the dashboard's own button opens.
              onClick={() =>
                setPendingPrompt(
                  masteryOpeningMessage('review', t, {
                    dueTitles: firstDueTopic.reviews
                      .filter(review => review.due)
                      .slice(0, 5)
                      .map(review => review.knowledge_point_name),
                  }),
                  masteryOpeningScope(firstDueTopic.path_id, "review", firstDueTopic.content_workspace_id ?? "")
                )
              }
              href={masterySessionRoute(firstDueTopic.path_id, 'review', firstDueTopic.content_workspace_id ?? '')}
              className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[var(--primary)] px-3.5 text-xs font-semibold text-white transition hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 "
            >
              {t('Start review')}: {topicDisplayName(firstDueTopic, t)}
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          )}
        </section>
      )}

      {error && <LearningErrorState message={error} onRetry={onRetry} />}
      {coursesError && <LearningErrorState message={coursesError} onRetry={refreshEnglish} />}
      {loading ? (
        <LearningSkeleton count={6} />
      ) : visibleTopics.length + visibleCourses.length > 0 ? (
        <section
          aria-label={status === 'active' ? t('Active learning topics') : t('mastery.archive.archived')}
          className={pageGridClass(3)}
        >
          {visibleCourses.map(course => <EnglishCourseCard key={course.id} course={course} refresh={refreshEnglish}/>)}
          {visibleTopics.map(topic => (
            <TopicMapCard key={libraryItemKey(topic, topic.path_id)} topic={topic} />
          ))}
        </section>
      ) : error ? null : status === 'archived' ? (
        <LearningEmptyState icon={<Archive size={28} />} title={t('mastery.archive.empty')} />
      ) : archivedTopics.length + archivedCourses > 0 ? (
        <LearningEmptyState icon={<Compass size={28} />} title={t('mastery.archive.noneActive')} />
      ) : (
        <LearningEmptyState
          icon={<Compass size={28} />}
          title={t('Your atlas is still uncharted')}
          description={t(
            'Tell DeepTutor what you want to learn, mix in your books, notes, and knowledge bases, and it will draft the first outline.'
          )}
          action={
            <button
              type="button"
              onClick={event => onCreate(event.currentTarget)}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-[var(--primary)] px-4 text-sm text-[var(--primary-foreground)]"
            >
              <Plus size={14} />
              {t('Chart the first map')}
            </button>
          }
        />
      )}
    </LearningShell>
  )
}
