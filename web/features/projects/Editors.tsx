import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Download, X } from 'lucide-react'
import {
  api,
  download,
  eligibleFiles,
  stamp,
  upload,
  weekdays,
  type Copy,
  type Overview,
  type Plan,
  type Project,
  type ProjectFile,
} from './api'
import s from './projects.module.css'

export type Save = (work: () => Promise<void | string>) => Promise<void>
type Editor = { save: Save; busy: boolean }

export function Dialog({
  title,
  onClose,
  busy,
  error,
  children,
}: {
  title: string
  onClose: () => void
  busy: boolean
  error: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dlg = ref.current!
    dlg.showModal()
    return () => dlg.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={s.dialog}
      onCancel={event => {
        event.preventDefault()
        if (!busy) onClose()
      }}
    >
      <header className={s.row}>
        <h2>{title}</h2>
        <button type="button" onClick={onClose} disabled={busy} aria-label="关闭">
          <X size={17} />
        </button>
      </header>
      {children}
      {error && (
        <p className={s.error} role="alert">
          {error}
        </p>
      )}
    </dialog>
  )
}

export function ProjectEditor({ project, save, busy }: Editor & { project?: Project }) {
  return (
    <form
      onSubmit={event => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        void save(async () => {
          const result = await api(
            project ? '/items/' + project.id : '',
            project ? 'PATCH' : 'POST',
            {
              name: data.get('name'),
              goal: data.get('goal'),
              revision: project?.revision,
            }
          )
          return result.id
        })
      }}
    >
      <label>
        项目名称
        <input name="name" defaultValue={project?.name} required maxLength={100} />
      </label>
      <label>
        项目目标与指令
        <textarea
          name="goal"
          defaultValue={project?.goal}
          rows={5}
          maxLength={6000}
          placeholder="例如，每周整理一次错题。更新前先读追踪文档，按章节保存笔记。"
        />
      </label>
      <button className={s.primary} disabled={busy}>
        {project ? '保存' : '创建项目'}
      </button>
    </form>
  )
}

