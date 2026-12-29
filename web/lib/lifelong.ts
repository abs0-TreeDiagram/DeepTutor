import { apiFetch, apiUrl } from '@/lib/api'
import { scopedUrl } from '@/lib/workspace-scope'

export type Topic = {
  session_id: string
  title: string
  kind: 'branch' | 'main'
  state: 'open' | 'merged' | 'abandoned'
  source: string | null
  anchor: number | null
  merged_at: number | null
  head: number | null
  start_pos: number | null
  end_pos: number | null
  created_at: number
  closed: number | null
  summary: string
  questions: string
}

export type Topics = { main: string; lines: Topic[]; inspect?: number[] }
export type SliceItem = {
  id: number
  pos: number
  role: string
  content: string
  created_at: number
  variants: number[]
  truncated: boolean
}
export type Slice = {
  items: SliceItem[]
  head: number | null
  target: number | null
  older: boolean
  newer: boolean
}

export async function timeline<T>(path: string, body?: unknown): Promise<T> {
  const response = await apiFetch(apiUrl(scopedUrl('/api/lifelong' + path, '')), {
    cache: 'no-store',
    ...(body !== undefined
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {}),
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new Error(typeof data?.detail === 'string' ? data.detail : '暂时无法读取话题，请重试。')
  }
  return response.json()
}
