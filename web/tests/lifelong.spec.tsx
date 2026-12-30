import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LifelongFrame } from '@/features/chat/components/LifelongFrame'
import { useMainTranscript } from '@/features/chat/components/useMainTranscript'
import type { MessageItem } from '@/features/chat/ChatStateAdapter'
import { timeline } from '@/lib/lifelong'
import { TopicMarker } from '@/features/chat/components/TopicMarker'
import { api } from '@/features/projects/api'

vi.mock('@/features/projects/api', async original => ({
  ...(await original<typeof import('@/features/projects/api')>()),
  api: vi.fn(),
}))

const push = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/lib/lifelong', () => ({ timeline: vi.fn() }))
vi.mock('@/lib/session-api', () => ({ listSessionThreads: async () => [] }))
vi.mock('@/components/common/MarkdownRenderer', () => ({
  default: ({ content }: { content: string }) => <div>{content}</div>,
}))

const shared = { selection: null, count: 2, streaming: false, onClosed: vi.fn(), onReload: vi.fn() }

async function click(button: Element) {
  await act(async () => {
    fireEvent.click(button)
  })
}

beforeEach(() => {
  vi.mocked(api).mockImplementation(async path =>
    path.startsWith('/selection') ? { project: '', projects: [], archived: false } : { plans: [] }
  )
  vi.mocked(timeline).mockImplementation(async (path: string) => {
    if (!path || path.startsWith('?active='))
      return {
        main: 'life_a',
        lines: [
          { session_id: 'life_a', title: '学习主线', kind: 'main', state: 'open', head: 3 },
          {
            session_id: 'life_b',
            title: '选文分支',
            kind: 'branch',
            state: 'open',
            head: 9,
            source: 'life_a',
          },
        ],
      }
    if (path.includes('/history'))
      return {
        head: 3,
        items: [{ role: 'user', created_at: 1, id: 1, pos: 1, content: '第一轮', variants: [1] }],
      }
    if (path.endsWith('/draft')) return { summary: '草案甲', questions: '问题乙' }
    return { session_id: 'life_a' }
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it('keeps the regular session unmodified', () => {
  render(
    <LifelongFrame {...shared} sid="unified_existing">
      原版会话
    </LifelongFrame>
  )
  expect(screen.getByText('原版会话')).toBeTruthy()
  expect(timeline).not.toHaveBeenCalled()
})

function MainView({ sid, messages, main = true, waiting = false }: {
  sid: string; messages: MessageItem[]; main?: boolean; waiting?: boolean
}) {
  const view = useMainTranscript({
    sessionId: sid, isLearningMain: main, messages, isStreaming: false,
    submissionFailed: false, lastTurnFailed: false, waitingForInput: waiting,
  }, sid)
  return (
    <LifelongFrame {...shared} sid={sid} revealHistory={view.revealHistory} earlierId={view.earlierId}>
      {view.messages.length ? view.messages.map(m => <p key={m.id}>{m.content}</p>) : '问候'}
    </LifelongFrame>
  )
}

it('greets once per local day and per mainline, then shows only today on returning', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const day = new Date(2026, 11, 31)
    vi.setSystemTime(new Date(2026, 11, 31, 8))
    const start = day.getTime() / 1000
    const messages: MessageItem[] = [
      { id: 1, role: 'user', content: '昨晚', createdAt: start - 1 },
      { id: 2, role: 'assistant', content: '凌晨', createdAt: start, parentMessageId: 1 },
    ]
    const first = render(<MainView sid="life_first" messages={messages} />, { reactStrictMode: true })
    expect(screen.getByText('问候')).toBeTruthy()
    expect(screen.queryByText('凌晨')).toBeNull()
    const next: MessageItem[] = [...messages, { id: 3, role: 'user', content: '新问题', createdAt: Date.now() / 1000 }]
    first.rerender(<MainView sid="life_first" messages={next} />)
    expect(screen.getByText('新问题')).toBeTruthy()
    expect(screen.queryByText('凌晨')).toBeNull()
    await click(screen.getByText('加载历史记录'))
    expect(screen.getByText('昨晚')).toBeTruthy()
    first.unmount()

    const second = render(<MainView sid="life_first" messages={next} />)
    expect(screen.getByText('凌晨')).toBeTruthy()
    expect(screen.queryByText('昨晚')).toBeNull()
    await click(screen.getByText('加载历史记录'))
    expect(screen.getByText('昨晚')).toBeTruthy()
    second.rerender(<MainView sid="life_other" messages={next} />)
    expect(screen.getByText('问候')).toBeTruthy()
    second.unmount()
    vi.setSystemTime(new Date(2027, 0, 1, 12))
    render(<MainView sid="life_first" messages={[...next, { id: 4, role: 'assistant', content: '元旦', createdAt: Date.now() / 1000 }]} />)
    expect(screen.getByText('问候')).toBeTruthy()
    expect(screen.queryByText('元旦')).toBeNull()
    await act(async () => {})
  } finally {
    vi.useRealTimers()
  }
})

it('preserves a waiting card and never filters a branch', async () => {
  const messages: MessageItem[] = [
    { id: 4, role: 'assistant', content: '昨天的回答', createdAt: 10 },
    { id: 5, role: 'user', content: '待处理', createdAt: 11 },
    { id: 6, role: 'assistant', content: '需要选择', createdAt: 12 },
  ]
  const view = render(<MainView sid="life_pending" messages={messages} waiting />)
  expect(screen.getByText('待处理')).toBeTruthy()
  expect(screen.getByText('需要选择')).toBeTruthy()
  expect(screen.queryByText('昨天的回答')).toBeNull()
  view.rerender(<MainView sid="life_b" messages={messages} main={false} />)
  expect(screen.getByText('昨天的回答')).toBeTruthy()
  expect(screen.queryByText('加载历史记录')).toBeNull()
  await act(async () => {})
})

it('opens the paged reader at the previous message when the current slice is all from today', async () => {
  const messages: MessageItem[] = [
    { id: 44, role: 'user', content: '本页开头', createdAt: Date.now() / 1000, parentMessageId: 43 },
  ]
  render(<MainView sid="life_paged" messages={[]} />).unmount()
  render(<MainView sid="life_paged" messages={messages} />)
  expect(screen.getByText('本页开头')).toBeTruthy()
  await click(screen.getByText('加载历史记录'))
  expect(timeline).toHaveBeenCalledWith('/life_paged/history?target=43')
  expect(await screen.findByText('第一轮')).toBeTruthy()
})

it('creates a branch at the selected message and preserves the passage', async () => {
  render(
    <LifelongFrame {...shared} sid="life_a" selection={{ messageId: 2, text: '分出此处' }}>
      正文
    </LifelongFrame>
  )
  await click(screen.getByText('从选文分出'))
  fireEvent.change(screen.getByPlaceholderText('给讨论起个名字'), { target: { value: '话题甲' } })
  await click(screen.getByRole('button', { name: '新建话题分支' }))
  await waitFor(() =>
    expect(timeline).toHaveBeenCalledWith(
      '/life_a/fork',
      expect.objectContaining({ title: '话题甲', quote: '分出此处', anchor: 2 })
    )
  )
})

it('leaves the live transcript mounted while reading history', async () => {
  render(
    <LifelongFrame {...shared} sid="life_a">
      <span>最新一轮</span>
      <TopicMarker id={3} />
    </LifelongFrame>
  )
  const last = screen.getByText('最新一轮')
  await click(screen.getByText('历史'))
  await screen.findByText('第一轮')
  expect(screen.getByText('最新一轮')).toBe(last)
  await click(screen.getByRole('button', { name: '收起侧栏' }))
  expect(screen.queryByText('第一轮')).toBeNull()
})

it('shares a left panel between the four tools without replacing the transcript or its input', async () => {
  render(
    <LifelongFrame {...shared} sid="life_a">
      <div data-chat-scroll-root="true">当前消息</div>
      <textarea aria-label="对话输入框" defaultValue="尚未发送" />
    </LifelongFrame>
  )
  const message = screen.getByText('当前消息')
  const composer = screen.getByLabelText('对话输入框')
  for (const [trigger, heading] of [
    ['话题图', '话题关系'],
    ['历史', '回看历史'],
    ['新分支', '新建话题分支'],
    ['安排任务', '定时任务'],
  ]) {
    const button = screen.getByRole('button', { name: trigger })
    await click(button)
    const panel = screen.getByRole('complementary', { name: heading })
    expect(button.getAttribute('aria-controls')).toBe(panel.id)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('complementary')).toHaveLength(1)
    expect(panel.nextElementSibling?.contains(message)).toBe(true)
    expect(panel.nextElementSibling?.contains(composer)).toBe(true)
    expect(composer.closest('[inert]')).toBeNull()
    if (trigger === '历史') await screen.findByText('第一轮')
  }
  await click(screen.getByRole('button', { name: '安排任务' }))
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(screen.getByDisplayValue('尚未发送')).toBe(composer)
})

it('uses the available conversation width for a dismissible drawer', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(620)
  render(
    <LifelongFrame {...shared} sid="life_a">
      <p>正文</p>
    </LifelongFrame>
  )
  const toggle = screen.getByRole('button', { name: '话题图' })
  await click(toggle)
  await screen.findByPlaceholderText('查找话题或已合并的结论')
  expect(screen.getByText('正文').closest('[inert]')).not.toBeNull()
  fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' })
  expect(screen.getByText('正文').closest('[inert]')).toBeNull()
  expect(document.activeElement).toBe(toggle)
  await click(toggle)
  await click(document.querySelector('[data-topic-backdrop]')!)
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
})

