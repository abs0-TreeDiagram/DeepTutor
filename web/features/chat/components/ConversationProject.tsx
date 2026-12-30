'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { CalendarClock, FolderOpen, FolderPen } from 'lucide-react'
import Link from 'next/link'
import { apiFetch } from '@/shared/api/client'
import { scopedUrl } from '@/lib/workspace-scope'
import { ConversationSchedules } from '@/features/projects/ConversationSchedules'
import { Dialog } from '@/features/projects/Editors'
import s from '@/features/projects/projects.module.css'

type Choice = { id: string; name: string }
type Selection = { project: string; projects: Choice[]; archived: boolean }
type Scope = { sid?: string | null; workspace: string; sessionKey: string; enabled: boolean }

export function useConversationProject({ sid, workspace, sessionKey, enabled }: Scope) {
  const key = JSON.stringify([workspace, sid || sessionKey])
  const [state, setState] = useState<Selection & { key: string }>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const version = useRef(0)
  const current = enabled && state?.key === key ? state : undefined
  const url = scopedUrl('/api/projects/selection', workspace)
  const load = useCallback(async () => {
    const request = ++version.current
    try {
      const response = await apiFetch(url + '&session_id=' + encodeURIComponent(sid || ''), {
        cache: 'no-store',
      })
      if (!response.ok) {
        if (request === version.current && [400, 403, 404].includes(response.status))
          setState(undefined)
        else if (request === version.current) setError('读取项目失败，请重试。')
        return
      }
      const data: Selection = await response.json()
      if (request !== version.current) return
      setState(old => {
        const draft = !sid && old?.key === key && data.projects.some(p => p.id === old.project)
        return { ...data, key, project: draft ? old.project : data.project }
      })
      setError('')
    } catch {
      if (request === version.current) setError('读取项目失败，请重试。')
    }
  }, [key, url, sid])
  useEffect(() => {
    setError('')
    setSaving(false)
    if (!enabled) return
    void load()
    return () => {
      version.current++
    }
  }, [enabled, load])
  useEffect(() => {
    if (!enabled || saving) return
    const refresh = () => void load()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [enabled, saving, load])

  async function choose(project: string, name?: string) {
    if (!current || saving) return false
    const request = ++version.current
    setSaving(true)
    setError('')
    try {
      let projects = current.projects
      if (name) {
        const response = await apiFetch(scopedUrl('/api/projects', workspace), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.detail || '创建项目失败。')
        project = result.id
        projects = [{ id: project, name }, ...projects]
      }
      if (sid) {
        const response = await apiFetch(url, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session_id: sid, project }),
        })
        if (!response.ok) throw new Error((await response.json()).detail || '切换项目失败。')
      }
      if (request === version.current) setState({ ...current, projects, project })
      return true
    } catch (e) {
      if (request === version.current) setError((e as Error).message)
      return false
    } finally {
      if (request === version.current) setSaving(false)
    }
  }
  return { current, saving, choose, error, load, key, sid, workspace }
}

export function ConversationProject({
  selection,
  disabled,
  hasMessages,
  scheduleRequest,
}: {
  selection: ReturnType<typeof useConversationProject>
  disabled: boolean
  hasMessages?: boolean
  scheduleRequest?: string
}) {
  const { current, sid, workspace, choose, error, saving, load } = selection
  const [creating, create] = useState(false)
  const [schedule, showSchedule] = useState(false)
  const [draft, setDraft] = useState('')
  const lifelong = sid?.startsWith('life_')
  useEffect(() => {
    if (sid && !lifelong && scheduleRequest !== undefined) {
      setDraft(scheduleRequest)
      showSchedule(true)
    }
  }, [sid, lifelong, scheduleRequest])
  if (!current || current.archived)
    return error ? (
      <button
        type="button"
        className="text-xs text-[var(--muted-foreground)]"
        onClick={() => void load()}
      >
        {error}
      </button>
    ) : null
  const hint =
    '选中项目后，导师可以读写、移动项目文件或将其放入回收站。代码执行遵循当前对话的审批策略。'
  return (
    <div
      className={`mx-auto flex w-full shrink-0 items-center gap-2 px-5 py-1 text-xs text-[var(--muted-foreground)] ${hasMessages ? 'max-w-[960px]' : 'max-w-[768px]'}`}
    >
      <label
        title={hint}
        className="flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-[var(--muted)]"
      >
        <FolderPen size={14} className="shrink-0" />
        <select
          aria-label="当前工作项目"
          value={current.project}
          disabled={disabled || saving}
          className="max-w-[min(34vw,220px)] truncate bg-transparent disabled:opacity-60"
          onChange={e => (e.target.value === '+' ? create(true) : void choose(e.target.value))}
        >
          <option value="">未选择项目</option>
          {current.projects.map(p => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value="+">＋ 新建项目</option>
        </select>
      </label>
      {current.project && (
        <Link
          href={scopedUrl('/projects?project=' + current.project, workspace)}
          className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 hover:bg-[var(--muted)]"
        >
          <FolderOpen size={14} /> 文件
        </Link>
      )}
      {sid && !lifelong && (
        <button
          type="button"
          onClick={() => showSchedule(true)}
          className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 hover:bg-[var(--muted)]"
        >
          <CalendarClock size={14} /> 安排任务
        </button>
      )}
      {saving && <span role="status">正在保存…</span>}
      {!creating && error && (
        <button type="button" className="text-[var(--destructive)]" onClick={() => void load()}>
          {error} 点击刷新
        </button>
      )}
      {creating && (
        <div className={s.surface}>
          <Dialog title="新建并选用项目" error={error} busy={saving} onClose={() => create(false)}>
            <form
              onSubmit={event => {
                event.preventDefault()
                const name = String(new FormData(event.currentTarget).get('name') || '').trim()
                if (name)
                  void choose('', name).then(ok => {
                    if (ok) create(false)
                  })
              }}
            >
              <label>
                项目名称
                <input name="name" required pattern=".*\S.*" maxLength={100} autoFocus />
              </label>
              <p>{hint}</p>
              <button type="submit" className={s.primary} disabled={saving}>
                创建并选用
              </button>
            </form>
          </Dialog>
        </div>
      )}
      {schedule && sid && !lifelong && (
        <ConversationSchedules
          sessionId={sid}
          projectId={current.project}
          draft={draft}
          onClose={() => {
            showSchedule(false)
            setDraft('')
          }}
        />
      )}
    </div>
  )
}
