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

it('keeps a folded holiday accessible without counting it as a lesson', async () => {
  let skipped = false
  api.mockImplementation(async (path: string, body?: { no_class: boolean }) => {
    if (path === '/lectures/a/no-class' && body) {
      skipped = body.no_class
      return body
    }
    if (path === '/lectures/a')
      return {
        id: 'a',
        no_class: skipped,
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
            no_class: skipped,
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
  fireEvent.click(screen.getByRole('button', { name: /标为未上课 · 假期录像/ }))
  const summary = await screen.findByText('未上课（1）')
  expect(summary.closest('details')).not.toHaveAttribute('open')
  expect(screen.getByText('1 节回放')).toBeVisible()
  expect(screen.getByText('热方程').closest('button')).toHaveTextContent('01')
  fireEvent.click(summary)
  fireEvent.click(screen.getByText('假期录像'))
  fireEvent.click(await screen.findByText('全部课次'))
  expect(screen.getByText('未上课（1）').closest('details')).toHaveAttribute('open')
  expect(screen.getByRole('button', { name: /第 1 讲.*热方程/ })).toBeVisible()
  fireEvent.click(screen.getByText('偏微分方程'))
  fireEvent.click(screen.getByText('全部书签'))
  expect(screen.getByText('旧笔记')).toBeVisible()
  fireEvent.click(screen.getByText('存储管理'))
  expect(screen.getByRole('checkbox', { name: /未上课.*假期录像/ })).toBeEnabled()
  fireEvent.click(screen.getByText('回放'))
  fireEvent.click(screen.getByText('未上课（1）'))
  fireEvent.click(screen.getByText('恢复课次'))
  expect(await screen.findByText('2 节回放')).toBeVisible()
  expect(screen.getByText('热方程').closest('button')).toHaveTextContent('02')
  expect(screen.queryByText('未上课（1）')).toBeNull()
})
