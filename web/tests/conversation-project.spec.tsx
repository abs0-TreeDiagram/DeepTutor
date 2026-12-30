import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ConversationProject,
  useConversationProject,
} from '@/features/chat/components/ConversationProject'
import { apiFetch } from '@/shared/api/client'
import { scopedUrl } from '@/lib/workspace-scope'

vi.mock('@/shared/api/client', () => ({ apiFetch: vi.fn() }))
vi.mock('@/features/projects/ConversationSchedules', () => ({
  ConversationSchedules: (props: { sessionId: string; projectId: string; draft?: string }) => (
    <div role="dialog">
      {props.sessionId} / {props.projectId} / {props.draft}
    </div>
  ),
}))

const saved = new Map<string, string>()
const projects = [
  { id: 'a', name: '晨读' },
  { id: 'b', name: '数学' },
]
beforeEach(() => {
  vi.mocked(apiFetch).mockImplementation(async (input, options) => {
    const url = new URL(String(input), location.origin)
    if (options?.method === 'PUT') {
      const body = JSON.parse(String(options.body))
      if (body.project === 'b' && body.session_id === 'refused')
        return Response.json({ detail: '已归档' }, { status: 409 })
      saved.set(body.session_id, body.project)
      return Response.json({ project: body.project })
    }
    return Response.json({
      projects,
      project: saved.get(url.searchParams.get('session_id') || '') || '',
      archived: false,
    })
  })
})
afterEach(() => {
  cleanup()
  saved.clear()
  vi.clearAllMocks()
})

function Composer({ sid, request }: { sid?: string; request?: string }) {
  const choice = useConversationProject({
    sid,
    workspace: 'ws_a',
    enabled: true,
    sessionKey: 'draft',
  })
  return (
    <ConversationProject
      key={choice.key}
      selection={choice}
      disabled={false}
      scheduleRequest={request}
    />
  )
}

it('keeps the first-turn choice local and pins requests to the active workspace', async () => {
  render(<Composer />)
  fireEvent.change(await screen.findByLabelText('当前工作项目'), { target: { value: 'a' } })
  expect(screen.getByDisplayValue('晨读')).toBeTruthy()
  expect(screen.getByRole('link', { name: '文件' }).getAttribute('href')).toBe(
    scopedUrl('/projects?project=a', 'ws_a')
  )
  expect(screen.queryByText('安排任务')).toBeNull()
  expect(saved.size).toBe(0)
})

it('saves per branch, never shows the previous choice in a second branch, and supports deselection', async () => {
  const view = render(<Composer sid="life_a" />)
  fireEvent.change(await screen.findByLabelText('当前工作项目'), { target: { value: 'a' } })
  await screen.findByDisplayValue('晨读')
  expect(saved.get('life_a')).toBe('a')
  view.rerender(<Composer sid="life_b" />)
  expect(screen.queryByDisplayValue('晨读')).toBeNull()
  await screen.findByDisplayValue('未选择项目')
  view.rerender(<Composer sid="life_a" />)
  fireEvent.change(await screen.findByDisplayValue('晨读'), { target: { value: '' } })
  await waitFor(() => expect(saved.get('life_a')).toBe(''))
  await screen.findByDisplayValue('未选择项目')
})

it('keeps the last saved choice on a rejected change and opens a task proposal in the same chat', async () => {
  saved.set('refused', 'a')
  const view = render(<Composer sid="refused" />)
  fireEvent.change(await screen.findByLabelText('当前工作项目'), { target: { value: 'b' } })
  await screen.findByText(/已归档/)
  expect(screen.getByDisplayValue('晨读')).toBeTruthy()
  view.rerender(<Composer sid="refused" request="proposal" />)
  expect((await screen.findByRole('dialog')).textContent).toBe('refused / a / proposal')
})
