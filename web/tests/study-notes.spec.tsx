import { useRef } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatMessageList } from '@/features/chat/messages'
import { StudyMarkLayer } from '@/components/space/learning/StudyMarkLayer'
import { NotebookPanel, useNotebook } from '@/components/space/learning/StudyNotebook'
import { newNote, nextFork, noteGroups, replyPoint, type StudyNote } from '@/lib/study-notes'
import { initI18n, ensureLanguage } from '@/i18n/init'

const { fetchNotes, push } = vi.hoisted(() => ({ fetchNotes: vi.fn(), push: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/lib/api', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiFetch: fetchNotes,
  apiUrl: (url: string) => url,
}))
const i18n = initI18n('zh')
await ensureLanguage('zh')
await i18n.changeLanguage('zh')
const catalog = [
  {
    id: 'c',
    name: '几何',
    points: [
      { id: 'x', name: '长度', module: '向量' },
      { id: 'y', name: '方向', module: '向量' },
    ],
  },
]
const messages = [
  { id: 1, role: 'user' as const, content: '讲解', parentMessageId: null },
  {
    id: 2,
    role: 'assistant' as const,
    capability: 'mastery_path',
    content: '先看**长度**，再看方向。',
    parentMessageId: 1,
  },
]

function selectText(node: HTMLElement) {
  const range = document.createRange()
  range.selectNodeContents(node)
  range.getClientRects = () => [new DOMRect(100, 100, 50, 24)] as unknown as DOMRectList
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  fireEvent.mouseUp(node)
}

function Screen({ quote = vi.fn(), current = 'x', ask = vi.fn() }) {
  const root = useRef<HTMLDivElement>(null)
  const book = useNotebook('s', 'c', current)
  return (
    <>
      <div ref={root}>
        <ChatMessageList
          messages={messages}
          isStreaming={false}
          onCopyAssistantMessage={vi.fn()}
          onRegenerateMessage={vi.fn()}
        />
      </div>
      <StudyMarkLayer
        rootRef={root}
        onAskDito={ask}
        course="c"
        point="x"
        session="s"
        book={book}
        messages={messages}
        busy={false}
        branches={{}}
        switchBranch={vi.fn()}
        jump=""
        done={vi.fn()}
      />
      <button onClick={() => book.show('c', 'x')}>打开笔记</button>
      {book.open && <NotebookPanel book={book} onQuote={quote} />}
    </>
  )
}

