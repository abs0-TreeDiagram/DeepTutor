'use client'

import { ChartColumnIncreasing, ChevronRight } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import Modal from '@/components/common/Modal'
import type { MasteryTopic } from '@/lib/learning-api'
import { libraryItemKey } from '@/lib/learning-library'
import {
  progressWindow,
  type CourseProgress,
  type ProgressDay,
  type ProgressWindow,
} from '@/lib/mastery-progress'
import { topicDisplayName } from './format'
import { ProgressRing } from './ProgressRing'

type Entry = { topics: MasteryTopic[] } | { topic: MasteryTopic | null; compact?: boolean }

// The page bar re-mounts its actions when it moves across a breakpoint.
// Keep the dialog with the page so its course, range and selected day survive.
export function useStudyProgress(props: Entry) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const library = 'topics' in props
  const topics = library ? props.topics : props.topic ? [props.topic] : []
  const compact = !library && props.compact
  const { total, mastered } = topics[0]?.map.counts ?? {}
  if (!topics.length || (!library && !total)) return { button: null, dialog: null }
  const title = t('studyProgress.title')

  return {
    button: (
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={compact ? t('studyProgress.open', { mastered, total }) : title}
        title={title}
        onClick={() => setOpen(true)}
        className={
          compact
            ? 'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-1.5 text-xs tabular-nums text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]'
            : 'dt-quiet-button inline-flex shrink-0 items-center gap-1.5 text-[13px]'
        }
      >
        {compact ? (
          <>
            <ProgressRing value={mastered / total} size={18} stroke={2} showLabel={false} />
            <span className="hidden sm:inline">
              {mastered}/{total}
            </span>
          </>
        ) : (
          <>
            <ChartColumnIncreasing className="size-4" aria-hidden />
            {title}
          </>
        )}
      </button>
    ),
    dialog:
      typeof document !== 'undefined' &&
      createPortal(
        <Modal
          isOpen={open}
          onClose={() => setOpen(false)}
          title={title}
          titleIcon={<ChartColumnIncreasing className="size-5 text-[var(--primary)]" />}
          width="lg"
        >
          {open && <ProgressPanel topics={topics} />}
        </Modal>,
        document.body
      ),
  }
}

function useLocalToday() {
  const [today, setToday] = useState(() => new Date())
  useEffect(() => {
    const refresh = () => setToday(new Date())
    const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
    const timer = window.setTimeout(refresh, midnight.getTime() - Date.now() + 50)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [today])
  return today
}

function ProgressPanel({ topics }: { topics: MasteryTopic[] }) {
  const { t, i18n } = useTranslation()
  const today = useLocalToday()
  const [span, setSpan] = useState<ProgressWindow>(7)
  const [choice, setChoice] = useState('')
  const selected =
    topics.length === 1
      ? topics[0]
      : topics.find(topic => libraryItemKey(topic, topic.path_id) === choice)
  const { days, courses } = useMemo(
    () => progressWindow(selected ? [selected] : topics, span, today),
    [topics, selected, span, today]
  )
  const course = selected ? courses[0] : null
  const gained = courses.reduce((n, row) => n + row.gained, 0)
  const undated = courses.reduce((n, row) => n + row.undated, 0)
  const dateLabel = new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' })
  const courseLabel = (topic: MasteryTopic) =>
    [topics.length > 1 && topic.content_workspace_name, topicDisplayName(topic, t)]
      .filter(Boolean)
      .join(' · ')
  const forecast = (item: CourseProgress) => {
    if (item.daysLeft === 0) return t('studyProgress.finished')
    if (item.archived) return t('mastery.archive.archived')
    if (item.daysLeft === null) return t('studyProgress.noEstimate')
    return t('studyProgress.days', { count: item.daysLeft, value: item.daysLeft })
  }

  return (
    <div className="space-y-5 p-4 text-sm text-[var(--foreground)] sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {topics.length > 1 ? (
          <select
            aria-label={t('studyProgress.course')}
            className="h-8 min-w-0 max-w-full flex-1 truncate rounded-lg border border-[var(--border)] bg-[var(--card)] px-2 text-[13px] font-medium"
            value={selected ? choice : ''}
            onChange={event => setChoice(event.target.value)}
          >
            <option value="">{t('studyProgress.all')}</option>
            {topics.map(topic => {
              const key = libraryItemKey(topic, topic.path_id)
              return (
                <option key={key} value={key}>
                  {courseLabel(topic)}
                </option>
              )
            })}
          </select>
        ) : (
          <div className="min-w-0 flex-1 truncate font-medium" title={courseLabel(topics[0])}>
            {courseLabel(topics[0])}
          </div>
        )}
        <div className="inline-flex shrink-0 items-center rounded-lg bg-[var(--muted)] p-0.5">
          {([7, 14] as const).map(value => (
            <button
              key={value}
              type="button"
              aria-pressed={value === span}
              className="rounded-md px-2.5 py-1.5 text-xs text-[var(--muted-foreground)] aria-pressed:bg-[var(--card)] aria-pressed:font-medium aria-pressed:text-[var(--foreground)] aria-pressed:shadow-sm"
              onClick={() => setSpan(value)}
            >
              {t('studyProgress.period', { value })}
            </button>
          ))}
        </div>
      </div>

      <div>
        <dl className="grid grid-cols-3 gap-2 tabular-nums">
          <Metric label={t('studyProgress.gained')} value={gained} />
          {course ? (
            <>
              <Metric label={t('studyProgress.remaining')} value={course.remaining} />
              <Metric label={t('studyProgress.estimate')} value={forecast(course)} />
            </>
          ) : (
            <>
              <Metric label={t('studyProgress.todayGain')} value={days[span - 1].points.length} />
              <Metric
                label={t('studyProgress.advanced')}
                value={courses.filter(c => c.gained).length}
              />
            </>
          )}
        </dl>
        {course && (
          <p className="mt-2 text-xs leading-5 text-[var(--muted-foreground)]">
            {t('studyProgress.overall', { mastered: course.mastered, total: course.total })}{' '}
            {course.finish && course.rate !== null
              ? t(course.observed === 1 ? 'studyProgress.firstDay' : 'studyProgress.forecast', {
                  days: course.observed,
                  rate: Number(course.rate.toFixed(2)),
                  date: course.finish.toLocaleDateString(i18n.language, {
                    year:
                      course.finish.getFullYear() === today.getFullYear() ? undefined : 'numeric',
                    month: 'short',
                    day: 'numeric',
                  }),
                })
              : course.daysLeft === null && !course.archived && t('studyProgress.noRecent')}
          </p>
        )}
      </div>

      <DailyChart
        key={JSON.stringify([choice, span, today.toDateString()])}
        days={days}
        dateLabel={dateLabel}
        labels={new Map(courses.map(item => [item.key, courseLabel(item.topic)]))}
      />

      {!course && (
        <div>
          <div className="mb-1 flex items-center gap-2 px-2 text-xs text-[var(--muted-foreground)]">
            <span className="flex-1">{t('studyProgress.course')}</span>
            <span className="w-14 text-right">{t('studyProgress.new')}</span>
            <span className="mr-6 w-20 text-right">{t('studyProgress.estimate')}</span>
          </div>
          {courses.map(item => (
            <button
              key={item.key}
              type="button"
              onClick={() => setChoice(item.key)}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-2.5 text-left text-[13px] tabular-nums hover:bg-[var(--muted)]"
            >
              <span className="min-w-0 flex-1 truncate" title={courseLabel(item.topic)}>
                {courseLabel(item.topic)}
              </span>
              <span className="w-14 text-right">{item.gained}</span>
              <span className="w-20 text-right">{forecast(item)}</span>
              <ChevronRight aria-hidden className="size-4 text-[var(--muted-foreground)]" />
            </button>
          ))}
        </div>
      )}
      <div className="space-y-1 border-t border-[var(--border)] pt-3 text-xs leading-5 text-[var(--muted-foreground)]">
        <p>{t('studyProgress.rule')}</p>
        {!course?.archived && course?.daysLeft !== 0 && <p>{t('studyProgress.method')}</p>}
        {undated > 0 && <p>{t('studyProgress.undated', { value: undated })}</p>}
      </div>
    </div>
  )
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <dt className="text-xs text-[var(--muted-foreground)]">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tracking-tight sm:text-2xl">{value}</dd>
    </div>
  )
}

