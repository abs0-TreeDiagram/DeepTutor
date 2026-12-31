import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReplyTree, useReplyIndex } from '@/features/chat/messages/ReplyTree'
import { ReplySelection } from '@/features/chat/messages/ReplySelection'
import { indexNodes, subtree, type TreeNode } from '@/features/chat/messages/reply-tree'
import { initI18n, ensureLanguage } from '@/i18n/init'

const { api, session, send, resume, emit } = vi.hoisted(() => ({
  api: vi.fn(),
  session: vi.fn(),
  send: vi.fn(),
  resume: vi.fn(),
  emit: { current: (_event: Record<string, unknown>) => {} },
}))
vi.mock('@/lib/api', () => ({ apiFetch: api, apiUrl: (path: string) => path }))
vi.mock('@/lib/session-api', () => ({ getSession: session }))
vi.mock('@/lib/read-range-api', () => ({ pendingReadSave: () => Promise.resolve() }))
vi.mock('@/components/common/AssistantResponse', () => ({
  default: ({ content }: { content: string }) => <p>{content}</p>,
}))
vi.mock('@/features/chat/transport/UnifiedTurnClient', () => ({
  UnifiedTurnClient: class {
    constructor(callback: typeof emit.current) {
      emit.current = callback
    }
    connect() {}
    disconnect() {}
    setResumeState = resume
    sendAwaitingAck = send
  },
}))

const i18n = initI18n('zh')
await ensureLanguage('zh')
await i18n.changeLanguage('zh')

const node = (id: string, parent_id: string | null = null): TreeNode => ({
  id,
  parent_id,
  question: '问题' + id,
  turn_id: 'turn-' + id,
  message_id: '44',
  created_at: 12,
  status: 'completed',
})
const sample = [node('B'), node('C', 'B'), node('D', 'C'), node('E', 'C'), node('F', 'D')]
function Transcript({ model = 'old', readOnly = false }: { model?: string; readOnly?: boolean }) {
  const index = useReplyIndex('main')
  return (
    index && (
      <ReplyTree
        message="44"
        index={index}
        readOnly={readOnly}
        config={{
          model: { model_id: model, profile_id: 'main' },
          language: 'zh',
          override: null,
          persona: 'teacher',
        }}
      />
    )
  )
}
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox')
const type = (text: string) => fireEvent.change(input(), { target: { value: text } })
const click = (text: string) => fireEvent.click(screen.getByText(text))
const open = async (id: string) => {
  fireEvent.click(await screen.findByText('问题' + id))
  await screen.findByText('回答' + id, { selector: 'p' })
}
const event = (type: string, content = '', extra: Record<string, unknown> = {}) =>
  act(() => emit.current({ type, content, metadata: {}, ...extra }))

