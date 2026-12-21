import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatMessageList } from '@/features/chat/messages/ChatMessageList'
import {
  boundsFor,
  locateRanges,
  mergeRanges,
  nearestLine,
  readLayout,
} from '@/features/chat/messages/read-lines'
import { useReadRanges } from '@/features/chat/messages/useReadRanges'
import { pendingReadSave } from '@/lib/read-range-api'
import { initI18n } from '@/i18n/init'

initI18n('en')
afterEach(() => vi.restoreAllMocks())

const first = { start: 0, end: 5, quote: 'First', prefix: '', suffix: '' }
const both = { start: 0, end: 11, quote: 'First\nThird', prefix: '', suffix: '' }
const loaded = () => Response.json({ messages: { b: [first] } })

it('measures line breaks only in the answer, with one unsplit TeX string per formula', () => {
  const node = document.createElement('div')
  node.innerHTML =
    '<section data-read-process><div class="dt-markable-reply">trace</div></section>' +
    '<div class="dt-markable-reply"><p>ab😀cd</p></div>' +
    '<div class="dt-markable-reply"><div class="katex-display"><span class="katex">' +
    '<annotation encoding="application/x-tex">x²</annotation>duplicate</span></div></div>'
  const range = document.createRange()
  const rect = (top: number) => new DOMRect(0, top, 100, 14)
  range.getClientRects = () => {
    const boxes = [range.startOffset < 4 && rect(0), range.endOffset > 4 && rect(20)]
    return boxes.filter(Boolean) as unknown as DOMRectList
  }
  vi.spyOn(document, 'createRange').mockReturnValue(range)
  node.querySelector('.katex-display')!.getBoundingClientRect = () => rect(50)
  const { lines, text } = readLayout(node)
  expect(lines).toHaveLength(3)
  expect(text).toBe('ab😀cd\n$$x²$$\n')
  expect(text.slice(lines[0].start, lines[0].end)).toBe('ab😀')
  expect(nearestLine(lines, 28)).toBe(lines[1])
  expect(boundsFor(lines, { start: 4, end: 13 })).toEqual({ top: 20, height: 44 })
})

it('merges contiguous and overlapping passages and does not move ambiguous quotes', () => {
  const text = 'First\nSecond\nThird'
  const spans = mergeRanges(text, [{ start: 13, end: 18 }, first, { start: 2, end: 5 }])
  expect(spans.map(mark => mark.quote)).toEqual(['First', 'Third'])
  expect(mergeRanges(text, [...spans, { start: 6, end: 12 }])).toEqual([
    { start: 0, end: 18, quote: text, prefix: '', suffix: '' },
  ])
  expect(locateRanges('A ' + text, spans)?.map(mark => mark.start)).toEqual([2, 15])
  expect(locateRanges('A First, First', [first])).toBeNull()
})

it('keeps each branch on its own reply and restores only the active session', async () => {
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async url =>
      String(url).includes('main/read-ranges') ? loaded() : Response.json({ messages: {} })
    )
  const view = (branch: string, session = 'main') => (
    <ChatMessageList
      readRanges
      sessionId={session}
      messages={[
        { id: 'q', role: 'user', content: 'Question', parentMessageId: null },
        { id: 'b', role: 'assistant', content: 'First', parentMessageId: 'q' },
        { id: 'c', role: 'assistant', content: 'Second', parentMessageId: 'q' },
      ]}
      selectedBranches={{ q: branch }}
      isStreaming={false}
      onCopyAssistantMessage={vi.fn()}
      onRegenerateMessage={vi.fn()}
    />
  )
  const range = document.createRange()
  range.getClientRects = () => [new DOMRect(0, 30, 100, 15)] as unknown as DOMRectList
  vi.spyOn(document, 'createRange').mockReturnValue(range)
  const { container, rerender } = render(view('b'))
  const marked = () => container.querySelector('[data-read-mark]')
  await waitFor(() => expect(marked()).not.toBeNull())
  rerender(view('c'))
  expect(marked()).toBeNull()
  expect(screen.getByText('Second')).toBeVisible()
  rerender(view('b'))
  await waitFor(() => expect(marked()).not.toBeNull())
  rerender(view('b', 'other'))
  expect(marked()).toBeNull()
  await waitFor(() => expect(container.querySelector('[data-read-track]')).not.toBeNull())
  expect(request.mock.calls.filter(([url]) => String(url).includes('read-ranges'))).toHaveLength(2)
  expect(marked()).toBeNull()
})

it('loads before editing, retries a failed read and removes a mark with an empty list', async () => {
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(loaded())
    .mockResolvedValueOnce(Response.json({ ranges: [] }))
  const range = document.createRange()
  range.getClientRects = () => [new DOMRect(0, 30, 100, 15)] as unknown as DOMRectList
  vi.spyOn(document, 'createRange').mockReturnValue(range)
  render(
    <ChatMessageList
      readRanges
      sessionId="sample"
      messages={[{ id: 'b', role: 'assistant', content: 'First', parentMessageId: null }]}
      isStreaming={false}
      onCopyAssistantMessage={vi.fn()}
      onRegenerateMessage={vi.fn()}
    />
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Reload reading marks' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Remove this reading mark' }))
  expect(request).toHaveBeenLastCalledWith(
    expect.stringContaining('/api/sessions/sample/messages/b/read-ranges'),
    expect.objectContaining({ method: 'PUT', body: '{"ranges":[]}' })
  )
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Remove this reading mark' })).toBeNull()
  )
})

it('waits for pending writes and rolls back only an unsuccessful final edit', async () => {
  const slow = Promise.withResolvers<Response>()
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(loaded())
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
  const { result } = renderHook(() => useReadRanges('main'))
  await waitFor(() => expect(result.current.marks?.b).toEqual([first]))
  act(() => {
    result.current.commit('b', [both])
    result.current.commit('b', [])
  })
  expect(result.current.marks?.b).toEqual([])
  expect(request).toHaveBeenCalledTimes(2)
  expect(pendingReadSave('other')).toBeUndefined()
  await act(async () => {
    slow.resolve(Response.json({ ranges: [both] }))
    await pendingReadSave('main')
  })
  expect(request).toHaveBeenCalledTimes(3)
  expect(pendingReadSave('main')).toBeUndefined()
  expect(result.current.marks?.b).toEqual([both])
})
