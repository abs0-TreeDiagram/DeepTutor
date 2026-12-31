import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { initI18n } from '@/i18n/init'
import { NotationAction, NotationPanel, NotationSwitch } from '@/features/chat/messages/Notation'
import { mayUseSymbols, NotationStore } from '@/features/chat/messages/notation-store'

initI18n('en')
const request = vi.fn<typeof fetch>()
const reply = { symbol: 'x', meaning: 'height', note: 'in metres' }
const saved = { state: 'done', revision: 'reply1', rows: [reply] }
beforeEach(() => {
  request.mockReset()
  vi.stubGlobal('fetch', request)
})
afterEach(() => vi.unstubAllGlobals())

it('enables notation for a draft without writing to another conversation', () => {
  const onDraft = vi.fn()
  render(<NotationSwitch onDraft={onDraft} />)
  const control = screen.getByRole('switch')
  expect(control).toHaveAttribute('aria-checked', 'false')
  fireEvent.click(control)
  expect(onDraft).toHaveBeenCalledWith(true)
  expect(request).not.toHaveBeenCalled()
})

it('loads the setting for the current session and persists a change', async () => {
  request
    .mockResolvedValueOnce(Response.json({ enabled: true }))
    .mockResolvedValueOnce(Response.json({ enabled: false }))
  render(<NotationSwitch session="abc" />)
  const control = screen.getByRole('switch')
  await waitFor(() => expect(control).toHaveAttribute('aria-checked', 'true'))
  fireEvent.click(control)
  await waitFor(() => expect(control).toHaveAttribute('aria-checked', 'false'))
  expect(request).toHaveBeenLastCalledWith(
    expect.stringContaining('/sessions/abc/notation'),
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ enabled: false }),
    })
  )
})

it('loads visible replies together, opens on demand and corrects one saved version', async () => {
  expect(mayUseSymbols('Text only')).toBe(false)
  expect(mayUseSymbols('设 $x$ 为高度。')).toBe(true)
  const store = new NotationStore('abc')
  const updated = { ...reply, meaning: 'distance' }
  request
    .mockResolvedValueOnce(Response.json({ 1: saved, 2: { state: 'empty' } }))
    .mockResolvedValueOnce(Response.json({ ...saved, revision: 'reply2', rows: [updated] }))
  render(
    <>
      <NotationPanel store={store} id={1} readOnly={false} />
      <NotationAction store={store} id={1} />
      <NotationPanel store={store} id={2} readOnly={false} />
    </>
  )
  const toggle = await screen.findByRole('button', { name: /Notation · 1/ })
  expect(request).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0][1]?.body).toBe(JSON.stringify({ ids: [1, 2] }))
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  fireEvent.click(toggle)
  expect(screen.getByText('height')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Correct' }))
  fireEvent.change(screen.getByLabelText('Meaning 1'), { target: { value: 'distance' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await screen.findByText('distance')
  expect(request).toHaveBeenLastCalledWith(
    expect.stringContaining('/messages/1/notation'),
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ revision: 'reply1', rows: [updated] }),
    })
  )
})

it('allows manual generation for historical replies and hides the control once filled', async () => {
  const store = new NotationStore('old')
  request.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json(saved))
  render(
    <>
      <NotationPanel store={store} id={7} readOnly={false} />
      <NotationAction store={store} id={7} />
    </>
  )
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  const generate = screen.getByRole('button', { name: 'Explain the symbols in this reply' })
  fireEvent.click(generate)
  await screen.findByRole('button', { name: /Notation · 1/ })
  expect(generate).not.toBeInTheDocument()
  expect(request).toHaveBeenLastCalledWith(
    expect.stringContaining('/messages/7/notation'),
    expect.objectContaining({ method: 'POST' })
  )
})
