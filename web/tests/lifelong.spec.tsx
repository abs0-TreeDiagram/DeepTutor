import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LifelongFrame } from '@/features/chat/components/LifelongFrame'
import { timeline } from '@/lib/lifelong'
import { TopicMarker } from '@/features/chat/components/TopicMarker'

const push = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/lib/lifelong', () => ({ timeline: vi.fn() }))
vi.mock('@/lib/session-api', () => ({ listSessionThreads: async () => [] }))
vi.mock('@/components/common/MarkdownRenderer', () => ({
  default: ({ content }: { content: string }) => <div>{content}</div>,
}))

const shared = { selection: null, count: 2, streaming: false, onClosed: vi.fn(), onReload: vi.fn() }
beforeEach(() => {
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

it('creates a branch at the selected message and preserves the passage', async () => {
  render(
    <LifelongFrame {...shared} sid="life_a" selection={{ messageId: 2, text: '分出此处' }}>
      正文
    </LifelongFrame>
  )
  fireEvent.click(screen.getByText('从选文分出'))
  fireEvent.change(screen.getByPlaceholderText('给讨论起个名字'), { target: { value: '话题甲' } })
  fireEvent.click(screen.getByRole('button', { name: '新建话题分支' }))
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
  fireEvent.click(screen.getByText('历史'))
  await screen.findByText('第一轮')
  expect(screen.getByText('最新一轮')).toBe(last)
  fireEvent.click(screen.getByText('返回对话'))
  expect(screen.queryByText('第一轮')).toBeNull()
})

it('requires a second user action to merge an editable draft', async () => {
  render(
    <LifelongFrame {...shared} sid="life_b">
      正文
    </LifelongFrame>
  )
  fireEvent.click(await screen.findByText('结束并合并'))
  fireEvent.click(screen.getByText('请导师拟一份可修改的草案'))
  const field = await screen.findByDisplayValue('草案甲')
  expect(push).not.toHaveBeenCalled()
  fireEvent.change(field, { target: { value: '我确认的版本' } })
  fireEvent.submit(field.closest('form')!)
  await waitFor(() =>
    expect(timeline).toHaveBeenCalledWith('/life_b/close', {
      summary: '我确认的版本',
      questions: '问题乙',
      expected: 9,
      state: 'merged',
    })
  )
})
