import { requestBlob, requestJson } from '@/shared/api/client'
import type { LLMSelection } from '@/features/chat/model/protocol'

export interface ProjectSummary {
  kp_id: string
  name: string
  removed: boolean
  closed: boolean
}

export interface ProjectVersion {
  id: string
  name: string
  created_at: number
  files: { name: string; size: number }[]
  score: number | null
  anchor_count?: number
  feedback: string
}

type Post = { role: 'user' | 'assistant'; content: string }
export type MainPost = Post & { id: string }
export interface ProjectState {
  revision: number
  companion?: string
  name: string
  question: string
  reviewable: boolean
  removed: boolean
  archived: boolean
  summary?: string
  closed: boolean
  mastered: boolean
  review_version_id: string | null
  messages: (Post & { version_id?: string; action?: 'chat' | 'grade' })[]
  versions: ProjectVersion[]
}

export type ProjectAction =
  | { action: 'companion'; companion: string }
  | {
      action: 'chat' | 'grade'
      version_id?: string
      message: string
      main_ids: string[]
      llm_selection?: LLMSelection
    }
  | { action: 'master' | 'delete'; version_id: string }
  | { action: 'revoke' | 'close' | 'reopen' }

const base = (pathId: string) => '/api/mastery-paths/projects/' + encodeURIComponent(pathId)

export function listCourseProjects(pathId: string, signal: AbortSignal) {
  return requestJson<{ projects: ProjectSummary[] }>(base(pathId), { cache: 'no-store', signal })
}

export function courseProject(pathId: string, kpId: string) {
  const path = base(pathId) + '/' + encodeURIComponent(kpId)
  return {
    get: (signal?: AbortSignal) => requestJson<ProjectState>(path, { cache: 'no-store', signal }),
    history: (before?: string) =>
      requestJson<{ messages: MainPost[]; has_more: boolean }>(
        path + '/main' + (before ? '?before=' + encodeURIComponent(before) : ''),
        { cache: 'no-store' }
      ),
    update: (revision: number, action: ProjectAction) =>
      requestJson<ProjectState>(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision, ...action }),
      }),
    upload(revision: number, name: string, files: File[]) {
      const body = new FormData()
      body.set('revision', String(revision))
      if (name.trim()) body.set('name', name.trim())
      for (const file of files) body.append('files', file)
      return requestJson<ProjectState>(path + '/upload', { method: 'POST', body })
    },
    async download(version: ProjectVersion, index: number) {
      const file = await requestBlob(
        path + '/' + encodeURIComponent(version.id) + '/files/' + index,
        {
          cache: 'no-store',
        }
      )
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = version.files[index].name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    },
  }
}

export type ProjectClient = ReturnType<typeof courseProject>