export function TaskEditor({
  data,
  initialProject,
  initialTask = '',
  draft,
  source = '',
  plan,
  manual = false,
  save,
  busy,
}: Editor & {
  data: Overview
  initialProject?: string
  initialTask?: string
  draft?: Overview['draft']
  source?: string
  plan?: Plan
  manual?: boolean
}) {
  const [pid, setPid] = useState(plan?.project ?? initialProject ?? '')
  const [name, setName] = useState(plan?.name ?? draft?.name ?? initialTask.trim().slice(0, 48))
  const [instruction, setInstruction] = useState(
    plan?.instruction ?? draft?.instruction ?? initialTask
  )
  const [files, setFiles] = useState(plan?.files ?? [])
  const [day, setDay] = useState(String(plan?.weekday ?? draft?.weekday ?? ''))
  const [clock, setClock] = useState(plan?.clock ?? draft?.clock ?? '09:00')
  const tz =
    plan?.timezone ||
    draft?.timezone ||
    Intl.DateTimeFormat().resolvedOptions().timeZone ||
    'Asia/Shanghai'
  const [gap, setGap] = useState(plan?.gap_hours ?? 4)
  const available = eligibleFiles(data.files, pid)
  const chosen = available.filter(f => f.readable && files.includes(f.id))
  const invalid = files.length !== chosen.length
  const run = async () => {
    const task = { name, instruction, files: chosen.map(f => f.id) }
    const base = '/items/' + pid
    if (manual) {
      await api(base + '/run', 'POST', task)
      return pid
    }
    const payload = {
      ...task,
      clock,
      timezone: tz,
      weekday: day === '' ? null : Number(day),
      gap_hours: gap,
      draft: draft?.id,
      source: plan?.source || draft?.source || source,
    }
    if (!pid)
      return (
        await api('', 'POST', { name, goal: instruction, source: payload.source, plan: payload })
      ).id
    await api(base + '/plans' + (plan ? '/' + plan.id : ''), plan ? 'PUT' : 'POST', payload)
    return pid
  }
  return (
    <form
      onSubmit={e => {
        e.preventDefault()
        void save(run)
      }}
    >
      {!plan && !manual && (
        <label>
          所属项目
          <select
            value={pid}
            onChange={e => {
              const id = e.target.value
              setPid(id)
              setFiles(
                eligibleFiles(data.files, id)
                  .filter(f => files.includes(f.id))
                  .map(f => f.id)
              )
            }}
          >
            <option value="">同时新建同名项目</option>
            {data.projects
              .filter(p => !p.archived)
              .map(p => (
                <option value={p.id} key={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
      )}
      <label>
        {manual ? '任务名称' : '计划名称'}
        <input required maxLength={100} value={name} onChange={e => setName(e.target.value)} />
      </label>
      <label>
        执行内容
        <textarea
          required
          maxLength={6000}
          rows={4}
          value={instruction}
          placeholder="例如，对照新版课件校对讲义，列出受影响的段落并保存修订稿。"
          onChange={e => setInstruction(e.target.value)}
        />
      </label>
      {!manual && (
        <>
          <div className={s.grid}>
            <label>
              周期
              <select value={day} onChange={e => setDay(e.target.value)}>
                <option value="">每天</option>
                {weekdays.map((d, i) => (
                  <option key={d} value={i}>
                    每{d}
                  </option>
                ))}
              </select>
            </label>
            <label>
              执行时间
              <input type="time" required value={clock} onChange={e => setClock(e.target.value)} />
            </label>
            <label>
              最短间隔（小时）
              <input
                type="number"
                min="0"
                max="23"
                required
                value={gap}
                onChange={e => setGap(Number(e.target.value))}
              />
            </label>
          </div>
          <p className={s.hint}>
            按 {tz} 时间执行。停服后只补最近一轮，距下轮不足 {gap} 小时则跳过。
          </p>
        </>
      )}
      <fieldset>
        <legend>授权只读材料（最多 12 份）</legend>
        {available.length === 0 && <p className={s.hint}>可先导入共享文件，或在项目中创建文档。</p>}
        {available.map(f => (
          <label className={s.check} key={f.id}>
            <input
              type="checkbox"
              checked={files.includes(f.id)}
              disabled={!f.readable || (!files.includes(f.id) && files.length >= 12)}
              onChange={e =>
                setFiles(e.target.checked ? [...files, f.id] : files.filter(id => id !== f.id))
              }
            />
            {f.name} · {f.project ? '项目' : '共享'} · v{f.version}
            {!f.readable ? '（无可读文字）' : ''}
          </label>
        ))}
        {invalid && <p className={s.error}>部分原材料已归档或无法读取，保存时将移除。</p>}
      </fieldset>
      <p className={s.hint}>
        导师会读取目标、追踪文档及所选资料的最新文字，长文会节选。重复执行时可续写本计划草稿。仅在项目内保存成果和进展。
      </p>
      <button className={s.primary} disabled={busy || !name.trim() || !instruction.trim()}>
        {busy
          ? manual
            ? '执行中…'
            : '保存中…'
          : manual
            ? '执行并保存结果'
            : plan
              ? '保存计划'
              : pid
                ? '启用计划'
                : '创建项目并启用计划'}
      </button>
    </form>
  )
}

export function FileEditor({
  project,
  folder,
  original,
  initialVersion,
  readOnly,
  save,
  busy,
}: Editor & {
  project: string | null
  folder?: string
  original?: ProjectFile
  initialVersion?: number
  readOnly: boolean
}) {
  const [copy, setCopy] = useState<Copy | null>(null)
  const [selected, setSelected] = useState(initialVersion ?? original?.version)
  const [body, setBody] = useState('')
  const [name, setName] = useState(original?.name ?? (folder ? folder + '/' : ''))
  const [notice, setNotice] = useState('')
  const [other, setOther] = useState(false)
  const [confirm, setConfirm] = useState<'delete' | 'archive' | null>(null)
  const [loading, setLoading] = useState(!!original)
  const dirty = body !== (copy?.body ?? '')
  const archived = !!(copy ?? original)?.archived
  const latest = !original || copy?.selected === copy?.version
  const editable = !readOnly && !archived && latest && (!original || !!copy?.editable)
  useEffect(() => {
    if (!original) return
    let live = true
    void api<Copy>('/files/' + original.id + '?version=' + selected)
      .then(value => {
        if (live) {
          setCopy(value)
          setBody(value.body)
          setLoading(false)
        }
      })
      .catch(err => {
        if (live) {
          setNotice(err.message)
          setLoading(false)
        }
      })
    return () => {
      live = false
    }
  }, [original, selected])
  if (loading) return <p>正在读取文件…</p>
  if (original && !copy) return <p role="alert">{notice}</p>
  const current = copy ?? original
  const path = '/files/' + current?.id
  function archive() {
    void save(async () => {
      await api(path, 'PATCH', { version: current?.version, archived: !archived })
    })
  }
  return (
    <form
      onSubmit={e => {
        e.preventDefault()
        if (!editable || busy) return
        void save(async () => {
          await api('/files', 'PUT', {
            name,
            body,
            project,
            file_id: other ? undefined : copy?.id,
            version: other ? undefined : copy?.version,
          })
        })
      }}
    >
      {copy && (
        <div className={s.actions}>
          <select
            value={copy.selected}
            aria-label="版本"
            disabled={dirty || busy}
            onChange={e => {
              setLoading(true)
              setSelected(Number(e.target.value))
              setConfirm(null)
            }}
          >
            {copy.history.map(v => (
              <option value={v.version} key={v.version}>
                v{v.version} · {stamp(v.created)} · {v.author === 'assistant' ? '导师' : '我'}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void download(copy).catch(err => setNotice(err.message))}
          >
            <Download size={14} />
            导出此版
          </button>
          {latest && !readOnly && !archived && copy.kind === 'file' && !dirty && (
            <label className={s.upload}>
              替换新版
              <input
                type="file"
                disabled={busy}
                onChange={e => {
                  const file = e.target.files?.[0]
                  if (file)
                    void save(async () => {
                      await upload(file, project, copy)
                    })
                }}
              />
            </label>
          )}
        </div>
      )}
      {(!original || other) && (
        <label>
          {project ? '文件路径' : '文件名'}
          <input
            required
            placeholder="例如，整理笔记.md"
            value={name}
            maxLength={project ? 500 : 150}
            onChange={e => setName(e.target.value)}
          />
        </label>
      )}
      {(!original || other) && project && (
        <p className={s.hint}>用 / 分隔各层文件夹，例如「笔记/第一章.md」。</p>
      )}
      {copy && !copy.editable && (
        <p className={s.hint}>
          {copy.body
            ? '仅预览提取出的文字，完整内容请导出查看。'
            : '未提取到文字，可导出原件查看。'}
        </p>
      )}
      {(editable || body) && (
        <textarea
          aria-label="文档内容"
          className={s.editor}
          value={body}
          readOnly={!editable}
          rows={16}
          onChange={e => setBody(e.target.value)}
        />
      )}
      {notice && <p role="alert">{notice}</p>}
      <div className={s.actions}>
        {editable && (
          <button className={s.primary} disabled={busy || (!dirty && !!copy && !other)}>
            {copy && !other ? '保存新版' : '保存文件'}
          </button>
        )}
        {copy && editable && dirty && !other && (
          <button
            type="button"
            onClick={() => {
              setOther(true)
              const start = copy.name.lastIndexOf('/') + 1
              setName(copy.name.slice(0, start) + '副本-' + copy.name.slice(start))
            }}
          >
            另存为
          </button>
        )}
        {copy && latest && !readOnly && !dirty && !confirm && (
          <button
            type="button"
            disabled={busy}
            onClick={() => (archived ? archive() : setConfirm('archive'))}
          >
            {archived ? '恢复文件' : '移入回收站'}
          </button>
        )}
        {copy && latest && !readOnly && archived && !confirm && (
          <button type="button" disabled={busy} onClick={() => setConfirm('delete')}>
            永久删除
          </button>
        )}
        {confirm && (
          <>
            <p>
              {confirm === 'archive'
                ? '文件可从回收站恢复。直接引用该文件的旧计划会暂停，恢复后需手动启用。'
                : '将永久删除该文件的全部内部版本。'}
            </p>
            <button
              type="button"
              className={s.danger}
              disabled={busy}
              onClick={() =>
                confirm === 'archive'
                  ? archive()
                  : void save(async () => {
                      await api(path + '?version=' + copy?.version, 'DELETE')
                    })
              }
            >
              {confirm === 'archive' ? '确认移入回收站' : '确认删除'}
            </button>
            <button type="button" onClick={() => setConfirm(null)}>
              返回
            </button>
          </>
        )}
      </div>
    </form>
  )
}
