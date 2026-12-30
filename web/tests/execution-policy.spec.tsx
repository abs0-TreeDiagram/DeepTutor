import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ExecutionPolicyButton } from '@/features/chat/components/ExecutionPolicyButton'
import { apiFetch } from '@/shared/api/client'

vi.mock('@/shared/api/client', () => ({ apiFetch: vi.fn() }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const endpoint = '/api/execution-policy/session/life_test?dt_workspace=math'
const mockApi = vi.mocked(apiFetch)
const writes = () => mockApi.mock.calls.filter(([, init]) => init?.method === 'PUT')
beforeEach(() => {
  mockApi.mockImplementation(async (_url, init) => {
    const { policy } = JSON.parse(String(init?.body ?? '{}'))
    return Response.json({ policy: policy ?? 'inherit', default_policy: 'auto' })
  })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

async function openDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'Code execution policy' }))
  return await screen.findByRole('radio', { name: /Follow the global policy/ })
}

it('requires explicit confirmation before saving a conversation-specific full grant', async () => {
  render(<ExecutionPolicyButton sessionId="life_test" workspaceId="math" />)
  expect(await openDialog()).toBeChecked()
  expect(screen.getByText(/short excerpt from the task/)).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: /Full permissions/ }))
  expect(screen.getByText(/outside the project using the account/)).toBeTruthy()
  expect(writes()).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Allow unreviewed execution' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(writes()).toEqual([
    [endpoint, expect.objectContaining({ body: JSON.stringify({ policy: 'full' }) })],
  ])
})

it('discards an unsaved choice when switching branches', async () => {
  const view = render(<ExecutionPolicyButton sessionId="life_test" workspaceId="math" />)
  await openDialog()
  fireEvent.click(screen.getByRole('radio', { name: /Full permissions/ }))
  view.rerender(<ExecutionPolicyButton sessionId="other" workspaceId="bio" />)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(await openDialog()).toBeChecked()
  expect(writes()).toHaveLength(0)
})

it('retains a failed edit and allows retry or cancellation', async () => {
  render(<ExecutionPolicyButton sessionId="life_test" workspaceId="math" />)
  await openDialog()
  fireEvent.click(screen.getByRole('radio', { name: /Block code execution/ }))
  mockApi.mockResolvedValueOnce(Response.json({ detail: 'Unavailable' }, { status: 409 }))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Unavailable')
  expect(screen.getByRole('radio', { name: /Block code execution/ })).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(writes()).toHaveLength(1)
})
