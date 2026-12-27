'use client'

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, FlaskConical } from 'lucide-react'
import type { LLMSelection } from '@/features/chat/model/protocol'
import type { MapKnowledgePoint } from '@/lib/learning-api'
import { masteryProjectRoute } from '@/lib/learning-routes'
import { listCourseProjects, type ProjectSummary } from '@/lib/mastery-projects'

export function projectHref(pathId: string, kpId: string, selection?: LLMSelection | null) {
  const href = masteryProjectRoute(pathId, kpId)
  if (!selection) return href
  const query = new URLSearchParams({ profile: selection.profile_id, model: selection.model_id })
  if (selection.reasoning_effort) query.set('effort', selection.reasoning_effort)
  return href + (href.includes('?') ? '&' : '?') + query.toString()
}

export function ProjectLink({
  pathId,
  point,
  compact,
  selection,
}: {
  pathId: string
  point: MapKnowledgePoint
  compact?: boolean
  selection?: LLMSelection | null
}) {
  const { i18n } = useTranslation()
  const zh = !!i18n?.language?.startsWith('zh')
  const note = !point.project?.review
    ? zh
      ? '无需复习'
      : 'No review'
    : point.project_review_paused
      ? zh
        ? '暂无可靠考点'
        : 'Review paused'
      : point.project_version
        ? zh
          ? '已确认掌握'
          : 'Mastery confirmed'
        : zh
          ? '可加入复习'
          : 'Review available'
  return (
    <li className="relative">
      <a
        href={projectHref(pathId, point.id, selection)}
        target="_blank"
        rel="noopener noreferrer"
        title={point.project?.question || point.name}
        className={
          'flex items-start gap-2 rounded-md text-[var(--primary)] hover:bg-[var(--primary)]/5 ' +
          (compact ? 'py-1 pl-3.5 pr-2 text-xs leading-[18px]' : 'px-2.5 py-2 text-sm')
        }
      >
        <FlaskConical className="mt-0.5 size-3.5 shrink-0 bg-[var(--background)]" />
        <span className="min-w-0 flex-1 break-words">
          <span className="mr-1.5 text-[11px] font-medium">{zh ? '选做项目' : 'Project'}</span>
          {point.name}
        </span>
        {!compact && <span className="text-xs text-[var(--muted-foreground)]">{note}</span>}
        <ArrowUpRight className="mt-0.5 size-3.5 shrink-0" />
      </a>
    </li>
  )
}

export function RemovedProjects({ pathId, revision }: { pathId: string; revision: number }) {
  const { i18n } = useTranslation()
  const zh = !!i18n?.language?.startsWith('zh')
  const [rows, setRows] = useState<ProjectSummary[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    listCourseProjects(pathId, controller.signal)
      .then(({ projects }) => {
        if (!controller.signal.aborted) {
          setRows(projects.filter(p => p.removed))
          setError('')
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) setError(String(err))
      })
    return () => controller.abort()
  }, [pathId, revision])
  if (error)
    return (
      <p role="alert" className="text-xs text-red-500">
        {error}
      </p>
    )
  if (!rows.length) return null
  return (
    <details className="my-3 rounded-lg bg-[var(--muted)] p-3 text-sm">
      <summary className="cursor-pointer">
        {zh ? '已移出大纲的项目' : 'Projects removed from the outline'} · {rows.length}
      </summary>
      {rows.map(p => (
        <a
          key={p.kp_id}
          href={masteryProjectRoute(pathId, p.kp_id)}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 block break-words text-[var(--primary)] hover:underline"
        >
          {p.name} <ArrowUpRight className="inline size-3.5" />
        </a>
      ))}
    </details>
  )
}
