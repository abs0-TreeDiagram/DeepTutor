import { apiFetch, apiUrl } from './api'
import type { ProjectPolicy, TopicSourceInput, TutorialProjectSpec } from './learning-api'

export interface TutorialMaterial {
  kb: string
  path: string
}

export interface TutorialProject {
  id: string
  goal: string
  emoji: string
  sources: TutorialMaterial[]
  target: string
  instructions: string
  status: 'running' | 'paused' | 'failed' | 'plan' | 'review' | 'ready'
  stage: 'plan' | 'write' | 'revise' | 'publish'
  project_policy?: ProjectPolicy
  proposal?: {
    title: string
    scope: string
    chapters: string[]
    questions: string[]
    projects?: TutorialProjectSpec[]
  }
  message: string
  preview: boolean
  source?: TopicSourceInput
  revision: number
}

const url = (suffix: string) => apiUrl('/api/mastery-paths/tutorials' + suffix)

async function request<T>(
  suffix: string,
  body?: object,
  method = body ? 'POST' : 'GET'
): Promise<T> {
  const response = await apiFetch(url(suffix), {
    method,
    cache: 'no-store',
    ...(body
      ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }
      : {}),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new Error(typeof error.detail === 'string' ? error.detail : response.statusText)
  }
  return response.json()
}

export async function listProjects() {
  return (await request<{ projects: TutorialProject[] }>('')).projects
}

export function createProject(
  input: Pick<TutorialProject, 'goal' | 'emoji' | 'target' | 'sources' | 'project_policy'> & {
    feedback: string
  }
) {
  return request<TutorialProject>('', input)
}

export function updateProject(project: TutorialProject, action: string, feedback: string) {
  return request<TutorialProject>('/' + project.id, {
    action,
    feedback,
    revision: project.revision,
  })
}

export function removeProject(id: string) {
  return request('/' + id, undefined, 'DELETE')
}

export async function previewProject(id: string) {
  const response = await apiFetch(url('/' + id + '/preview'), { cache: 'no-store' })
  if (!response.ok) throw new Error(response.statusText)
  const object = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = object
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.click()
  setTimeout(() => URL.revokeObjectURL(object), 60000)
}
