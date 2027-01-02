import { apiFetch, apiUrl } from '@/lib/api'
import type { Turn } from './Dialogue'
import type { Bookmark, Chapter, Cue } from './Player'

export type Remote = { id: string; title: string; teacher: string; term: string }
export type Video = 'screen' | 'camera'
export type Kind = Video | 'subtitles' | 'rebuild' | 'align'
export type CaptionClock = {
  offset: number
  scale: number
  source?: Video
  summary: string
  method: string
}
export type Lecture = {
  id: string
  no_class: boolean
  studied: boolean
  origin: string | null
  title: string
  date: string
  position: number
  duration: number
  lines: number
  topics: number
  media: Partial<Record<Video, { managed: boolean; size: number }>>
  job?: { kind: Kind; progress: number; state: string; updated: number; error: string }
}
export type Course = Remote & {
  origin: string | null
  lectures: Lecture[]
  bookmarks: (Bookmark & { lecture: string })[]
  materials: { id: string; name: string; pages: number; size: number }[]
}
export type Detail = {
  id: string
  no_class: boolean
  studied?: boolean
  revision: number
  timing?: { applied: CaptionClock | null; proposal: CaptionClock | null }
  position: number
  cues: Cue[]
  chapters: Chapter[]
  turns: Turn[]
  bookmarks: Bookmark[]
  warnings: string[]
}
export type Hit = {
  title: string
  lecture: string | null
  kind: string
  start: number
  text: string
}
export const url = (path: string) => apiUrl('/api/yanhe' + path)
export const bytes = (n: number) =>
  n > 1024 ** 3
    ? (n / 1024 ** 3).toFixed(2) + ' GiB'
    : n > 1024 ** 2
      ? (n / 1024 ** 2).toFixed(1) + ' MiB'
      : Math.ceil(n / 1024) + ' KiB'
export const mediaSize = (l: Lecture) =>
  Object.values(l.media).reduce((n, m) => n + (m?.size ?? 0), 0)
export const labels = {
  screen: '屏幕录像',
  camera: '教室录像',
  subtitles: '平台字幕',
  rebuild: '回放重建',
  align: '字幕对齐',
}
export async function api<T>(path: string, body?: unknown, method?: string): Promise<T> {
  const form = body instanceof FormData
  const r = await apiFetch(url(path), {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    cache: 'no-store',
    ...(body !== undefined
      ? {
          body: form ? body : JSON.stringify(body),
          headers: form ? {} : { 'Content-Type': 'application/json' },
        }
      : {}),
  })
  const data = await r.json().catch(() => null)
  if (!r.ok || data === null)
    throw new Error(
      typeof data?.detail === 'string' ? data.detail : '请求未完成，请检查服务或文件格式。'
    )
  return data
}
