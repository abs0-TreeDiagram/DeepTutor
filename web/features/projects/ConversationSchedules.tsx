import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  executionPolicies,
  policyDetails,
  policyLabels,
  type ExecutionPolicy,
} from '@/lib/execution-policy'
import { Dialog } from './Editors'
import { api, stamp, weekdays, type Overview, type Plan, type Project } from './api'
import s from './projects.module.css'

type Props = {
  sessionId: string
  projectId?: string | null
  onClose: () => void
  embedded?: boolean
  draft?: string
}
type Proposal = NonNullable<Overview['draft']>
type FormState = { plan?: Plan; proposal?: Proposal }
type Plans = { plans: Plan[]; draft?: Proposal | null }
type Selection = { projects: Pick<Project, 'id' | 'name'>[]; archived: boolean; project: string }
type Action = 'pause' | 'resume' | 'cancel' | 'trial'

export function ConversationSchedules(props: Props) {
  return <Schedules key={props.sessionId + ':' + (props.draft || '')} {...props} />
}

function Schedules({ sessionId, projectId, onClose, embedded, draft }: Props) {
  const { t } = useTranslation()
  const path = '/sessions/' + encodeURIComponent(sessionId) + '/plans'
  const [plans, setPlans] = useState<Plan[]>()
  const [selection, setSelection] = useState<Selection>()
  const [editor, setEditor] = useState<FormState>()
  const [remove, setRemove] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    if (!sessionId) return
    let live = true
    const token = draft && !reload ? '?draft=' + encodeURIComponent(draft) : ''
    void Promise.all([
      api<Plans>(path + token),
      api<Selection>('/selection?session_id=' + encodeURIComponent(sessionId)),
    ])
      .then(([result, overview]) => {
        if (!live) return
        if (overview.archived) {
          setError('当前工作区已归档，请恢复后再安排任务。')
          return
        }
        setSelection(overview)
        setPlans(result.plans)
        if (token) {
          if (result.draft) setEditor({ proposal: result.draft })
          else setError('计划草案已使用或过期，请查看当前对话的任务。')
        } else if (!reload && !result.plans.length) setEditor({})
      })
      .catch(err => {
        if (live) setError(err.message)
      })
    return () => {
      live = false
    }
  }, [path, draft, sessionId, reload])

  function edit(next?: FormState) {
    setError('')
    setMessage('')
    setRemove('')
    setEditor(next)
  }

  async function apply(work: () => Promise<string>) {
    if (busy) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const notice = await work()
      edit()
      setMessage(notice)
      setPlans(undefined)
      setReload(value => value + 1)
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试。')
    } finally {
      setBusy(false)
    }
  }

  function action(plan: Plan, verb: Action) {
    void apply(async () => {
      const result = await api<{ status: string; error?: string }>(
        path + '/' + plan.id + '/' + verb,
        'POST'
      )
      if (result.status !== 'ok') throw new Error(result.error || '任务未能执行。')
      if (verb === 'trial') {
        window.dispatchEvent(new CustomEvent('dt:session-plan-complete', { detail: { sessionId } }))
      }
      return {
        pause: '任务已暂停。',
        resume: '任务已启用。',
        cancel: '任务已删除。',
        trial: '已执行，请在当前对话中查看结果。',
      }[verb]
    })
  }

  const content = (
    <div className={s.stack}>
      {!sessionId ? (
        <p className={s.hint}>请先发送一条消息，再为这段对话安排任务。</p>
      ) : !plans || !selection ? (
        error ? (
          <button
            onClick={() => {
              setError('')
              setReload(i => i + 1)
            }}
          >
            重新读取
          </button>
        ) : (
          <p role="status">正在读取定时任务…</p>
        )
      ) : editor ? (
        <ScheduleForm
          {...editor}
          projectId={projectId ?? selection.project}
          projects={selection.projects}
          busy={busy}
          back={() => edit()}
          save={payload =>
            void apply(async () => {
              await api(
                path + (editor.plan ? '/' + editor.plan.id : ''),
                editor.plan ? 'PUT' : 'POST',
                payload
              )
              return editor.plan ? '已保存修改。' : '任务已启用。'
            })
          }
        />
      ) : (
        <>
          <div className={s.row}>
            <span className={s.hint}>本对话共 {plans.length} 项任务</span>
            <button className={s.primary} disabled={busy} onClick={() => edit({})}>
              <Plus size={14} />
              新建任务
            </button>
          </div>
          {plans.map(plan => {
            const project = selection.projects.find(p => p.id === plan.project)
            const unavailable = !!plan.project && !project
            return (
              <section key={plan.id} className={s.entry}>
                <div className={s.row}>
                  <strong>{plan.name}</strong>
                  <small>{plan.enabled ? '下次 ' + stamp(plan.next) : '已暂停'}</small>
                </div>
                <span className={s.hint}>
                  {plan.weekday == null ? '每天' : '每' + weekdays[plan.weekday]} {plan.clock}
                  {' · '}
                  {plan.timezone}
                  {' · '}
                  {plan.project ? project?.name || '项目不可用' : '无项目'}
                  {' · '}
                  <span className={plan.execution_policy === 'full' ? s.danger : undefined}>
                    {t(policyLabels[plan.execution_policy ?? 'auto'])}
                  </span>
                </span>
                <p>{plan.instruction}</p>
                {plan.last && <small>最近执行于 {stamp(plan.last)}</small>}
                {plan.error && <p className={s.error}>{plan.error}</p>}
                {remove === plan.id ? (
                  <div className={s.actions}>
                    <p>删除这项任务？已写入的消息和文件会保留。</p>
                    <button
                      disabled={busy}
                      className={s.danger}
                      onClick={() => action(plan, 'cancel')}
                    >
                      确认删除
                    </button>
                    <button disabled={busy} onClick={() => setRemove('')}>
                      取消
                    </button>
                  </div>
                ) : (
                  <div className={s.actions}>
                    <button disabled={busy} onClick={() => edit({ plan })}>
                      编辑
                    </button>
                    <button
                      disabled={busy || (!plan.enabled && unavailable)}
                      onClick={() => action(plan, plan.enabled ? 'pause' : 'resume')}
                    >
                      {plan.enabled ? '暂停' : '启用'}
                    </button>
                    <button disabled={busy || unavailable} onClick={() => action(plan, 'trial')}>
                      立即执行
                    </button>
                    <button disabled={busy} className={s.danger} onClick={() => setRemove(plan.id)}>
                      删除
                    </button>
                  </div>
                )}
              </section>
            )
          })}
        </>
      )}
      {error && (
        <p role="alert" className={s.error}>
          {error}
        </p>
      )}
      {(busy || message) && (
        <p role="status" className={s.hint}>
          {busy ? '正在处理…' : message}
        </p>
      )}
    </div>
  )
  return (
    <div className={s.surface}>
      {embedded ? (
        <section className={s.stack} aria-label="定时任务">
          {content}
        </section>
      ) : (
        <Dialog title="定时任务" busy={busy} error="" onClose={onClose}>
          {content}
        </Dialog>
      )}
    </div>
  )
}

