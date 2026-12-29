'use client'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useEffect, useState, type ReactNode } from 'react'
import { Archive, CalendarClock, FileText, FolderOpen, Plus, RefreshCw, Upload } from 'lucide-react'
import { FeaturePage, PageHeader } from '@/components/layout/FeaturePage'
import { useActiveWorkspaceId } from '@/hooks/useActiveWorkspaceId'
import { selectWorkspace } from '@/lib/workspace-scope'
import { listWorkspaces, saveWorkspace, type ChatWorkspaceRegistration } from '@/lib/workspaces-api'
import { fetchMasteryTopicIndex } from '@/lib/learning-api'
import { listEnglish } from '@/lib/english'
import { masteryTopicRoute, englishCourseRoute } from '@/lib/learning-routes'
import {
  api,
  stamp,
  upload,
  weekdays,
  type Overview,
  type Plan,
  type Project,
  type ProjectFile,
  type Run,
} from './api'
import { Dialog, FileEditor, ProjectEditor, TaskEditor, type Save } from './Editors'
import s from './projects.module.css'

type Tab = 'active' | 'files' | 'archive'
type Panel =
  | { type: 'workspace' }
  | { type: 'project'; project?: Project }
  | { type: 'file'; file?: ProjectFile; pid: string | null; version?: number }
  | { type: 'task'; pid?: string; manual?: boolean; plan?: Plan; prefill?: boolean }
  | { type: 'confirm'; title: string; text: string; work: () => Promise<void> }

function title(panel: Panel) {
  switch (panel.type) {
    case 'project':
      return panel.project ? '编辑项目' : '新建项目'
    case 'file':
      return panel.file?.name || '新建文档'
    case 'task':
      return panel.manual ? '执行项目任务' : panel.plan ? '编辑计划' : '新建计划'
    case 'confirm':
      return panel.title
    case 'workspace':
      return '新建托管工作区'
  }
}

export default function ProjectsPage() {
  const wid = useActiveWorkspaceId()
  const query = useSearchParams()
  return <Workspace key={wid + ':' + query.toString()} wid={wid} query={query} />
}

