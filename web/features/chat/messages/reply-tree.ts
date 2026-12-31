import { apiFetch, apiUrl } from '@/lib/api'
import { newCommandId } from '@/contracts/parse/turn-command'
import { quoteAttachment } from '@/lib/quote-attachments'
import type { LLMSelection, StartTurnMessage } from '../model/protocol'

export type TreeNode = {
  id: string
  parent_id: string | null
  message_id: string
  question: string
  created_at: number
  status: string
  turn_id: string
}

export type TreeConfig = {
  model: LLMSelection | null
  language: string
  override: string | null
  persona: string
}

export type Draft = { body: string; quote: string }

export function followupCommand(
  session: string,
  message: string,
  parent: string | null,
  draft: Draft,
  config: TreeConfig
): StartTurnMessage {
  const quote = quoteAttachment(draft.quote)
  return {
    type: 'start_turn',
    client_submission_id: newCommandId(),
    capability: 'chat',
    content: draft.body.trim(),
    tools: [],
    knowledge_bases: [],
    llm_selection: config.model,
    language: config.language,
    reply_language_override: config.override,
    persona: config.persona,
    attachments: quote
      ? [
          {
            type: quote.type,
            filename: quote.filename,
            base64: quote.base64,
            mime_type: quote.mimeType,
          },
        ]
      : [],
    selection_tutor_context: {
      scope: 'reply_tree',
      parent_session_id: session,
      quoted_message_id: message,
      tree_parent_id: parent,
    },
  }
}

export function indexNodes(nodes: TreeNode[]) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const children = new Map<string | null, TreeNode[]>()
  for (const node of byId.values()) {
    const rows = children.get(node.parent_id) ?? []
    rows.push(node)
    children.set(node.parent_id, rows)
  }
  return { byId, children }
}

export function subtree(children: Map<string | null, TreeNode[]>, first: string) {
  const ids = new Set([first])
  for (const id of ids) for (const child of children.get(id) ?? []) ids.add(child.id)
  return ids
}

export async function treeRequest(session: string, id?: string, signal?: AbortSignal) {
  const route = '/api/sessions/' + encodeURIComponent(session) + '/reply-tree'
  const response = await apiFetch(apiUrl(id ? route + '/' + encodeURIComponent(id) : route), {
    method: id ? 'DELETE' : 'GET',
    cache: 'no-store',
    signal,
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new Error(typeof data?.detail === 'string' ? data.detail : 'HTTP ' + response.status)
  }
  return response.json() as Promise<{ nodes?: TreeNode[]; deleted_ids?: string[] }>
}