function ScheduleForm({
  plan,
  proposal,
  projects,
  projectId,
  save,
  busy,
  back,
}: FormState & {
  projects: Selection['projects']
  projectId?: string | null
  save: (payload: Record<string, unknown>) => void
  busy: boolean
  back: () => void
}) {
  const initial = plan || proposal
  const { t } = useTranslation()
  // Only a saved task may carry a previous grant. Never adopt a model's suggestion.
  const [policy, setPolicy] = useState<ExecutionPolicy>(plan?.execution_policy ?? 'auto')
  const [project, setProject] = useState(initial?.project ?? projectId ?? '')
  const [gap, setGap] = useState(String(plan?.gap_hours ?? 4))
  const chosen = projects.find(p => p.id === project)
  const missing = !!project && !chosen
  const timezone =
    initial?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
  return (
    <form
      className={s.schedule}
      onSubmit={event => {
        event.preventDefault()
        if (busy || missing) return
        const form = new FormData(event.currentTarget)
        const weekday = form.get('weekday')
        save({
          name: String(form.get('name')).trim(),
          instruction: String(form.get('instruction')).trim(),
          weekday: weekday === '' ? null : Number(weekday),
          clock: form.get('clock'),
          timezone,
          gap_hours: Number(gap),
          execution_policy: policy,
          project,
          draft: proposal?.id,
        })
      }}
    >
      {proposal && <p className={s.notice}>导师已拟好一份计划，确认后将在当前对话中定期执行。</p>}
      <label>
        任务名称
        <input
          name="name"
          required
          maxLength={100}
          defaultValue={initial?.name}
          placeholder="每周整理错题"
        />
      </label>
      <label>
        执行内容
        <textarea
          name="instruction"
          required
          rows={4}
          maxLength={6000}
          defaultValue={initial?.instruction}
          placeholder="整理这周讨论过的错题，更新错题集并在此处汇报。"
        />
      </label>
      <div className={s.grid}>
        <label>
          周期
          <select name="weekday" defaultValue={initial?.weekday ?? ''}>
            <option value="">每天</option>
            {weekdays.map((day, i) => (
              <option value={i} key={day}>
                每{day}
              </option>
            ))}
          </select>
        </label>
        <label>
          执行时间
          <input name="clock" type="time" required defaultValue={initial?.clock ?? '09:00'} />
        </label>
        <label>
          补做间隔（小时）
          <input
            type="number"
            min="0"
            max="23"
            required
            value={gap}
            onChange={e => setGap(e.target.value)}
          />
        </label>
      </div>
      <p className={s.hint}>
        按 {timezone} 时间执行。服务恢复后至多补做一次，距下次不足 {gap || 0} 小时则跳过补做。
      </p>
      <label>
        工作项目
        <select value={project} onChange={e => setProject(e.target.value)}>
          <option value="">无项目</option>
          {missing && (
            <option disabled value={project}>
              原项目不可用，请重新选择
            </option>
          )}
          {projects.map(p => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <p className={s.hint}>
        结果将发回本对话。
        {chosen ? '此任务可读写「' + chosen.name + '」内的文件。' : ''}
        之后切换对话中的项目不会改变本任务的选择。
      </p>
      <label>
        代码执行审批策略
        <select value={policy} onChange={e => setPolicy(e.target.value as ExecutionPolicy)}>
          {executionPolicies.map(value => (
            <option key={value} value={value}>
              {t(policyLabels[value])}
            </option>
          ))}
        </select>
      </label>
      <p className={policy === 'full' ? s.danger : s.hint}>
        本任务独立设置审批策略。{t(policyDetails[policy])}
      </p>
      <div className={s.actions}>
        <button className={s.primary} disabled={busy || missing}>
          {plan ? '保存修改' : '确认并启用'}
        </button>
        <button type="button" onClick={back} disabled={busy}>
          返回任务列表
        </button>
      </div>
    </form>
  )
}