it('keeps selected text out of the task form and preserves the task between panels', async () => {
  render(
    <LifelongFrame {...shared} sid="life_a" selection={{ messageId: 1, text: '只属于分支的引文' }}>
      正文
    </LifelongFrame>
  )
  await click(screen.getByText('从选文分出'))
  expect(screen.getByText('只属于分支的引文')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('话题名称'), { target: { value: '讨论标题' } })
  await click(screen.getByText('安排任务'))
  expect(screen.queryByText('只属于分支的引文')).toBeNull()
  const field = await screen.findByLabelText('执行内容')
  expect((field as HTMLTextAreaElement).value).toBe('')
  fireEvent.change(field, { target: { value: '每周核对课件' } })
  await click(screen.getByText('话题图'))
  await screen.findByText('学习主线')
  await click(screen.getByText('安排任务'))
  expect(screen.getByDisplayValue('每周核对课件')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('任务名称'), { target: { value: '核对课件' } })
  await click(screen.getByRole('button', { name: '确认并启用' }))
  expect(api).toHaveBeenCalledWith(
    '/sessions/life_a/plans',
    'POST',
    expect.objectContaining({ instruction: '每周核对课件', project: '' })
  )
  expect(push).not.toHaveBeenCalled()
})

it('requires a second user action to merge an editable draft', async () => {
  render(
    <LifelongFrame {...shared} sid="life_b">
      正文
    </LifelongFrame>
  )
  await click(await screen.findByText('结束并合并'))
  await click(screen.getByText('请导师拟一份可修改的草案'))
  const field = await screen.findByDisplayValue('草案甲')
  expect(push).not.toHaveBeenCalled()
  fireEvent.change(field, { target: { value: '我确认的版本' } })
  await act(async () => {
    fireEvent.submit(field.closest('form')!)
  })
  await waitFor(() =>
    expect(timeline).toHaveBeenCalledWith('/life_b/close', {
      summary: '我确认的版本',
      questions: '问题乙',
      expected: 9,
      state: 'merged',
    })
  )
})
