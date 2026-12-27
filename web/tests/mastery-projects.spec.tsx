import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ProjectWorkspace } from '@/components/space/learning/ProjectWorkspace'
import { initI18n } from '@/i18n/init'
import type { ProjectState, ProjectVersion } from '@/lib/mastery-projects'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@/shared/api/client', () => ({ requestJson: request, requestBlob: vi.fn() }))
vi.mock('@/components/chat/home/ModelSelector', () => ({ default: () => null }))
vi.mock('@/components/common/MarkdownRenderer', () => ({
  default: ({ content }: { content: string }) => <p>{content}</p>,
}))
vi.mock('@/hooks/useLLMOptions', () => ({ useLLMOptions: () => ({}) }))
initI18n('en')

const path = '/api/mastery-paths/projects/geometry/proof'
const model = { profile_id: 'instructor', model_id: 'tutor' }
const version: ProjectVersion = {
  id: 'v1',
  name: 'Proof one',
  created_at: 100,
  score: null,
  feedback: '',
  files: [{ name: 'proof.md', size: 7 }],
}
let state: ProjectState

beforeEach(() => {
  request.mockReset()
  state = {
    name: 'Project',
    question: 'Why is it unique?',
    revision: 1,
    reviewable: true,
    closed: false,
    mastered: false,
    removed: false,
    archived: false,
    review_version_id: null,
    versions: [],
    messages: [],
  }
  request.mockImplementation(async (url: string, init: RequestInit) => {
    if (url === path + '/main')
      return {
        messages: [{ id: 'one', role: 'user', content: 'Earlier idea' }],
        has_more: false,
      }
    if (init.method !== 'POST') return state
    const updated = structuredClone(state)
    updated.revision += 1
    if (url === path + '/upload') {
      updated.versions.push(structuredClone(version))
    } else {
      const body = JSON.parse(String(init.body))
      switch (body.action) {
        case 'chat':
          updated.messages.push({
            role: 'user',
            content: body.message,
            version_id: body.version_id,
          })
          break
        case 'grade': {
          const v = updated.versions.find(item => item.id === body.version_id)!
          v.score = 0
          v.feedback = 'Check the boundary.'
          break
        }
        case 'master':
          updated.review_version_id = body.version_id
          updated.mastered = true
          break
        case 'revoke':
          updated.review_version_id = null
          updated.mastered = false
          break
        case 'close':
        case 'reopen':
          updated.closed = body.action === 'close'
          break
      }
    }
    state = updated
    return state
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function open() {
  render(<ProjectWorkspace pathId="geometry" kpId="proof" selection={model} />)
  await screen.findByText('Why is it unique?')
}
async function click(name: string | RegExp) {
  const button = await screen.findByRole('button', { name })
  await act(async () => {
    fireEvent.click(button)
  })
}
const input = () => screen.getByLabelText('Project message')
const lastAction = () => JSON.parse(request.mock.lastCall![1].body)

it('stages files without sending and attaches chosen material only on the next discussion', async () => {
  await open()
  fireEvent.change(screen.getByLabelText('Select project files'), {
    target: { files: [new File(['content'], 'proof.md'), new File(['more'], 'figure.pdf')] },
  })
  fireEvent.change(screen.getByLabelText('Version name'), { target: { value: 'Proof one' } })
  expect(request).toHaveBeenCalledTimes(1)
  await click('Stage new version')
  const [url, init] = request.mock.lastCall!
  expect(url).toBe(path + '/upload')
  expect(init.body.get('name')).toBe('Proof one')
  expect(init.body.getAll('files')).toHaveLength(2)
  expect(init.body.get('revision')).toBe('1')
  expect(screen.queryByRole('button', { name: /Confirm mastery/ })).toBeNull()
  await click('Attach for discussion')
  expect(request).toHaveBeenCalledTimes(2)
  await click('Main chat')
  await screen.findByText('Earlier idea')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Me' }))
  fireEvent.change(input(), { target: { value: 'Any hint?' } })
  await click('Send')
  expect(lastAction()).toEqual({
    revision: 2,
    action: 'chat',
    version_id: 'v1',
    message: 'Any hint?',
    main_ids: ['one'],
    llm_selection: model,
  })
  expect(state.versions[0].score).toBeNull()
  expect(input()).toHaveValue('')
  fireEvent.change(input(), { target: { value: 'Continue' } })
  await click('Send')
  expect(lastAction()).not.toHaveProperty('version_id')
  expect(lastAction().main_ids).toEqual([])
})

it('requires an explicit grading click and allows confirmation even at zero, independent of closing', async () => {
  state.versions.push(version)
  await open()
  await click('Request grading')
  fireEvent.change(input(), { target: { value: 'Verify all cases.' } })
  fireEvent.keyDown(input(), { key: 'Enter' })
  expect(request).toHaveBeenCalledTimes(1)
  await click('Submit for grading')
  expect(lastAction()).toMatchObject({
    action: 'grade',
    version_id: 'v1',
    message: 'Verify all cases.',
  })
  expect(state.mastered).toBe(false)
  expect(screen.getByText('Score · 0')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Request grading' })).toBeNull()
  await click('Confirm mastery with this version')
  expect(lastAction()).toMatchObject({ revision: 2, action: 'master', version_id: 'v1' })
  await click('Close project')
  expect(screen.queryByLabelText('Project message')).toBeNull()
  expect(state.review_version_id).toBe('v1')
  expect(screen.getByRole('button', { name: 'Delete version Proof one' })).toBeDisabled()
  expect(screen.getByText(/Before deleting/)).toBeVisible()
  expect(lastAction().action).toBe('close')
  await click('Revoke mastery and stop reviews')
  expect(lastAction()).toMatchObject({ action: 'revoke' })
  await click('Reopen project')
  expect(input()).toBeEnabled()
})

it('does not offer a mastery action for projects without review or for retired work', async () => {
  state.reviewable = false
  state.versions.push({ ...version, score: 70 })
  await open()
  expect(screen.queryByRole('button', { name: /Confirm mastery/ })).toBeNull()
  state = { ...state, removed: true }
  await click('Refresh project')
  expect(screen.queryByLabelText('Project message')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Choose files' })).toBeNull()
  expect(screen.queryByRole('button', { name: /Delete version/ })).toBeNull()
  expect(screen.getByText('proof.md')).toBeVisible()
})

it('keeps the chosen proof until an explicit switch and flags versions without review material', async () => {
  state.mastered = true
  state.review_version_id = version.id
  state.versions = [
    { ...version, score: 20, anchor_count: 1 },
    { ...version, id: 'v2', name: 'Proof two', score: 95, anchor_count: 0, created_at: 200 },
  ]
  await open()
  expect(screen.getByText(/This version has no verified material/)).toBeVisible()
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  await click('Switch review version')
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Proof two'))
  expect(request).toHaveBeenCalledTimes(1)
  expect(state.review_version_id).toBe('v1')
  await click('Switch review version')
  expect(lastAction()).toMatchObject({ action: 'master', version_id: 'v2' })
  expect(screen.getByText(/Reviews are paused/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Delete version Proof two' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Delete version Proof one' })).toBeEnabled()
})

it('preserves work after an out-of-date request and never resubmits it on reload', async () => {
  await open()
  request.mockRejectedValueOnce(new Error('Stale revision'))
  fireEvent.change(input(), { target: { value: 'Keep this question' } })
  await click('Send')
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Stale revision'))
  expect(input()).toHaveValue('Keep this question')
  await click('Reload')
  expect(input()).toHaveValue('Keep this question')
  expect(request).toHaveBeenCalledTimes(3)
})