function Workspace({ wid, query }: { wid: string; query: URLSearchParams }) {
  const token = query.get('draft')
  const initial = query.get('project')
  const [tab, setTab] = useState<Tab>(query.get('archive') === '1' ? 'archive' : 'active')
  const [selected, setSelected] = useState(query.get('project') || '')
  const [workspaces, setWorkspaces] = useState<ChatWorkspaceRegistration[]>([])
  const [data, setData] = useState<Overview>()
  const [reload, setReload] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [panel, setPanel] = useState<Panel | null>(
    query.get('plan') === '1' ? { type: 'task', prefill: true } : null
  )
  const [runs, setRuns] = useState<{ pid: string; list: Run[] }>()
  const archive = tab === 'archive'
  const visible = data?.projects.filter(p => !!p.archived === archive || data.archived) || []
  const project = visible.find(p => p.id === selected) ?? visible[0]
  const pid = tab !== 'files' ? project?.id : undefined
  const readOnly = !!data?.archived
  const plans = data?.plans.filter(p => p.project === pid) ?? []
  const history = runs?.pid === pid ? (runs?.list ?? []) : []
  const latest = history.find(r => r.status === 'ok')
  const running = history.some(r => r.status === 'running')
  const files = data?.files ?? []
  const drafts = files.filter(f => f.project === pid && f.kind === 'draft' && !f.archived)
  const activeWs = workspaces.find(w => (w.kind === 'general' ? !wid : w.workspace_id === wid))
  const visiblePanel =
    panel?.type === 'workspace' || (data && (!readOnly || panel?.type === 'file')) ? panel : null

  useEffect(() => {
    let live = true
    void listWorkspaces(true)
      .then(result => {
        if (live) setWorkspaces(result)
      })
      .catch(err => {
        if (live) setError(err.message)
      })
    void api<Overview>(token && !reload ? '?draft=' + encodeURIComponent(token) : '')
      .then(result => {
        if (!live) return
        setData(result)
        if (token && !reload && (!result.draft || result.draft.project)) {
          setPanel(null)
          if (result.draft?.project) setSelected(result.draft.project)
          else setError('计划草案已过期或不在当前工作区。')
        }
        if (
          result.archived ||
          result.projects.some(p => p.archived && p.id === (result.draft?.project || initial))
        )
          setTab('archive')
      })
      .catch(err => {
        if (live) setError(err.message)
      })
    return () => {
      live = false
    }
  }, [reload, token, initial])

  useEffect(() => {
    if (!pid) return
    let live = true
    void api<Run[]>('/items/' + pid + '/runs')
      .then(list => {
        if (live) setRuns({ pid, list })
      })
      .catch(err => {
        if (live) setError(err.message)
      })
    return () => {
      live = false
    }
  }, [pid, reload])

  useEffect(() => {
    if (!running || busy || panel) return
    const timer = window.setTimeout(() => setReload(i => i + 1), 5000)
    return () => window.clearTimeout(timer)
  }, [running, busy, panel, reload])

  function open(value: Panel | null) {
    setError('')
    setPanel(value)
  }
  const save: Save = async work => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const id = await work()
      if (id) {
        setSelected(id)
        setTab('active')
      }
      setPanel(null)
      setReload(i => i + 1)
    } catch (err) {
      setError(err instanceof Error ? err.message : '未能保存，请重试。')
    } finally {
      setBusy(false)
    }
  }
  function showFile(file: ProjectFile, version?: number) {
    open({ type: 'file', file, pid: file.project, version })
  }
  function toggleProject(item: Project) {
    const work = async () => {
      await api('/items/' + item.id, 'PATCH', { revision: item.revision, archived: !item.archived })
      if (item.archived) {
        setTab('active')
        setSelected(item.id)
      } else setSelected('')
    }
    if (item.archived) void save(work)
    else
      open({
        type: 'confirm',
        title: '归档项目',
        text: '归档后所有计划暂停，文件和执行记录保留。恢复后需手动启用计划。',
        work,
      })
  }
  function planAction(plan: Plan, action: string) {
    const work = async () => {
      await api('/items/' + plan.project + '/plans/' + plan.id + '/' + action, 'POST')
    }
    if (action === 'cancel') {
      open({
        type: 'confirm',
        title: '取消计划',
        text: '将移除此计划，已生成的成果和执行记录会保留。',
        work,
      })
    } else void save(work)
  }
  function fileBox(label: string, items: ProjectFile[], projectId: string | null, canAdd: boolean) {
    return (
      <section className={s.card}>
        <div className={s.row}>
          <h2>{label}</h2>
          {canAdd && !readOnly && (
            <div className={s.actions}>
              <label className={s.upload}>
                <Upload size={14} />
                导入副本
                <input
                  type="file"
                  disabled={busy}
                  onChange={e => {
                    const file = e.target.files?.[0]
                    if (file)
                      void save(async () => {
                        await upload(file, projectId)
                      })
                    e.target.value = ''
                  }}
                />
              </label>
              <button onClick={() => open({ type: 'file', pid: projectId })}>新建文档</button>
            </div>
          )}
        </div>
        {items.map(file => (
          <button className={s.file} key={file.id} onClick={() => showFile(file)}>
            <FileText size={15} />
            <span>{file.name}</span>
            <small>
              {file.kind === 'tracking'
                ? '进度'
                : file.kind === 'draft'
                  ? '成果'
                  : file.project
                    ? '项目'
                    : '共享'}{' '}
              · v{file.version} · {stamp(file.updated)}
            </small>
          </button>
        ))}
        {!items.length && <p className={s.hint}>暂无文件。</p>}
        {canAdd && (
          <p className={s.hint}>
            每份不超过 32 MB。文本可直接修改，PDF、PPTX 和 DOCX
            可预览提取的文字。导入不会改动外部原件。
          </p>
        )}
      </section>
    )
  }

  return (
    <FeaturePage className={s.surface}>
      <PageHeader
        title="项目"
        description="在同一个工作区内共享资料，为每个长期目标保留独立的进展与成果。"
        icon={FolderOpen}
      />
      <div className={s.row}>
        <div className={s.actions}>
          <select
            aria-label="当前工作区"
            value={activeWs?.workspace_id ?? ''}
            onChange={e => {
              const ws = workspaces.find(w => w.workspace_id === e.target.value)
              if (ws)
                void selectWorkspace(
                  ws.kind === 'general' ? '' : ws.workspace_id,
                  !data && query.get('plan') === '1' ? planDestination(query) : '/projects'
                )
            }}
          >
            {workspaces
              .filter(
                w =>
                  w.kind === 'general' ||
                  (w.kind === 'workspace' && (w.follows_root || w.workspace_id === wid))
              )
              .map(w => (
                <option
                  key={w.workspace_id}
                  value={w.workspace_id}
                  disabled={(!w.follows_root && w.kind !== 'general') || w.status === 'invalid'}
                >
                  {w.display_name}
                  {w.archived ? ' · 已归档' : ''}
                </option>
              ))}
          </select>
          <button onClick={() => open({ type: 'workspace' })}>新建工作区</button>
          <button
            aria-label="刷新"
            onClick={() => {
              setError('')
              setReload(i => i + 1)
            }}
            disabled={busy}
          >
            <RefreshCw size={15} />
          </button>
        </div>
        {data && !readOnly && (
          <div className={s.actions}>
            <button onClick={() => open({ type: 'task' })}>
              <CalendarClock size={15} />
              新建计划
            </button>
            <button className={s.primary} onClick={() => open({ type: 'project' })}>
              <Plus size={15} />
              新建项目
            </button>
          </div>
        )}
      </div>
      {busy && !visiblePanel && (
        <p role="status" className={s.hint}>
          正在处理，结果将保存到项目记录中。
        </p>
      )}
      {error && !visiblePanel && (
        <p role="alert" className={s.error}>
          {error}
        </p>
      )}
      {!data && !error && <p>正在读取项目…</p>}
      {data && (
        <>
          <nav className={s.tabs}>
            {(
              [
                ['active', '项目'],
                ['files', '共享文件'],
                ['archive', '归档区'],
              ] as const
            ).map(([key, label]) => (
              <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>
                {key === 'archive' && <Archive size={14} />}
                {label}
              </button>
            ))}
          </nav>
          {readOnly && (
            <p className={s.notice}>该工作区已归档，所有项目只读。恢复后可逐项重启计划。</p>
          )}
          {tab === 'files' ? (
            <>
              <p className={s.hint}>
                本工作区的各项目可按需引用同一份文件。任务只能读取明确选中的共享材料。
              </p>
              {fileBox(
                '共享文件',
                files.filter(f => !f.project && !f.archived),
                null,
                true
              )}
            </>
          ) : (
            <>
              {archive && <ArchiveLinks workspaces={workspaces} change={setReload} />}
              <div className={s.layout}>
                <aside>
                  <h2>
                    {archive ? '归档项目' : '进行中的项目'} · {visible.length}
                  </h2>
                  {visible.map(p => (
                    <button
                      className={s.pick}
                      aria-pressed={p.id === pid}
                      key={p.id}
                      onClick={() => setSelected(p.id)}
                    >
                      <strong>{p.name}</strong>
                      <small>{stamp(p.updated)} 更新</small>
                    </button>
                  ))}
                </aside>
                {!project ? (
                  <section className={s.blank}>
                    <FolderOpen size={30} />
                    <h2>{archive ? '暂无归档项目' : '还没有进行中的项目'}</h2>
                    {!archive && <p>从「新建计划」开始，可同时创建同名项目。</p>}
                  </section>
                ) : (
                  <article className={s.stack}>
                    <section className={s.card}>
                      <div className={s.row}>
                        <h2 className={s.name}>{project.name}</h2>
                        <div className={s.actions}>
                          {project.source && (
                            <Link href={sourceHref(project.source)}>关联话题</Link>
                          )}
                          {!readOnly && !project.archived && (
                            <button onClick={() => open({ type: 'project', project })}>
                              编辑目标
                            </button>
                          )}
                          {!readOnly && (
                            <button disabled={busy} onClick={() => toggleProject(project)}>
                              {project.archived ? '恢复项目' : '归档'}
                            </button>
                          )}
                        </div>
                      </div>
                      <p>{project.goal || '尚未填写长期目标。'}</p>
                      {history[0] && history[0].status !== 'ok' && (
                        <div role="status" className={s.notice}>
                          <strong>
                            {history[0].name} · {runLabel[history[0].status]}
                          </strong>
                          {history[0].summary && <p>{history[0].summary}</p>}
                        </div>
                      )}
                      {latest && (
                        <div className={s.notice}>
                          <strong>最近进展 · {stamp(latest.started)}</strong>
                          <p>{latest.summary}</p>
                          {latest.questions && <p>待确认 · {latest.questions}</p>}
                        </div>
                      )}
                      {drafts[0] && (
                        <button className={s.file} onClick={() => showFile(drafts[0])}>
                          最新成果 · {drafts[0].name} · v{drafts[0].version}
                        </button>
                      )}
                      <p className={s.hint}>
                        下次执行 · {stamp(plans.find(p => p.enabled)?.next ?? null)}
                      </p>
                    </section>

                    <section className={s.card}>
                      <div className={s.row}>
                        <h2>执行计划</h2>
                        {!project.archived && !readOnly && (
                          <div className={s.actions}>
                            <button
                              disabled={busy || running}
                              onClick={() => open({ type: 'task', manual: true, pid })}
                            >
                              立即执行任务
                            </button>
                            <button onClick={() => open({ type: 'task', pid })}>
                              <Plus size={14} />
                              添加计划
                            </button>
                          </div>
                        )}
                      </div>
                      {!plans.length && (
                        <p className={s.hint}>
                          尚未安排计划。可先手动执行一次，也可直接设置每天或每周的固定时间。
                        </p>
                      )}
                      {plans.map(plan => (
                        <div className={s.entry} key={plan.id}>
                          <strong>{plan.name}</strong>
                          <p className={s.hint}>
                            {plan.weekday == null ? '每天' : '每' + weekdays[plan.weekday]}{' '}
                            {plan.clock} · {plan.timezone} ·{' '}
                            {plan.enabled ? '下次 ' + stamp(plan.next) : '已暂停'}
                          </p>
                          <p>{plan.instruction}</p>
                          {plan.source && plan.source !== project.source && (
                            <Link href={sourceHref(plan.source)}>关联话题</Link>
                          )}
                          {plan.files.length > 0 && (
                            <p className={s.hint}>
                              只读材料 ·{' '}
                              {plan.files
                                .map(id => files.find(f => f.id === id)?.name ?? '文件不可用')
                                .join('、')}
                            </p>
                          )}
                          {plan.error && <p className={s.hint}>{plan.error}</p>}
                          {!readOnly && !project.archived && (
                            <div className={s.actions}>
                              <button
                                disabled={busy || running}
                                onClick={() => planAction(plan, 'trial')}
                              >
                                试跑并保存
                              </button>
                              <button onClick={() => open({ type: 'task', plan })}>编辑</button>
                              <button
                                disabled={busy}
                                onClick={() => planAction(plan, plan.enabled ? 'pause' : 'resume')}
                              >
                                {plan.enabled ? '暂停' : '启用'}
                              </button>
                              <button disabled={busy} onClick={() => planAction(plan, 'cancel')}>
                                取消计划
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                      {plans.length > 0 && <Link href="/calendar">在日历中查看排期</Link>}
                    </section>
                    {fileBox(
                      '项目文件',
                      files.filter(f => f.project === pid && !f.archived),
                      project.id,
                      !project.archived
                    )}
                    <section className={s.card}>
                      <h2>执行记录</h2>
                      {!history.length && <p className={s.hint}>暂无执行记录。</p>}
                      {history.map(run => (
                        <RunEntry
                          key={run.id}
                          run={run}
                          pid={project.id}
                          files={files}
                          showFile={showFile}
                        />
                      ))}
                      {history.length > 0 && history.length % 30 === 0 && (
                        <button
                          onClick={() => {
                            void api<Run[]>(
                              '/items/' +
                                pid +
                                '/runs?before=' +
                                history[history.length - 1].started
                            )
                              .then(rows => {
                                if (!rows.length) setError('已到最早记录。')
                                else
                                  setRuns(prev =>
                                    prev?.pid === project.id
                                      ? { pid: project.id, list: [...prev.list, ...rows] }
                                      : prev
                                  )
                              })
                              .catch(err => setError(err.message))
                          }}
                        >
                          更早的记录
                        </button>
                      )}
                    </section>
                  </article>
                )}
              </div>
              {archive &&
                fileBox(
                  '归档文件',
                  files.filter(f => !!f.archived),
                  null,
                  false
                )}
            </>
          )}
        </>
      )}
      {visiblePanel && (
        <Dialog title={title(visiblePanel)} error={error} busy={busy} onClose={() => open(null)}>
          {visiblePanel.type === 'workspace' && (
            <form
              onSubmit={e => {
                e.preventDefault()
                const name = String(new FormData(e.currentTarget).get('name'))
                void save(async () => {
                  const ws = await saveWorkspace({ name })
                  await selectWorkspace(
                    ws.workspace_id,
                    query.get('plan') === '1' ? planDestination(query) : '/projects'
                  )
                })
              }}
            >
              <label>
                工作区名称
                <input name="name" required maxLength={100} />
              </label>
              <p className={s.hint}>DT 将创建独立的内部存储。外部文件需手动选择并导入。</p>
              <button disabled={busy} className={s.primary}>
                创建并进入
              </button>
            </form>
          )}
          {visiblePanel.type === 'project' && (
            <ProjectEditor project={visiblePanel.project} busy={busy} save={save} />
          )}
          {visiblePanel.type === 'task' && data && (
            <TaskEditor
              data={data}
              initialProject={visiblePanel.pid}
              manual={visiblePanel.manual}
              plan={visiblePanel.plan}
              initialTask={visiblePanel.prefill ? (query.get('task') ?? '') : ''}
              draft={visiblePanel.prefill ? data.draft : null}
              source={visiblePanel.prefill ? (query.get('source') ?? '') : ''}
              save={save}
              busy={busy}
            />
          )}
          {visiblePanel.type === 'file' && (
            <FileEditor
              project={visiblePanel.pid}
              original={visiblePanel.file}
              initialVersion={visiblePanel.version}
              readOnly={
                readOnly || !!data?.projects.some(p => p.id === visiblePanel.pid && p.archived)
              }
              save={save}
              busy={busy}
            />
          )}
          {visiblePanel.type === 'confirm' && (
            <>
              <p>{visiblePanel.text}</p>
              <button
                className={s.danger}
                disabled={busy}
                onClick={() => void save(visiblePanel.work)}
              >
                确认{visiblePanel.title}
              </button>
            </>
          )}
        </Dialog>
      )}
    </FeaturePage>
  )
}

function sourceHref(source: string) {
  return source.startsWith('chat:')
    ? '/chat/' + encodeURIComponent(source.slice(5))
    : '/lifelong?source=' + encodeURIComponent(source)
}

function planDestination(query: URLSearchParams) {
  const next = new URLSearchParams({
    plan: '1',
    task: query.get('task') || '',
    source: query.get('source') || '',
  })
  return '/projects?' + next
}

const runLabel = { ok: '完成', running: '执行中', error: '失败', skipped: '已跳过' }
function RunEntry({
  run,
  pid,
  files,
  showFile,
}: {
  run: Run
  pid: string
  files: ProjectFile[]
  showFile: (f: ProjectFile, v?: number) => void
}) {
  const [proposal, setProposal] = useState('')
  const draft = files.find(f => f.id === run.draft)
  return (
    <details className={s.entry}>
      <summary>
        {stamp(run.started)} · {runLabel[run.status]} · {run.name}
      </summary>
      <p className={s.hint}>
        {run.due ? '原定 ' + stamp(run.due) : '手动执行'} · {run.instruction}
      </p>
      <p>{run.summary}</p>
      {run.questions && <p>待确认 · {run.questions}</p>}
      {draft && (
        <button onClick={() => showFile(draft, run.draft_version ?? undefined)}>
          打开本轮成果 · v{run.draft_version}
        </button>
      )}
      {run.has_proposal > 0 && (
        <button
          onClick={() =>
            void api<{ proposal: string }>('/items/' + pid + '/runs/' + run.id)
              .then(r => setProposal(r.proposal))
              .catch(e => setProposal(e.message))
          }
        >
          查看未写入的建议
        </button>
      )}
      {proposal && <p>{proposal}</p>}
      <div className={s.actions}>
        {Object.entries(run.versions).map(([id, v]) => {
          const file = files.find(f => f.id === id)
          return file ? (
            <button key={id} onClick={() => showFile(file, v)}>
              {file.name} · v{v}
            </button>
          ) : null
        })}
      </div>
    </details>
  )
}

function ArchiveLinks({
  workspaces,
  change,
}: {
  workspaces: ChatWorkspaceRegistration[]
  change: React.Dispatch<React.SetStateAction<number>>
}) {
  const [courses, setCourses] = useState<ReactNode[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    void Promise.allSettled([fetchMasteryTopicIndex({ status: 'all' }), listEnglish()]).then(
      ([topics, english]) => {
        if (!live) return
        if (topics.status === 'rejected' || english.status === 'rejected')
          setError('部分课程暂时无法读取。')
        setCourses([
          ...(topics.status === 'fulfilled'
            ? topics.value
                .filter(t => t.status === 'archived')
                .map(t => (
                  <Link key={t.path_id} href={masteryTopicRoute(t.path_id)}>
                    {t.name}
                  </Link>
                ))
            : []),
          ...(english.status === 'fulfilled'
            ? english.value
                .filter(t => t.archived)
                .map(t => (
                  <Link key={t.id} href={englishCourseRoute(t.id)}>
                    {t.title}
                  </Link>
                ))
            : []),
        ])
      }
    )
    return () => {
      live = false
    }
  }, [])
  return (
    <section className={s.card}>
      <div className={s.row}>
        <h2>其他归档</h2>
        <Link href="/lifelong?archive=1">查阅已结束话题 →</Link>
      </div>
      <div className={s.actions}>本区课程 {courses.length ? courses : <small>暂无归档</small>}</div>
      {workspaces
        .filter(w => w.archived && w.follows_root)
        .map(w => (
          <div key={w.workspace_id} className={s.row}>
            <button onClick={() => void selectWorkspace(w.workspace_id, '/projects?archive=1')}>
              <FolderOpen size={15} />
              {w.display_name}
            </button>
            <button
              onClick={() =>
                void saveWorkspace({ archived: false }, w.workspace_id)
                  .then(() => change(v => v + 1))
                  .catch(e => setError(e.message))
              }
            >
              恢复工作区
            </button>
          </div>
        ))}
      <Link href="/settings/workspace">管理工作区</Link>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
