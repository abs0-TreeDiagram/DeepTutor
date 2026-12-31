import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement, createRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ToastViewport from '@/components/common/ToastViewport'
import { SelectionSpeechToolbar } from '@/components/voice/SelectionSpeechToolbar'
import { feedbackTarget } from '@/features/chat/messages/TeachingFeedback'
import TeachingFeedbackSection from '@/features/settings/sections/TeachingFeedbackSection'

const request = vi.hoisted(() => vi.fn())
vi.mock('@/lib/teaching-feedback', () => ({ feedbackRequest: request }))
vi.mock('@/components/voice/SpeechButton', () => ({ PlayAudioButton: () => null }))
vi.mock('@/components/settings/shared', () => ({ SettingsPageHeader: () => null }))
vi.mock('@/hooks/useCompanion', () => ({ useSideCompanion: () => ({ ask: 'Ask' }) }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh' } }),
}))

beforeEach(() => {
  request.mockReset()
  window.getSelection()?.removeAllRanges()
})

function select(start: HTMLElement, end = start) {
  const range = document.createRange()
  range.setStart(start.firstChild!, 0)
  range.setEnd(end.lastChild!, end.lastChild!.textContent!.length)
  Object.defineProperty(range, 'getClientRects', {
    value: () => [{ left: 400, right: 520, top: 200, bottom: 220, width: 120, height: 20 }],
  })
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  fireEvent.mouseUp(start)
}

function showToolbar() {
  const rootRef = createRef<HTMLDivElement>()
  render(
    <>
      <div ref={rootRef}>
        <section data-chat-message-id="10" data-chat-message-role="user">
          <span>Question</span>
        </section>
        <section data-chat-message-id="11" data-chat-message-role="assistant">
          <span className="katex">
            {createElement(
              'math',
              null,
              createElement('annotation', { encoding: 'application/x-tex' }, '\\alpha')
            )}
            <span>α</span>
          </span>
          <div data-followup-tree="enabled">
            <span>Child</span>
          </div>
        </section>
        <section data-chat-message-id="12" data-chat-message-role="assistant">
          <span>Next</span>
        </section>
      </div>
      <SelectionSpeechToolbar rootRef={rootRef} feedbackSessionId="s" />
      <ToastViewport />
    </>
  )
}

describe('Teaching feedback', () => {
  it('saves the original TeX and message location and allows immediate withdrawal', async () => {
    request.mockResolvedValue({ id: 3, previous: null, reason: '' })
    showToolbar()
    select(screen.getByText('α'))
    fireEvent.click(screen.getByRole('button', { name: 'feedback.good' }))
    expect(request).toHaveBeenCalledWith('', 'POST', {
      session: 's',
      message: '11',
      quote: '$\\alpha$',
      rating: 'good',
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(request).toHaveBeenLastCalledWith('/3', 'DELETE')
  })

  it('can add a reason without sending a chat turn', async () => {
    request.mockResolvedValue({ id: 4, previous: 'good', reason: '' })
    showToolbar()
    select(screen.getByText('Next'))
    fireEvent.click(screen.getByRole('button', { name: 'feedback.bad' }))
    fireEvent.click(await screen.findByRole('button', { name: 'feedback.reason' }))
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Please explain the last step.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(request).toHaveBeenLastCalledWith('/4', 'PATCH', {
      reason: 'Please explain the last step.',
    })
    await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument())
  })

  it('rejects selections from the learner, follow-ups, or multiple answers', () => {
    showToolbar()
    for (const text of ['Question', 'Child']) {
      select(screen.getByText(text))
      expect(feedbackTarget()).toBeNull()
      expect(screen.queryByRole('button', { name: 'feedback.good' })).not.toBeInTheDocument()
    }
    select(screen.getByText('α'), screen.getByText('Next'))
    expect(feedbackTarget()).toBeNull()
    expect(request).not.toHaveBeenCalled()
  })

  it('opens report evidence and edits the saved feedback in settings', async () => {
    const record = {
      id: 3,
      quote: 'passage',
      rating: 'good',
      reason: '',
      created: 123,
      points: ['proof'],
    }
    const overview = {
      total: 1,
      pending: 0,
      records: [record],
      report_total: 1,
      enabled: false,
      can_review: true,
      reports: [{ id: 1, created: 234, summary: 'report text', evidence: [3] }],
    }
    request
      .mockResolvedValue(overview)
      .mockResolvedValueOnce(overview)
      .mockResolvedValueOnce({
        ...record,
        snapshot: { prior: [], question: 'My question', reply: 'My response' },
      })
    render(<TeachingFeedbackSection />)
    expect(await screen.findByRole('button', { name: /立即分析/ })).toBeDisabled()
    fireEvent.click(screen.getByText(/#1 ·/))
    fireEvent.click(screen.getByRole('button', { name: '#3' }))
    expect(await screen.findByText('查看原文及上下文')).toBeInTheDocument()
    expect(request).toHaveBeenLastCalledWith('/3')
    fireEvent.click(screen.getByRole('radio', { name: 'feedback.bad' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Unclear' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(request).toHaveBeenCalledWith('/3', 'PATCH', { rating: 'bad', reason: 'Unclear' })
    await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('checkbox'))
    expect(request).toHaveBeenCalledWith('/schedule', 'PUT', { enabled: true })
    await waitFor(() => expect(screen.getByRole('checkbox')).toBeEnabled())
  })
})
