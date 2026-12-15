import { apiFetch, apiUrl } from '@/lib/api'

export interface LearningOrigin {
  content_workspace_id?: string
  content_workspace_name?: string
}
export const libraryItemKey = (row: LearningOrigin, id: string | number) =>
  JSON.stringify([row.content_workspace_id ?? '', id])

export async function learningLibrary<T extends LearningOrigin>(kind: string, options?: { status?: 'all' }) {
  const query = options?.status === 'all' ? '?status=all' : ''
  const response = await apiFetch(apiUrl(`/api/dashboard/learning-library/${kind}${query}`), { cache: 'no-store' })
  if (!response.ok) throw new Error(`Could not load learning library (${response.status})`)
  return await response.json() as { items: T[]; unavailable_workspaces: string[]; can_create: boolean }
}