function DailyChart({
  days,
  dateLabel,
  labels,
}: {
  days: ProgressDay[]
  dateLabel: Intl.DateTimeFormat
  labels: Map<string, string>
}) {
  const { t } = useTranslation()
  const [index, setIndex] = useState(() => {
    const latest = days.map(day => day.points.length > 0).lastIndexOf(true)
    return latest >= 0 ? latest : days.length - 1
  })
  const peak = Math.max(1, ...days.map(day => day.points.length))
  const selected = days[index]
  return (
    <div>
      <div
        role="group"
        aria-label={t('studyProgress.byDay')}
        className={
          days.length === 7
            ? 'grid grid-cols-7 gap-1'
            : 'grid grid-cols-7 gap-x-0.5 gap-y-2 sm:grid-cols-[repeat(14,minmax(0,1fr))]'
        }
      >
        {days.map(({ date, points }, i) => (
          <button
            key={date.getTime()}
            type="button"
            aria-pressed={i === index}
            aria-label={t('studyProgress.day', {
              date: dateLabel.format(date),
              value: points.length,
            })}
            onClick={() => setIndex(i)}
            className="flex min-w-0 flex-col items-center rounded-lg py-1.5 text-xs tabular-nums text-[var(--muted-foreground)] hover:bg-[var(--muted)] aria-pressed:bg-[var(--muted)] aria-pressed:text-[var(--primary)]"
          >
            <span className="flex h-24 w-full flex-col items-center justify-end gap-1 sm:h-28">
              <span className="font-medium">{points.length}</span>
              <span
                aria-hidden
                className={
                  i === index
                    ? 'w-2/5 max-w-7 rounded-t bg-[var(--primary)]'
                    : 'w-2/5 max-w-7 rounded-t bg-[var(--primary)] opacity-40'
                }
                style={{ height: points.length ? Math.max(4, (72 * points.length) / peak) : 2 }}
              />
            </span>
            <span className="mt-2 text-[11px]">
              {i === days.length - 1 ? t('Today') : [date.getMonth() + 1, date.getDate()].join('/')}
            </span>
          </button>
        ))}
      </div>
      <section
        aria-live="polite"
        className="mt-3 rounded-xl border border-[var(--border)] px-3.5 py-3"
      >
        <h4 className="text-[13px] font-medium">
          {t('studyProgress.day', {
            date: dateLabel.format(selected.date),
            value: selected.points.length,
          })}
        </h4>
        {selected.points.length > 0 && (
          <ul className="mt-2 max-h-36 space-y-1.5 overflow-y-auto">
            {selected.points.map(point => (
              <li
                key={JSON.stringify([point.courseKey, point.id])}
                className="flex items-baseline gap-2 break-words text-[13px]"
              >
                <span
                  className="size-1.5 shrink-0 self-start rounded-full bg-[var(--primary)] mt-1.5"
                  aria-hidden
                />
                <span className="min-w-0">
                  {point.name}
                  <span className="ml-2 inline-block text-xs text-[var(--muted-foreground)]">
                    {labels.size > 1 ? labels.get(point.courseKey) : point.module}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
