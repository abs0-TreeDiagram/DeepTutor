import { requestJson } from '@/shared/api/client'

export type Rating = 'good' | 'bad'
export interface SavedFeedback {
  id: number
  previous: Rating | null
  reason: string
}

export function feedbackRequest<T = { id: number }>(suffix: string, method = 'GET', body?: object) {
  return requestJson<T>('/api/teaching-feedback' + suffix, {
    method,
    ...(body && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
}