beforeEach(() => {
  vi.clearAllMocks()
  api.mockImplementation(async (_url: string, options: RequestInit) =>
    Response.json(options.method === 'DELETE' ? { deleted_ids: ['D', 'F'] } : { nodes: sample })
  )
  session.mockImplementation(async (id: string) => ({
    messages: [
      { role: 'user', content: '问题' + id },
      { role: 'assistant', content: '回答' + id },
    ],
  }))
  send.mockResolvedValue(true)
})
afterEach(cleanup)
describe('Reply tree', () => {
  it('quotes a nested reply directly into its own draft without changing the main reply draft', async () => {
    render(<Transcript />)
    click('追问')
    await screen.findByText('问题B')
    type('原文草稿')
    await open('B')
    type('追问草稿')
    const range = document.createRange()
    range.selectNodeContents(screen.getByText('回答B'))
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const toolbar = render(
      <ReplySelection text="回答B" dismiss={() => selection.removeAllRanges()} />
    )
    fireEvent.click(screen.getByTitle('引用选文继续提问'))
    toolbar.unmount()
    expect(screen.getByLabelText('移除引文')).toBeTruthy()
    expect(input().value).toBe('追问草稿')
    click('返回上一级')
    expect(input().value).toBe('原文草稿')
    expect(screen.queryByLabelText('移除引文')).toBeNull()
    await open('B')
    expect(screen.getByLabelText('移除引文')).toBeTruthy()
    expect(input().value).toBe('追问草稿')
  })
  it('loads one level and restores drafts on back, collapse and return', async () => {
    render(<Transcript />)
    click('追问')
    await screen.findByText('问题B')
    expect(screen.queryByText('问题C')).toBeNull()
    expect(session).not.toHaveBeenCalled()
    type('根草稿')
    await open('B')
    type('B的草稿')
    await open('C')
    expect(screen.queryByText('回答B')).toBeNull()
    expect(screen.queryByText('问题F')).toBeNull()
    expect(screen.getAllByText(/^问题[DE]$/).map(el => el.textContent)).toEqual(['问题D', '问题E'])
    click('返回上一级')
    await screen.findByText('回答B')
    expect(input().value).toBe('B的草稿')
    fireEvent.click(screen.getByRole('button', { expanded: true }))
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(input().value).toBe('B的草稿')
    click('返回上一级')
    expect(input().value).toBe('根草稿')
    expect(api).toHaveBeenCalledTimes(1)
  })

  it('targets the parent after returning, follows the current model and streams a new child', async () => {
    const view = render(<Transcript />)
    click('追问')
    await open('B')
    await open('C')
    await open('D')
    click('返回上一级')
    await screen.findByText('回答C')
    view.rerender(<Transcript model="new" />)
    type('新问题')
    fireEvent.click(screen.getByRole('button', { name: '发送追问' }))
    await waitFor(() => expect(send).toHaveBeenCalledOnce())
    expect(send.mock.calls[0][0]).toMatchObject({
      content: '新问题',
      llm_selection: { model_id: 'new' },
      selection_tutor_context: {
        scope: 'reply_tree',
        parent_session_id: 'main',
        quoted_message_id: '44',
        tree_parent_id: 'C',
      },
    })
    event('session', '', { session_id: 'new', turn_id: 'turn-new' })
    event('content', '解')
    event('content', '答')
    event('done')
    expect(screen.getByText('解答')).toBeTruthy()
    expect(input().value).toBe('')
    click('返回上一级')
    await screen.findByText('回答C')
    expect(screen.getByText('新问题')).toBeTruthy()
    expect(screen.getByText('问题D')).toBeTruthy()
  })

  it('retains parent, draft and error when admission fails', async () => {
    send.mockResolvedValue(false)
    render(<Transcript />)
    click('追问')
    await open('B')
    type('未发出')
    fireEvent.keyDown(input(), { key: 'Enter' })
    await screen.findByRole('alert')
    expect(screen.getByText('回答B')).toBeTruthy()
    expect(input().value).toBe('未发出')
  })

  it('deletes the confirmed subtree and preserves siblings', async () => {
    render(<Transcript />)
    click('追问')
    await open('B')
    await open('C')
    fireEvent.click(screen.getByRole('button', { name: /删除追问「问题D」/ }))
    expect(screen.getByText(/2 轮问答/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^(删除|Delete)$/ }))
    await waitFor(() => expect(screen.queryByText('问题D')).toBeNull())
    expect(api.mock.calls[1][0]).toContain('/api/sessions/main/reply-tree/D')
    await open('E')
  })

  it('reattaches to an active answer without resubmitting', async () => {
    api.mockResolvedValueOnce(Response.json({ nodes: [{ ...node('B'), status: 'running' }] }))
    render(<Transcript />)
    click('追问')
    fireEvent.click(await screen.findByText('问题B'))
    await waitFor(() => expect(resume).toHaveBeenCalledWith('turn-B', 0))
    event('content', '已恢复')
    event('done')
    expect(screen.getByText('已恢复')).toBeTruthy()
    expect(send).not.toHaveBeenCalled()
  })

  it('allows archived threads to be read without modifying them', async () => {
    render(<Transcript readOnly />)
    fireEvent.click(await screen.findByText('追问'))
    await open('B')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /删除追问/ })).toBeNull()
  })

  it('counts deep subtrees without recursive calls', () => {
    const rows = Array.from({ length: 10000 }, (_, i) => node(String(i), i ? String(i - 1) : null))
    expect(subtree(indexNodes(rows).children, '2').size).toBe(9998)
  })
})
