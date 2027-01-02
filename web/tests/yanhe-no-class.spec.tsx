import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import Yanhe from '@/components/yanhe/Yanhe'

const api = vi.hoisted(() => vi.fn())
vi.mock('@/components/yanhe/library', async importOriginal => ({
  ...(await importOriginal<typeof import('@/components/yanhe/library')>()),
  url: (path: string) => path,
  api,
}))
vi.mock('@/components/yanhe/Player', () => ({ default: () => null }))
vi.mock('@/components/yanhe/Dialogue', () => ({ default: () => null }))

it('marks a holiday or a completed lecture in place in both views', async () => {
  let mark = 'unmarked'
  api.mockImplementation(async (path: string, body?: { status: string }) => {
    if (path === '/lectures/a/status' && body) {
      mark = body.status
      return body
    }
    if (path === '/lectures/a')
      return {
        id: 'a',
        no_class: mark === 'no_class',
        studied: mark === 'studied',
        position: 0,
        revision: 0,
        cues: [],
        chapters: [],
        bookmarks: [],
        turns: [],
        warnings: [],
      }
    if (path) throw new Error(path)
    return [
      {
        id: 'course',
        title: '偏微分方程',
        lectures: [
          {
            id: 'a',
            title: '假期录像',
            date: '2026-10-01',
            no_class: mark === 'no_class',
            studied: mark === 'studied',
            media: { screen: { managed: true, size: 2048 } },
            topics: 1,
          },
          { id: 'b', title: '热方程', date: '2026-10-08', media: {}, topics: 0 },
        ],
        bookmarks: [{ id: 'book', lecture: 'a', note: '旧笔记', start: 2 }],
        materials: [],
      },
    ]
  })
  render(<Yanhe />)
  fireEvent.click(await screen.findByText('偏微分方程'))
  const status = () => screen.getAllByRole('combobox', { name: /学习状态 · 假期录像/ }).at(-1)!
  fireEvent.change(status(), { target: { value: 'no_class' } })
  expect(await screen.findByText('1 节回放')).toBeVisible()
  expect(screen.getByText('热方程').closest('button')).toHaveTextContent('02')
  expect(status()).toHaveValue('no_class')
  fireEvent.click(screen.getByText('假期录像'))
  fireEvent.click(await screen.findByText('全部课次'))
  expect(screen.getByRole('button', { name: /第 2 讲.*热方程/ })).toBeVisible()
  fireEvent.change(status(), { target: { value: 'studied' } })
  await screen.findByText(/已学完.*假期录像/)
  expect(status()).toHaveValue('studied')
  fireEvent.click(screen.getByText('偏微分方程'))
  fireEvent.click(screen.getByText('全部书签'))
  expect(screen.getByText('旧笔记')).toBeVisible()
  fireEvent.click(screen.getByText('存储管理'))
  expect(screen.getByRole('checkbox', { name: /已学完.*假期录像/ })).toBeEnabled()
  fireEvent.click(screen.getByText('回放'))
  fireEvent.change(status(), { target: { value: 'unmarked' } })
  expect(await screen.findByText('2 节回放')).toBeVisible()
  expect(screen.getByText('热方程').closest('button')).toHaveTextContent('02')
  expect(await screen.findAllByDisplayValue('未标记')).toHaveLength(2)
})
