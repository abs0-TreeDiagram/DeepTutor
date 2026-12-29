import { apiFetch, apiUrl } from './api'
import { browserStorage } from '@/shared/storage'
import { invalidateClientCache } from '@/lib/client-cache'
import type { LLMSelection } from '@/features/chat/model/protocol'

export type Scope = 'beijing' | 'shanghai' | 'culture' | 'science' | 'general'
export type Course = {
  id: string
  companion?: string
  title: string
  interests: string
  archived: boolean
  updated_at: number
  article_count: number
  term_count: number
  revision: number
  llm_selection: LLMSelection | null
}
export type Article = {
  id: string
  title: string
  kind: 'original' | 'edited' | 'pasted' | 'generated' | 'sample'
  url: string
  note: string
  word_count: number
  created_at: number
}
export type Entry = {
  id: string
  phrase: string
  meaning: string
  paused: boolean
  next_at: number
  history: {
    article_id: string
    title: string
    at: number
    sentence: string
    event: 'lookup' | 'remembered' | 'unsure' | 'used' | 'help'
  }[]
}
export type Reading = Article & {
  text: string
  messages: { role: 'user' | 'assistant'; content: string; quote: string }[]
  // Only display this list on explicit reveal after reading.
  matches: string[]
}
export type Writing = {
  id: string
  topic: string
  text: string
  feedback: string
  created_at: number
}
export type Shelf = {
  course: Course
  articles: Article[]
  entries: Entry[]
  writings: Writing[]
}
export type Result = Shelf & {
  reading?: Reading
  answer?: string
  topic?: string
  entry_id?: string
}
export type Command =
  | { action: 'generate'; topic: string }
  | { action: 'remove_article'; article_id: string }
  | {
      action: 'ask' | 'lookup'
      article_id: string
      quote: string
      question?: string
      context?: string
    }
  | {
      action: 'remembered' | 'unsure' | 'pause' | 'resume' | 'remove_term'
      entry_id: string
      article_id?: string
    }
  | { action: 'prompt'; mode: 'translation' | 'essay' | 'free'; topic: string }
  | { action: 'feedback' | 'help' | 'save'; topic: string; text: string; question?: string }
  | { action: 'remove_writing'; writing_id: string }
  | { action: 'edit'; title: string; interests: string; llm_selection: LLMSelection | null; companion?: string }
  | { action: 'archive' | 'restore' }
  | { action: 'import'; title: string; text: string; url: string; proof_id?: string }

export async function englishRequest<T>(
  suffix: string,
  body?: object,
  method = body ? 'POST' : 'GET'
): Promise<T> {
  const response = await apiFetch(apiUrl('/api/mastery-paths/english' + suffix), {
    method,
    cache: 'no-store',
    ...(body
      ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }
      : {}),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new Error(
      typeof error.detail === 'string'
        ? error.detail
        : response.status === 422
          ? '请检查输入内容和长度。'
          : '英语学习暂时不可用，请稍后重试。'
    )
  }
  const data = await response.json()
  if (
    method === 'DELETE' ||
    (method === 'POST' &&
      (suffix === '' ||
        (body && 'action' in body && ['archive', 'restore', 'edit'].includes(String(body.action)))))
  ) {
    invalidateClientCache('navigation:learning-index')
    window.dispatchEvent(new Event('mastery-topics-changed'))
  }
  return data
}

export async function listEnglish() {
  const rows = await englishRequest<Course[]>('')
  if (!Array.isArray(rows)) throw new Error('英语课程列表加载失败，请重试。')
  return rows
}
export const createEnglish = (input: Pick<Course, 'title' | 'interests' | 'llm_selection'>) =>
  englishRequest<Course>('', input)
export async function deleteEnglish(course: Course) {
  await englishRequest('/' + course.id + '?revision=' + course.revision, undefined, 'DELETE')
  browserStorage.removeRaw('local', 'deeptutor:english:draft:' + course.id)
}
export const loadShelf = (courseId: string) => englishRequest<Shelf>('/' + courseId)
export const loadReading = (courseId: string, articleId: string) =>
  englishRequest<Reading>('/' + courseId + '/articles/' + articleId)
export const act = (course: Course, cmd: Command) =>
  englishRequest<Result>('/' + course.id, { ...cmd, revision: course.revision })
