import type { LLMSelection } from '@/features/chat/model/protocol'

export interface ForestNode {
  id: string
  name: string
  parent_id: string | null
  region: string
  topic_id: string
  self_report: string
  summary: string
}

export interface Activity {
  id: string
  topic_id: string
  at: number
  note: string
  source: string
  session_id?: string
  message_id?: string
  reply_id?: string
  stale?: boolean
}

export interface Connection {
  id: string
  from_id: string
  to_id: string
  label: string
  detail: string
}

export interface Entry {
  id: string
  kind: 'preference' | 'personal' | 'habit'
  text: string
}

interface Change {
  action: 'add' | 'edit' | 'delete'
  kind: 'node' | 'relation' | 'profile' | 'activity'
  title: string
  detail: string
  value?: string
  stale?: boolean
}

export interface ForestSettings {
  preferences: boolean
  background: boolean
  personal: boolean
  auto: boolean
}

export interface Forest {
  revision: number
  nodes: ForestNode[]
  relations: Connection[]
  profile: Entry[]
  activities: Activity[]
  conversation: { role: 'user' | 'assistant'; content: string }[]
  interview_model?: LLMSelection | null
  draft: Change[] | null
  settings: ForestSettings
  can_undo: boolean
  has_more?: boolean
  follow_up?: 'offer' | 'scope' | null
  maintenance?: {
    at?: number
    checked?: number
    proposed?: number
    error?: string
    verified_at?: number
    processed: number
    queued: number
  }
}

export type Command =
  | { action: 'chat'; message: string }
  | { action: 'set_interview_model'; llm_selection: LLMSelection | null }
  | { action: 'organize'; query?: string; since?: number; until?: number }
  | { action: 'confirm'; scope?: 'interview' | 'history' }
  | { action: 'undo' | 'verify' | 'finish_scope' }
  | { action: 'reopen_activity'; id: string }
  | { action: 'edit_draft'; index: number; text: string }
  | { action: 'discard'; index?: number }
  | { action: 'settings'; settings: ForestSettings }
  | {
      action: 'create_node' | 'update_node'
      id?: string
      name: string
      parent_id: string | null
      region: string
      topic_id?: string
      self_report?: string
    }
  | {
      action: 'delete_node' | 'unlink' | 'split' | 'delete_profile' | 'delete_activity'
      id: string
    }
  | { action: 'merge'; id: string; target_id: string }
  | { action: 'link'; from_id: string; to_id: string; label: string; detail: string }
  | { action: 'update_profile'; id?: string; kind: Entry['kind']; text: string }
  | { action: 'update_activity'; id: string; note: string }

export type Submit = (command: Command) => Promise<Forest | null>
export type Translate = (zh: string, en: string) => string

function append<T>(map: Map<string, T[]>, key: string, item: T) {
  const group = map.get(key)
  if (group) group.push(item)
  else map.set(key, [item])
}

/** A position in the tree has one parent. Several positions can represent a single topic. */
export function indexForest({ nodes, relations }: Pick<Forest, 'nodes' | 'relations'>) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const children = new Map<string, ForestNode[]>()
  const positions = new Map<string, ForestNode[]>()
  const roots = new Map<string, ForestNode[]>()
  const links = new Map<string, Connection[]>()
  for (const node of nodes) {
    append(positions, node.topic_id, node)
    if (node.parent_id && byId.has(node.parent_id)) append(children, node.parent_id, node)
    else append(roots, node.region, node)
  }
  for (const relation of relations) {
    if (!byId.has(relation.from_id) || !byId.has(relation.to_id)) continue
    append(links, relation.from_id, relation)
    append(links, relation.to_id, relation)
  }
  function ancestors(node: ForestNode) {
    const path = [node]
    const seen = new Set([node.id])
    let parent = node.parent_id
    while (parent && !seen.has(parent)) {
      const next = byId.get(parent)
      if (!next) break
      path.push(next)
      seen.add(parent)
      parent = next.parent_id
    }
    return path.reverse()
  }
  function breadcrumb(node: ForestNode) {
    const path = ancestors(node)
    return [path[0].region, ...path.map(n => n.name)].filter(Boolean).join(' / ')
  }
  const regionIndex = new Map([...roots.keys()].map((region, i) => [region, i]))
  return { byId, children, positions, links, roots, regionIndex, ancestors, breadcrumb }
}

export type TreeIndex = ReturnType<typeof indexForest>

// December belongs to the winter beginning that year. January and February
// remain in that winter, independent of when the entry was imported.
export function season(at: number) {
  const date = new Date(at * 1000)
  const month = date.getMonth()
  return (date.getFullYear() - Number(month < 2)) * 4 + Math.floor(((month + 10) % 12) / 3)
}

export function seasonLabel(value: number, l: Translate) {
  return (
    Math.floor(value / 4) +
    ' ' +
    l(['春', '夏', '秋', '冬'][value % 4], ['Spring', 'Summer', 'Autumn', 'Winter'][value % 4])
  )
}

export function historyBySeason(activities: Activity[]) {
  const groups = new Map<number, Activity[]>()
  for (const entry of [...activities].sort((a, b) => b.at - a.at)) {
    const key = season(entry.at)
    const batch = groups.get(key)
    if (batch) batch.push(entry)
    else groups.set(key, [entry])
  }
  return groups
}

export function dateBoundary(date: string, end = false) {
  if (!date) return undefined
  const local = new Date(date + (end ? 'T23:59:59' : 'T00:00:00'))
  return Math.floor(local.getTime() / 1000)
}
