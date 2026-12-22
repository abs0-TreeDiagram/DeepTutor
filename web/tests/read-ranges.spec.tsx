import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatMessageList } from '@/features/chat/messages/ChatMessageList'
import {
  boundsFor,
  locateRanges,
  nearestLine,
  readLayout,
  resizeRange,
  selectLines,
} from '@/features/chat/messages/read-lines'
import { ReadRail } from '@/features/chat/messages/ReadRail'
import { useReadRanges } from '@/features/chat/messages/useReadRanges'
import { pendingReadSave } from '@/lib/read-range-api'
import { initI18n } from '@/i18n/init'

initI18n('en')
afterEach(() => vi.restoreAllMocks())

const first = {
  state: 'understood' as const,
  start: 0,
  end: 5,
  quote: 'First',
  prefix: '',
  suffix: '',
}
const both = { ...first, end: 11, quote: 'First\nThird' }
const text = 'First\nSecond\nThird'
const lines = [first, { start: 6, end: 12 }, { start: 13, end: 18 }].map((span, i) => ({
  ...span,
  top: 20 * i,
  bottom: 20 * i + 15,
}))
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
  const spans = selectLines(text, [first], 'understood', lines[2], lines[2])
  expect(spans.map(mark => mark.quote)).toEqual(['First', 'Third'])
  expect(selectLines(text, spans, 'understood', lines[1])).toEqual([
    { ...first, end: 18, quote: text },
  ])
  expect(locateRanges('A ' + text, spans)?.map(mark => mark.start)).toEqual([2, 15])
  expect(locateRanges('A First, First', [first])).toBeNull()
  expect(locateRanges('Third\nFirst', spans)).toBeNull()
})

it('keeps questions on a prefix click and overwrites only the selected passage on a drag', () => {
  const full = selectLines(text, [], 'understood', lines[2])
  const split = selectLines(text, full, 'confused', lines[1])
  expect(split.map(({ state, quote }) => [state, quote])).toEqual([
    ['understood', 'First'],
    ['confused', 'Second'],
    ['understood', 'Third'],
  ])
  const question = selectLines(text, [], 'confused', lines[1])
  expect(selectLines(text, question, 'understood', lines[2])).toEqual(split)
  expect(selectLines(text, split, 'understood', lines[2])).toEqual(split)
  expect(selectLines(text, split, 'understood', lines[1], lines[1])).toEqual(full)
  const reverse = selectLines(text, split, 'confused', lines[1], lines[0])
  expect(reverse.map(({ state, quote }) => [state, quote])).toEqual([
    ['confused', 'First\nSecond'],
    ['understood', 'Third'],
  ])
  expect(locateRanges('A ' + text, split)?.map(m => m.state)).toEqual(split.map(m => m.state))
})

it('adjusts passage edges across the other track and rebuilds quotes on both sides', () => {
  const view = { text, lines }
  const question = selectLines(text, [], 'confused', lines[1])
  const all = selectLines(text, question, 'understood', lines[2])
  const adjusted = resizeRange(view, all, { index: 1, edge: 'end' }, lines[2])
  expect(adjusted.map(m => m.quote)).toEqual(['First', 'Second\nThird'])
  expect(resizeRange(view, adjusted, { index: 1, edge: 'start' }, lines[0])).toEqual([
    { ...first, state: 'confused', end: 18, quote: text },
  ])
  expect(all.map(m => m.quote)).toEqual(['First', 'Second', 'Third'])
})

it('offers both tracks on the keyboard and skips measurement until needed', () => {
  const range = document.createRange()
  range.getClientRects = () =>
    [
      new DOMRect(0, range.startContainer.textContent === 'First' ? 0 : 20, 100, 15),
    ] as unknown as DOMRectList
  const measure = vi.spyOn(document, 'createRange').mockReturnValue(range)
  const commit = vi.fn()
  const view = (readOnly: boolean) => (
    <div>
      <ReadRail id="b" commit={commit} readOnly={readOnly} />
      <div className="dt-markable-reply">
        <p>First</p>
        <p>Second</p>
      </div>
    </div>
  )
  const { container, rerender } = render(view(false))
  expect(measure).not.toHaveBeenCalled()
  const question = container.querySelector('[data-read-track="confused"]')!
  fireEvent.keyDown(question, { key: 'ArrowDown' })
  fireEvent.keyDown(question, { key: 'Enter' })
  expect(commit).toHaveBeenLastCalledWith('b', [
    expect.objectContaining({ state: 'confused', quote: 'Second' }),
  ])
  const understood = container.querySelector('[data-read-track="understood"]')!
  fireEvent.blur(question)
  fireEvent.keyDown(understood, { key: 'ArrowDown' })
  fireEvent.keyDown(understood, { key: 'Enter' })
  expect(commit).toHaveBeenLastCalledWith('b', [
    expect.objectContaining({ state: 'understood', quote: 'First\nSecond' }),
  ])
  rerender(view(true))
  expect(container.querySelector('[data-read-rail]')).toBeNull()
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
