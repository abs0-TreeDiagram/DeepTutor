import { apiFetch, apiUrl } from '@/shared/api/client'
import type { ExecutionPolicy } from '@/lib/execution-policy'

export type Project = {
  id: string
  name: string
  goal: string
  source: string
  archived: number
  updated: number
  revision: number
}

export type ProjectFile = {
  id: string
  project: string | null
  name: string
  version: number
  updated: number
  archived: number
  kind: 'file' | 'tracking' | 'draft'
  editable: number
  readable: number
  size: number
}

export type Copy = ProjectFile & {
  selected: number
  body: string
  history: { version: number; created: number; author: string }[]
}

export type Plan = {
  session_id?: string
  execution_policy?: ExecutionPolicy
  last?: number | null
  source?: string
  id: string
  project: string
  name: string
  instruction: string
  clock: string
  timezone: string
  weekday: number | null
  gap_hours: number
  files: string[]
  enabled: boolean
  next: number | null
  error: string | null
}

export type Run = {
  id: string
  plan: string | null
  name: string
  status: 'running' | 'ok' | 'skipped' | 'error'
  instruction: string
  due: number | null
  started: number
  finished: number | null
  summary: string
  questions: string
  draft: string
  draft_version: number | null
  versions: Record<string, number>
  has_proposal: number
}

export type Overview = {
  draft?:
    | (Pick<Plan, 'id' | 'name' | 'instruction' | 'clock' | 'timezone' | 'weekday' | 'source'> & {
        project: string | null
      })
    | null
  projects: Project[]
  files: ProjectFile[]
  folders?: { project: string; name: string }[]
  plans: Plan[]
  archived: boolean
}

async function request(path: string, method = 'GET', body?: unknown) {
  const form = body instanceof FormData
  const response = await apiFetch(apiUrl('/api/projects' + path), {
    method,
    cache: 'no-store',
    ...(body === undefined
      ? {}
      : form
        ? { body }
        : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  })
  if (!response.ok) {
    const detail = (await response.json().catch(() => null))?.detail
    throw new Error(
      typeof detail === 'string' && detail !== 'Not Found'
        ? detail
        : response.status === 404
          ? '项目功能不可用。请检查日历模块是否已启用。'
          : response.status === 422
            ? '请检查名称、时间和输入长度。'
            : '请求失败，请稍后重试。'
    )
  }
  return response
}

export async function api<T = { id: string }>(
  path: string,
  method?: string,
  body?: unknown
): Promise<T> {
  return (await request(path, method, body)).json()
}

export function upload(file: File, project: string | null, original?: ProjectFile, folder = '') {
  const params = new URLSearchParams()
  if (project) params.set('project', project)
  if (folder) params.set('folder', folder)
  if (original) {
    params.set('file_id', original.id)
    params.set('version', String(original.version))
  }
  const form = new FormData()
  form.append('file', file)
  return api('/files?' + params, 'POST', form)
}

export async function download(file: Copy) {
  const response = await request('/files/' + file.id + '?download=true&version=' + file.selected)
  const url = URL.createObjectURL(await response.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = file.name.split('/').pop() || file.name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

export function stamp(ms: number | null) {
  return ms
    ? new Date(ms).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '暂无'
}
export const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export function eligibleFiles(files: ProjectFile[], project: string) {
  return files.filter(
    f => !f.archived && f.kind !== 'tracking' && (!f.project || f.project === project)
  )
}
