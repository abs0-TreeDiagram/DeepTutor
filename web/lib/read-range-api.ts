import { apiFetch } from '@/shared/api/client'
import { recoveryPrincipal } from './recovery-principal'
import { scopedUrl } from './workspace-scope'

export type ReadState = 'understood' | 'confused'
export type ReadRange = {
  state: ReadState
  start: number
  end: number
  quote: string
  prefix: string
  suffix: string
}
export type ReadRanges = Record<string, ReadRange[]>

// Serialize saves within one session. A follow-up submitted as soon as the
// pointer is released must see the same reading state as the transcript.
const pending = new Map<string, Promise<void>>()
export const readKey = (session: string) =>
  JSON.stringify([recoveryPrincipal(), scopedUrl('/api/sessions/' + encodeURIComponent(session))])

export function pendingReadSave(session?: string | null) {
  return session && pending.size ? pending.get(readKey(session)) : undefined
}

export async function getReadRanges(session: string, signal: AbortSignal) {
  const url = scopedUrl('/api/sessions/' + encodeURIComponent(session) + '/read-ranges')
  const save = pendingReadSave(session)
  if (save) await save
  const res = await apiFetch(url, { cache: 'no-store', signal })
  if (!res.ok) throw new Error('Could not fetch reading marks')
  const data: { messages?: ReadRanges; supports_turn_ranges?: boolean } = await res.json()
  return { messages: data.messages ?? {}, supportsTurnRanges: data.supports_turn_ranges === true }
}

export function putReadRanges(session: string, id: string, ranges: ReadRange[]) {
  const key = readKey(session)
  const url = scopedUrl(
    '/api/sessions/' +
      encodeURIComponent(session) +
      '/messages/' +
      encodeURIComponent(id) +
      '/read-ranges'
  )
  const task = async () => {
    if (readKey(session) !== key) throw new Error('Account or workspace changed')
    const res = await apiFetch(url, {
      method: 'PUT',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ranges }),
    })
    if (!res.ok) throw new Error('Could not save reading marks')
  }
  const previous = pending.get(key)
  const result = previous ? previous.then(task) : task()
  const settled = result.catch(() => {})
  pending.set(key, settled)
  void settled.then(() => {
    if (pending.get(key) === settled) pending.delete(key)
  })
  return result
}