describe('mastery notebook', () => {
  let entries: StudyNote[]
  beforeEach(() => {
    entries = []
    fetchNotes.mockReset().mockImplementation(async (url, options) => {
      if (options.method === 'POST') {
        const note = { ...JSON.parse(options.body), updated: 101, created: 100 }
        entries = [note, ...entries.filter(n => n.id !== note.id)]
        return Response.json(note)
      }
      if (options.method === 'DELETE') {
        entries = entries.filter(n => !url.includes(n.id))
        return Response.json({ deleted: true })
      }
      return Response.json({ entries, catalog })
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.getSelection()?.removeAllRanges()
  })

  it('follows the active point while preserving a manual filter and an in-progress note', async () => {
    const { rerender } = render(<Screen />)
    fireEvent.click(screen.getByText('打开笔记'))
    const picker = await screen.findByLabelText('所属知识点')
    expect(picker).toHaveValue('x')
    rerender(<Screen current="y" />)
    expect(picker).toHaveValue('y')
    fireEvent.change(picker, { target: { value: '' } })
    rerender(<Screen />)
    expect(picker).toHaveValue('')
    fireEvent.change(picker, { target: { value: 'x' } })
    fireEvent.click(screen.getByText('新建笔记'))
    rerender(<Screen current="y" />)
    expect(screen.getByLabelText('所属知识点')).toHaveValue('x')
  })

  it('quotes the selected tutor text and original message to Dito without making a note', async () => {
    const ask = vi.fn()
    render(<Screen ask={ask} />)
    selectText(await screen.findByText('长度'))
    const button = await screen.findByRole('button', { name: '问 Dito' })
    expect(screen.getByRole('button', { name: '下划线' })).toBeVisible()
    expect(ask).not.toHaveBeenCalled()
    fireEvent.click(button)
    expect(ask).toHaveBeenCalledExactlyOnceWith('长度', 2)
    expect(document.getSelection()?.rangeCount).toBe(0)
    expect(entries).toHaveLength(0)
  })

  it('marks real tutor Markdown and retains a separate copy in a new note', async () => {
    const highlights = new Map()
    vi.stubGlobal('CSS', { ...globalThis.CSS, highlights })
    vi.stubGlobal(
      'Highlight',
      class extends Set<Range> {
        constructor(...ranges: Range[]) {
          super(ranges)
        }
      }
    )
    const { container } = render(<Screen />)
    const node = await screen.findByText('长度')
    expect(node.closest('.dt-markable-reply')).toBeTruthy()
    selectText(node)
    fireEvent.click(await screen.findByRole('button', { name: '下划线' }))
    await waitFor(() => expect(entries).toHaveLength(1))
    expect(entries[0]).toMatchObject({
      session: 's',
      sourceCourse: 'c',
      message: '2',
      style: 'underline',
      point: 'x',
      quote: '长度',
      markdown: '**长度**',
    })
    await waitFor(() => expect(highlights.has('dt-study-underline')).toBe(true))
    fireEvent.click(screen.getByText('打开笔记'))
    fireEvent.click(await screen.findByText('加入笔记'))
    fireEvent.click(screen.getByText('插入并编辑'))
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(entries).toHaveLength(2))
    expect(entries[0].body).toContain('> **长度**')
    expect(entries[0].message).toBe('')
    expect(container.querySelectorAll('[data-chat-message-role="assistant"]')).toHaveLength(1)
  })

  it('lets a learner reassign, quote and delete without forwarding private notes', async () => {
    const quote = vi.fn()
    render(<Screen quote={quote} />)
    fireEvent.click(screen.getByText('打开笔记'))
    await screen.findByLabelText('所属知识点')
    fireEvent.click(screen.getByText('新建笔记'))
    fireEvent.change(screen.getByLabelText('笔记内容'), { target: { value: '我的想法' } })
    fireEvent.change(screen.getByLabelText('所属知识点'), { target: { value: '' } })
    fireEvent.click(screen.getByText('保存'))
    await screen.findByText('编辑')
    expect(entries[0].point).toBe('')
    fireEvent.click(screen.getByText('编辑'))
    fireEvent.change(screen.getByLabelText('所属课程'), { target: { value: '' } })
    fireEvent.click(screen.getByText('保存'))
    await screen.findByText('编辑')
    expect(entries[0].course).toBe('')
    expect(quote).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('引用文字'))
    expect(quote).toHaveBeenCalledWith('我的想法')
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    fireEvent.click(screen.getByText('删除'))
    await waitFor(() => expect(entries).toHaveLength(0))
  })

  it('finds the outer branch first, then its nested branch, without switching for a dead link', () => {
    const all = [
      ...messages,
      { id: 3, parentMessageId: 1 },
      { id: 4, parentMessageId: 3 },
      { id: 5, parentMessageId: 3 },
      { id: 6, parentMessageId: 5 },
    ]
    expect(nextFork(all, messages, '6')).toEqual([1, 3])
    expect(nextFork(all, [all[0], all[2], all[3]], '6')).toEqual([3, 5])
    expect(nextFork(all, messages, '91')).toBeUndefined()
    expect(nextFork(all, messages, '2')).toBeUndefined()
  })

  it("prefers the recorded objective, and never binds a removed point to today's one", () => {
    const recorded = [
      { metadata: { tool_metadata: { mastery_question: { objective: { id: 'x' } } } } },
    ]
    expect(replyPoint(recorded, ['x', 'y'], 'y')).toBe('x')
    expect(replyPoint(recorded, ['y'], 'y')).toBe('')
    expect(replyPoint([], ['y'], 'y')).toBe('y')
  })

  it('orders by the live syllabus, then orphaned notes, then independent ones', () => {
    const notes = [newNote(), newNote('c'), newNote('c', 'y'), newNote('c', 'x')]
    expect(noteGroups(notes, catalog).map(([, g]) => g.label.at(-1))).toEqual([
      '长度',
      '方向',
      '无 KP 对应的笔记',
      '独立笔记',
    ])
  })
})
