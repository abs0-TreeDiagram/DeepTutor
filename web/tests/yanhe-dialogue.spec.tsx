import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import Dialogue, { type Turn } from '@/components/yanhe/Dialogue'

const getPage = vi.hoisted(() => vi.fn())
vi.mock('@/components/yanhe/library', () => ({
  api: getPage,
  url: (path: string) => '/api/yanhe' + path,
}))

vi.mock('@/components/common/MarkdownRenderer', () => ({
  default: ({
    content,
    enableMath,
    enableImages,
    allowHtml,
  }: {
    content: string
    enableMath: boolean
    enableImages: boolean
    allowHtml: boolean
  }) => {
    expect(enableMath).toBe(true)
    expect(enableImages).toBe(false)
    expect(allowHtml).toBe(false)
    return <p>{content}</p>
  },
}))

function props() {
  return {
    sessionId: 'lec-a',
    turns: [] as Turn[],
    getTime: vi.fn().mockReturnValue(21),
    onAsk: vi.fn().mockResolvedValue(undefined),
    onSeek: vi.fn(),
  }
}

const field = () => screen.getByLabelText('向导师提问')
const write = (value: string) => fireEvent.change(field(), { target: { value } })

describe('课堂侧栏', () => {
  it('opens only the cited courseware page without seeking the video', async () => {
    const base = props()
    getPage.mockResolvedValueOnce({ text: '引理的假设' })
    base.turns.push({
      lecture: base.sessionId, id: 1, position: 12, question: '问题', answer: '答案〔1〕', created: 0,
      refs: [{ material: 'doc', page: 6, title: '课件.pdf' }],
    })
    render(<Dialogue {...base} />)
    expect(getPage).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /课件.pdf/ }))
    expect(await screen.findByText('引理的假设')).toBeVisible()
    expect(getPage).toHaveBeenCalledWith('/materials/doc/pages/6')
    expect(screen.getByRole('link')).toHaveAttribute('href', '/api/yanhe/materials/doc?preview=true#page=6')
    expect(base.onSeek).not.toHaveBeenCalled()
  })

  it('pins time on send, respects text composition, and retries failures at the original time', async () => {
    const base = props()
    base.onAsk.mockRejectedValueOnce(new Error('暂时无法连接'))
    render(<Dialogue {...base} />)
    write('为什么？')
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true })
    expect(base.onAsk).not.toHaveBeenCalled()
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(base.onAsk).toHaveBeenCalledWith('为什么？', 21, false)
    expect(field()).toHaveValue('')
    expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法连接')
    expect(field()).toHaveValue('为什么？')
    base.getTime.mockReturnValue(46)
    fireEvent.click(screen.getByRole('checkbox'))
    await act(async () => fireEvent.click(screen.getByText('按原时间 0:21 重试')))
    expect(base.onAsk).toHaveBeenLastCalledWith('为什么？', 21, true)
    expect(field()).toHaveValue('')
  })

  it('keeps a pending failure and frame permission from crossing lectures', async () => {
    const base = props()
    let fail!: () => void
    base.onAsk.mockImplementation(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new Error('回放 A'))
        })
    )
    const view = render(<Dialogue {...base} />)
    write('A 的问题')
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(screen.getByText('A 的问题')).toBeVisible()
    view.rerender(<Dialogue {...base} sessionId="lec-b" />)
    expect(screen.queryByText('A 的问题')).toBeNull()
    expect(screen.getByRole('checkbox')).not.toBeChecked()
    write('B 的问题')
    await act(async () => fail())
    expect(field()).toHaveValue('B 的问题')
    expect(screen.queryByRole('alert')).toBeNull()
    view.rerender(<Dialogue {...base} />)
    expect(field()).toHaveValue('A 的问题')
    expect(screen.getByRole('alert')).toHaveTextContent('回放 A')
  })

  it('shows only this lecture, pages old turns and jumps to both the question and related lectures', () => {
    const base = props()
    const turns = Array.from({ length: 14 }, (_, i) => ({
      id: i,
      lecture: i === 0 ? 'lec-b' : base.sessionId,
      question: '问题' + i,
      position: i,
      answer: '回答' + i,
      created: i,
      refs: [{ lecture: 'lec-b', title: '来源' + i, start: 93 }],
    }))
    render(<Dialogue {...base} turns={turns} />)
    expect(screen.queryByText('问题1')).toBeNull()
    fireEvent.click(screen.getByText('查看更早的对话'))
    expect(screen.getByText('问题1')).toBeVisible()
    expect(screen.queryByText('问题0')).toBeNull()
    fireEvent.click(screen.getByLabelText('定位到提问时刻 0:01'))
    expect(base.onSeek).toHaveBeenCalledWith('lec-a', 1)
    fireEvent.click(screen.getByText('来源1'))
    expect(base.onSeek).toHaveBeenCalledWith('lec-b', 93)
  })
})
