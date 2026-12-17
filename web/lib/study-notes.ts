import { t } from 'i18next'
import { apiFetch, apiUrl } from './api'
import type { Excerpt } from './study-marks'
import type { BranchMessage, MessageId } from './message-branches'
import { toolResultPayload } from './tool-event'

export type StudyStyle = 'plain' | 'yellow' | 'green' | 'blue' | 'underline'
export type StudyNote = Excerpt & {
  id: string
  course: string
  point: string
  title: string
  body: string
  image: string
  origin: string
  session: string
  message: string
  sourceCourse: string
  style: StudyStyle
  created: number
  updated: number
}
export type StudyCourse = {
  id: string
  name: string
  points: { id: string; name: string; module: string }[]
}
export type StudyLibrary = { entries: StudyNote[]; catalog?: StudyCourse[] }

export function newNote(course = '', point = ''): StudyNote {
  // Also works in a local HTTP workspace without crypto.randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const id = Array.from(
    bytes,
    (n, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + n.toString(16).padStart(2, '0')
  ).join('')
  return {
    id,
    course,
    point,
    title: '',
    body: '',
    image: '',
    origin: '',
    quote: '',
    markdown: '',
    sourceCourse: '',
    session: '',
    message: '',
    style: 'plain',
    start: 0,
    prefix: '',
    suffix: '',
    created: 0,
    updated: 0,
  }
}

export async function notesApi<T>(suffix = '', method = 'GET', note?: StudyNote): Promise<T> {
  const res = await apiFetch(apiUrl('/api/mastery-paths/notes' + suffix), {
    method,
    cache: 'no-store',
    ...(note && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(note) }),
  })
  if (!res.ok) {
    const result = await res.json().catch(() => ({}))
    throw new Error(typeof result.detail === 'string' ? result.detail : t('studyNotes.error'))
  }
  return res.json()
}

export function locationOf(note: StudyNote, catalog: StudyCourse[]) {
  const course = catalog.find(c => c.id === note.course)
  const point = course?.points.find(p => p.id === note.point)
  return course
    ? [course.name, ...(point ? [point.module, point.name] : [t('studyNotes.unassigned')])]
    : [t('studyNotes.independent')]
}

// Prefer the objective recorded on this reply over the course's current position.
// Never bind a removed point by matching its display name.
export function replyPoint(
  events: { metadata?: unknown }[] | undefined,
  points: string[],
  fallback: string
) {
  const ids = new Set<string>()
  for (const event of events ?? []) {
    for (const key of [
      'mastery_question',
      'mastery_note_explained',
      'mastery_assess',
      'mastery_grade',
      'mastery_override',
    ]) {
      const payload = toolResultPayload(event.metadata, key) as
        { knowledge_point_id?: unknown; objective?: { id?: unknown } } | undefined
      const id = payload?.knowledge_point_id ?? payload?.objective?.id
      if (typeof id === 'string' && id) ids.add(id)
    }
  }
  if (!ids.size) return fallback
  return ids.size === 1 && points.includes([...ids][0]) ? [...ids][0] : ''
}

// An excerpt may be pending on a branch hidden several edits deep.
export function nextFork(messages: BranchMessage[], visible: BranchMessage[], target: string) {
  const byId = new Map(messages.map(m => [String(m.id), m]))
  const active = new Set(visible.map(m => m.id))
  let cursor = byId.get(target)
  const seen = new Set<MessageId>()
  let fork: [MessageId | null, MessageId] | undefined
  while (cursor?.id != null && !active.has(cursor.id) && !seen.has(cursor.id)) {
    seen.add(cursor.id)
    fork = [cursor.parentMessageId ?? null, cursor.id]
    cursor = byId.get(String(cursor.parentMessageId))
  }
  return fork
}

export function quoteText(n: StudyNote) {
  return [n.title, n.markdown || n.quote, n.body].filter(Boolean).join('\n\n')
}

export function noteGroups(entries: StudyNote[], catalog: StudyCourse[]) {
  const groups = new Map<string, { label: string[]; entries: StudyNote[] }>()
  for (const entry of entries) {
    const key = JSON.stringify([entry.course, entry.point])
    if (!groups.has(key)) groups.set(key, { label: locationOf(entry, catalog), entries: [] })
    groups.get(key)!.entries.push(entry)
  }
  const order = catalog.flatMap(c => [...c.points.map(p => [c.id, p.id]), [c.id, '']])
  const positions = new Map(order.map((pair, index) => [JSON.stringify(pair), index]))
  return Array.from(groups.entries()).sort(
    ([a], [b]) => (positions.get(a) ?? Infinity) - (positions.get(b) ?? Infinity)
  )
}
