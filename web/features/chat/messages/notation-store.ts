import { apiFetch } from '@/shared/api/client'
import { readKey } from '@/lib/read-range-api'

export type SymbolEntry = { symbol: string; meaning: string; note: string }
export type Notation = {
  state: 'pending' | 'done' | 'empty' | 'failed'
  revision?: string
  rows?: SymbolEntry[]
  edited?: boolean
}

// Only send IDs. The server reads its own persisted text and parent links.
// Never offer a symbol table for a trace, live card, or a local draft.
export const mayUseSymbols = (content: string) =>
  /[$\\Α-Ωα-ωℂℍℕℙℚℝℤ∂∇∈∉⊂⊆∀∃∞∫∑∏∥⊥∪∩]|(?:^|[^a-zA-Z])[a-zA-Z](?:\s*[=<>≤≥∩∪(]|[_^])/.test(content)

export async function notationRequest<T>(
  session: string,
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal
): Promise<T> {
  const response = await apiFetch('/api/sessions/' + encodeURIComponent(session) + path, {
    method,
    cache: 'no-store',
    signal: signal ?? AbortSignal.timeout(12000),
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  })
  if (!response.ok) throw new Error(String(response.status))
  return response.json()
}

type Watcher = () => void
type Item = { listeners: Set<Watcher>; value?: Notation; busy?: boolean }

// One subscriber per visible table and action. Batch initial requests by
// session and refresh only pending IDs. Polls never redraw the transcript.
export class NotationStore {
  private readonly items = new Map<number, Item>()
  private readonly queue = new Set<number>()
  private timer?: ReturnType<typeof setTimeout>
  private poll?: ReturnType<typeof setTimeout>
  private readonly key: string

  constructor(private readonly session: string) {
    this.key = readKey(session)
  }
  private active() {
    return this.key === readKey(this.session)
  }
  get = (id: number) => this.items.get(id)?.value

  watch(id: number, fn: Watcher) {
    let row = this.items.get(id)
    if (!row) {
      row = { listeners: new Set() }
      this.items.set(id, row)
      this.enqueue(id)
    }
    row.listeners.add(fn)
    return () => {
      row.listeners.delete(fn)
      if (row.listeners.size || this.items.get(id) !== row) return
      this.items.delete(id)
      this.queue.delete(id)
      if (!this.items.size) {
        clearTimeout(this.timer)
        clearTimeout(this.poll)
        this.timer = this.poll = undefined
      }
    }
  }

  private set(id: number, row: Item, data: Notation | undefined) {
    if (!this.active() || this.items.get(id) !== row) return
    if (data?.state !== 'pending' || row.value?.state !== 'pending') {
      row.value = data
      for (const fn of row.listeners) fn()
    }
    if (data?.state === 'pending') this.pollLater()
  }

  private pollLater() {
    this.poll ??= setTimeout(() => {
      this.poll = undefined
      for (const [id, row] of this.items) {
        if (!row.busy && row.value?.state === 'pending') this.enqueue(id)
      }
    }, 1850)
  }

  private enqueue(id: number) {
    this.queue.add(id)
    this.timer ??= setTimeout(() => void this.flush(), 25)
  }

  private async flush() {
    this.timer = undefined
    if (!this.active() || !this.queue.size) return
    const ids = [...this.queue].slice(0, 100)
    const initial = ids.map(id => {
      this.queue.delete(id)
      const row = this.items.get(id)
      return { id, row, value: row?.value }
    })
    if (this.queue.size) this.timer = setTimeout(() => void this.flush(), 80)
    try {
      const values = await notationRequest<Record<string, Notation>>(
        this.session,
        '/notation/status',
        'POST',
        { ids }
      )
      for (const { id, row, value } of initial) {
        if (!row || row.busy || row.value !== value) continue
        this.set(id, row, values[id])
      }
    } catch {
      if (this.items.size && this.active() && initial.some(x => x.value?.state === 'pending')) {
        this.pollLater()
      }
    }
  }

  async write(id: number, edit?: { revision: string; rows: SymbolEntry[] }) {
    const row = this.items.get(id)
    if (!row || row.busy || !this.active()) return
    row.busy = true
    try {
      const data = await notationRequest<Notation>(
        this.session,
        '/messages/' + id + '/notation',
        edit ? 'PUT' : 'POST',
        edit
      )
      this.set(id, row, data)
      return data
    } catch (error) {
      if ((error as Error).message === '409') this.enqueue(id)
      throw error
    } finally {
      row.busy = false
    }
  }
}
