'use client'

import { useEffect, useState } from 'react'
import { BookOpen, Check, FileText, Loader2, RotateCcw } from 'lucide-react'
import type { SourceCandidate } from '@/hooks/useTopicSourceLibrary'
import type { ProjectPolicy } from '@/lib/learning-api'
import { ProjectPolicyField, policyLabel, projectPayload, validPolicy } from './ProjectPolicyField'
import {
  createProject,
  listProjects,
  previewProject,
  removeProject,
  updateProject,
  type TutorialProject,
} from '@/lib/mastery-tutorials'

const button =
  'inline-flex items-center justify-center rounded-xl border border-[var(--border)] px-4 py-2 font-medium gap-2 hover:bg-[var(--accent)] disabled:opacity-45'
const primary =
  'inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--primary)] text-[var(--primary-foreground)] px-4 py-2 font-medium disabled:opacity-45'
const field =
  'w-full rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm'
const subtle = 'text-xs leading-5 text-[var(--muted-foreground)]'

export function TutorialWorkshop({
  fresh,
  policy,
  onPolicy,
  goal,
  emoji,
  chosen,
  onUse,
  tr,
  busy,
}: {
  fresh: boolean
  policy: ProjectPolicy
  onPolicy: (value: ProjectPolicy) => void
  goal: string
  emoji: string
  chosen: SourceCandidate[]
  onUse: (project: TutorialProject) => void
  tr: (cn: string, en: string) => string
  busy: boolean
}) {
  const [projects, setProjects] = useState<TutorialProject[]>([])
  const [active, setActive] = useState(fresh ? 'new' : '')
  const [loaded, setLoaded] = useState(fresh)
  const [feedback, setFeedback] = useState('')
  const [destination, setDestination] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const current = projects.find(p => p.id === active)
  const disabled = pending || busy
  const sources = chosen.flatMap(item => {
    if (item.kind === 'knowledge_base') return [{ kb: item.sourceId, path: '' }]
    if (item.kind === 'file' && item.kbName)
      return [{ kb: item.kbName, path: item.path || item.sourceId }]
    return []
  })
  const targets = [...new Set(sources.map(source => source.kb))]
  const target = destination || targets[0]
  const valid = sources.length > 0 && sources.length === chosen.length

  useEffect(() => {
    if (active === 'new' || pending) return
    let closed = false
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const rows = await listProjects()
        if (closed) return
        setProjects(rows)
        setLoaded(true)
        if (active && !rows.some(p => p.id === active)) setActive('')
        if (rows.some(p => p.status === 'running')) timer = setTimeout(poll, 3000)
      } catch (reason) {
        if (!closed) setError(String(reason))
      }
    }
    void poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [active, pending, refresh])

  function select(id: string) {
    setFeedback('')
    setError('')
    setActive(id)
  }

  async function act(action: string) {
    if (disabled) return
    setPending(true)
    setError('')
    try {
      if (action === 'remove' && current) {
        if (
          window.confirm(
            tr(
              '删除该编写任务及草稿？已入库的教程和课程将保留。',
              'Delete this project and drafts? Imported PDFs and courses will remain.'
            )
          )
        ) {
          await removeProject(current.id)
          setProjects(rows => rows.filter(p => p.id !== current.id))
          select('')
        }
      } else if (action === 'preview' && current) {
        await previewProject(current.id)
      } else if (action === 'use' && current) {
        onUse(await updateProject(current, 'use', ''))
      } else {
        const project = current
          ? await updateProject(current, action, feedback.trim())
          : await createProject({
              goal: goal.trim(),
              emoji,
              sources,
              target,
              project_policy: projectPayload(policy),
              feedback: feedback.trim(),
            })
        setProjects(rows => [project, ...rows.filter(p => p.id !== project.id)])
        select(project.id)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPending(false)
    }
  }

  const statuses = {
    plan: tr('待确认方案', 'Confirm scope'),
    running: tr('进行中', 'In progress'),
    paused: tr('已暂停', 'Paused'),
    failed: tr('待重试', 'Retry'),
    review: tr('待审阅', 'Review PDF'),
    ready: tr('已入库', 'Indexed'),
  }
  const advice = (label: string) => (
    <label className="block space-y-2 font-medium">
      <span>{label}</span>
      <textarea
        className={field + ' min-h-24 font-normal'}
        maxLength={4000}
        value={feedback}
        onChange={e => setFeedback(e.target.value)}
        disabled={disabled}
        placeholder={tr(
          '例如，考到第三章。已学过线性代数，需要掌握定理的证明。',
          'Specify prerequisites, topics and depth.'
        )}
      />
    </label>
  )
  const proposal = current?.proposal
  const status = current?.status
  return (
    <div className="space-y-4 text-sm leading-6">
      {error && (
        <div role="alert" className="break-words text-red-600">
          {error}
          {active !== 'new' && (
            <button
              type="button"
              className="ml-3 underline"
              onClick={() => {
                setError('')
                setRefresh(r => r + 1)
              }}
            >
              {tr('刷新', 'Refresh')}
            </button>
          )}
        </div>
      )}
      {active === 'new' ? (
        <>
          <p className="font-medium">{goal}</p>
          <p>
            {tr(
              '本机 Codex 会读取所选文件，先提出编写方案。确认后逐章编写中文 PDF，仅为最小组习题提供完整解答。',
              'Local Codex reads your selection and proposes a plan. After approval it writes a Chinese PDF with full solutions only for core exercises.'
            )}
          </p>
          {!valid ? (
            <p role="alert" className="text-amber-700">
              {tr(
                '请返回选材，仅勾选含本地文件的知识库或其中的文件。',
                'Go back and select only knowledge bases with local documents or individual files.'
              )}
            </p>
          ) : (
            <>
              <details className={subtle}>
                <summary className="cursor-pointer">
                  {tr('查看将交给 Codex 的资料', 'View sources for Codex')} · {sources.length}
                </summary>
                {sources.map(s => (
                  <p key={JSON.stringify(s)}>
                    {s.kb} / {s.path || tr('整个知识库', 'Entire library')}
                  </p>
                ))}
              </details>
              {advice(tr('范围、基础和深度（可选）', 'Scope, background and depth (optional)'))}
              <ProjectPolicyField policy={policy} onChange={onPolicy} tr={tr} disabled={disabled} />
              <label className="block space-y-1">
                <span>{tr('定稿保存到', 'Index the finished PDF in')}</span>
                <select
                  className={field}
                  value={target}
                  onChange={e => setDestination(e.target.value)}
                >
                  {targets.map(kb => (
                    <option key={kb} value={kb}>
                      {kb}
                    </option>
                  ))}
                </select>
              </label>
              <p className={subtle}>
                {tr(
                  '将使用本机 Codex 账户和 XeLaTeX。定稿后沿用该库的解析设置，课程只引用定稿 PDF。',
                  'Uses the local Codex account and XeLaTeX. The selected library parses the PDF, which becomes the only course material.'
                )}
              </p>
              <button
                type="button"
                className={primary}
                disabled={disabled || !validPolicy(policy)}
                onClick={() => void act('plan')}
              >
                {tr('请 Codex 拟订方案', 'Ask Codex for a plan')}
              </button>
            </>
          )}
        </>
      ) : !current ? (
        <>
          {!loaded && !error && <Loader2 className="size-4 animate-spin" />}
          {loaded && !projects.length && (
            <p>
              {tr(
                '暂无任务。请填写学习目标，选择资料后再使用 Codex 编写教程。',
                'No projects yet. Set a goal, choose materials, and select Codex.'
              )}
            </p>
          )}
          {projects.map(p => (
            <button
              key={p.id}
              type="button"
              onClick={() => select(p.id)}
              className="flex w-full items-center gap-3 rounded-xl border border-[var(--border)] p-4 text-left hover:bg-[var(--accent)]"
            >
              <BookOpen className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{p.proposal?.title || p.goal}</span>
              <span className={subtle}>{statuses[p.status]}</span>
            </button>
          ))}
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3">
            <button type="button" className={subtle} disabled={disabled} onClick={() => select('')}>
              ← {tr('全部教程任务', 'All projects')}
            </button>
            <span className="text-xs font-medium text-[var(--primary)]">
              {statuses[current.status]}
            </span>
          </div>
          <h3 className="text-lg font-semibold">{proposal?.title || current.goal}</h3>
          <p
            role="status"
            className={
              'whitespace-pre-wrap break-words ' + (status === 'failed' ? 'text-red-600' : '')
            }
          >
            {status === 'running' && <Loader2 className="mr-2 inline size-4 animate-spin" />}
            {current.message}
          </p>
          {status === 'running' && (
            <p className={subtle}>
              {tr(
                '关闭窗口后仍会继续。可从新建精通之路的首页返回教程任务。',
                'Work continues after closing. Reopen projects from the first step of a new goal.'
              )}
            </p>
          )}
          {proposal && (
            <details open={status === 'plan'} className="rounded-xl bg-[var(--muted)] p-4">
              <summary className="cursor-pointer font-medium">
                {tr('编写方案', 'Writing plan')}
              </summary>
              <p className="mt-3 whitespace-pre-wrap">{proposal.scope}</p>
              <ol className="my-2 list-decimal space-y-1 pl-5">
                {proposal.chapters.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ol>
              {current.project_policy && (
                <div className="my-3 border-t border-[var(--border)] pt-3">
                  <h4 className="font-medium">
                    {tr('项目式知识点', 'Optional projects')} ·{' '}
                    {policyLabel(current.project_policy.mode, tr)}
                  </h4>
                  {current.project_policy.mode === 'custom' && (
                    <p className="whitespace-pre-wrap text-xs leading-5">
                      {current.project_policy.instructions}
                    </p>
                  )}
                  {proposal.projects?.length ? (
                    proposal.projects.map((project, index) => (
                      <div key={index} className="mt-2">
                        <strong>
                          {index + 1}. {project.title}
                        </strong>
                        <span className="ml-2 text-xs text-[var(--muted-foreground)]">
                          {tr('第 ' + project.chapter + ' 章', 'Chapter ' + project.chapter)} ·{' '}
                          {project.reviewable
                            ? tr('建议复习', 'Review recommended')
                            : tr('无需复习', 'No review')}
                        </span>
                        <p>{project.question}</p>
                      </div>
                    ))
                  ) : (
                    <p className={subtle}>
                      {tr('本方案未安排项目。', 'No projects in this plan.')}
                    </p>
                  )}
                </div>
              )}
              {proposal.questions.map((item, i) => (
                <p key={i} className="mt-2 font-medium">
                  {item}
                </p>
              ))}
            </details>
          )}
          {current.preview && (
            <button
              type="button"
              className={button}
              disabled={disabled}
              onClick={() => void act('preview')}
            >
              <FileText className="size-4" />
              {tr('预览 PDF', 'Preview PDF')}
            </button>
          )}
          {status === 'plan' && advice(tr('答复或调整编写方案', 'Reply or adjust the plan'))}
          {status === 'review' && advice(tr('修订意见', 'Revision instructions'))}
          {(status === 'review' || status === 'ready') && (
            <p className={subtle}>
              {tr('唯一课程资料', 'Only course material')} · {current.target} /{' '}
              {current.source?.label || proposal?.title}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            {status === 'running' && current.stage !== 'publish' && (
              <button
                type="button"
                className={button}
                disabled={disabled}
                onClick={() => void act('pause')}
              >
                {tr('暂停', 'Pause')}
              </button>
            )}
            {(status === 'failed' || status === 'paused') && (
              <button
                type="button"
                className={primary}
                disabled={disabled}
                onClick={() => void act('retry')}
              >
                <RotateCcw className="size-4" />
                {tr('继续任务', 'Resume')}
              </button>
            )}
            {(status === 'plan' || status === 'review') && (
              <>
                <button
                  type="button"
                  className={button}
                  disabled={disabled || !feedback.trim()}
                  onClick={() => void act(status === 'plan' ? 'plan' : 'revise')}
                >
                  {tr('提交修改意见', 'Request changes')}
                </button>
                <button
                  type="button"
                  className={primary}
                  disabled={disabled || !!feedback.trim()}
                  onClick={() => void act(status === 'plan' ? 'write' : 'publish')}
                >
                  <Check className="size-4" />
                  {status === 'plan'
                    ? tr('确认方案并编写', 'Approve and write')
                    : tr('定稿并导入知识库', 'Approve and index PDF')}
                </button>
              </>
            )}
            {status === 'ready' && !current.project_policy && (
              <ProjectPolicyField policy={policy} onChange={onPolicy} tr={tr} disabled={disabled} />
            )}
            {status === 'ready' && current.source && (
              <button
                type="button"
                className={primary}
                disabled={disabled || (!current.project_policy && !validPolicy(policy))}
                onClick={() => void act('use')}
              >
                {tr('仅用此教程与导师商议大纲', 'Design the outline using only this PDF')}
              </button>
            )}
            {status !== 'running' && (
              <button
                type="button"
                className={subtle + ' ml-auto hover:underline'}
                disabled={disabled}
                onClick={() => void act('remove')}
              >
                {tr('删除任务', 'Delete project')}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
