import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { CreateTopicWizard } from '@/components/space/learning/CreateTopicWizard'
import { initI18n } from '@/i18n/init'

const { createTopic, api, hydrate } = vi.hoisted(() => ({
  createTopic: vi.fn(),
  api: vi.fn(),
  hydrate: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ apiFetch: api, apiUrl: (value: string) => value }))
vi.mock('@/lib/learning-api', () => ({ createMasteryTopic: createTopic }))
vi.mock('@/hooks/useLLMOptions', () => ({
  useLLMOptions: () => ({
    options: Array.from({ length: 20 }, (_, i) => ({
      profile_id: 'tutor',
      profile_name: 'Tutor',
      model_id: String(i),
      model: 'model-' + i,
      model_name: 'model-' + i,
      provider: 'openai',
    })),
    activeDefault: null,
    loading: false,
    error: false,
  }),
}))
vi.mock('@/hooks/useTopicSourceLibrary', () => ({
  useTopicSourceLibrary: () => ({
    candidates: [{ key: 'item', kind: 'file', kbName: 'math', sourceId: 'original.pdf' }],
  }),
  hydrateTopicSource: hydrate,
  catalogTranslate: () => (_zh: string, en: string) => en,
  toggleSourceSelection: () => new Set(['item']),
}))
vi.mock('@/components/space/learning/TopicWizardSteps', () => ({
  GoalStep: ({ onGoal }: { onGoal: (text: string) => void }) => (
    <button onClick={() => onGoal('Vectors')}>Set goal</button>
  ),
  SourcesStep: ({ onToggle }: { onToggle: (text: string) => void }) => (
    <button onClick={() => onToggle('item')}>Pick PDF</button>
  ),
}))

initI18n('en')
const project = {
  id: 'p',
  goal: 'Vectors',
  emoji: '📘',
  sources: [{ kb: 'math', path: 'original.pdf' }],
  target: 'math',
  proposal: { title: 'Vectors', scope: 'Core', chapters: ['Projections'], questions: [] },
  revision: 1,
  status: 'plan',
  message: 'Confirm',
}
const file = {
  kind: 'file',
  label: 'Final.pdf',
  source_id: 'Final.pdf',
  metadata: { kb_name: 'math', path: 'Final.pdf' },
}
const setup = () =>
  render(
    <CreateTopicWizard
      onClose={vi.fn()}
      returnFocusRef={{ current: null }}
      onCreated={vi.fn()}
      onEnglishCreated={vi.fn()}
    />
  )
it('opens an English course without a knowledge outline and preserves work when switching modes', async () => {
  const created = vi.fn()
  render(
    <CreateTopicWizard
      onClose={vi.fn()}
      returnFocusRef={{ current: null }}
      onCreated={vi.fn()}
      onEnglishCreated={created}
    />
  )
  await click('Set goal')
  await click('English learning')
  expect(screen.queryByText('Tutorial projects')).toBeNull()
  fireEvent.change(screen.getByLabelText('Course name'), { target: { value: 'Practice' } })
  await click('Knowledge path')
  expect(screen.getByText('Choose sources').closest('button')?.disabled).toBe(false)
  await click('English learning')
  api.mockResolvedValueOnce(Response.json({ id: 'course1' }))
  await click('Start learning English')
  expect(created).toHaveBeenCalledWith({ id: 'course1' })
  expect(api.mock.calls.at(-1)?.[0]).toBe('/api/mastery-paths/english')
  expect(JSON.parse(api.mock.calls.at(-1)?.[1].body)).toMatchObject({
    title: 'Practice',
    llm_selection: null,
  })
  expect(createTopic).not.toHaveBeenCalled()
})

async function click(name: string) {
  const button = await screen.findByRole('button', { name })
  await act(async () => {
    fireEvent.click(button)
  })
}
async function select() {
  await click('Set goal')
  await click('Choose sources')
  await click('Pick PDF')
}

beforeEach(() => {
  vi.clearAllMocks()
  hydrate.mockResolvedValue({ kind: 'file', label: 'Original' })
  createTopic.mockResolvedValue({})
})

it('retains direct creation without invoking Codex', async () => {
  setup()
  await select()
  await click('Design the outline with the tutor')
  await waitFor(() => expect(createTopic).toHaveBeenCalledTimes(1))
  expect(api).not.toHaveBeenCalled()
  expect(createTopic.mock.calls[0][0].sources[1].label).toBe('Original')
  expect(createTopic.mock.calls[0][0].project_policy).toEqual({ mode: 'auto', instructions: '' })
})

it('creates an empty linked classroom with reference materials without a goal or tutorial', async () => {
  const onCreated = vi.fn()
  render(
    <CreateTopicWizard
      onClose={vi.fn()}
      returnFocusRef={{ current: null }}
      onCreated={onCreated}
      onEnglishCreated={vi.fn()}
    />
  )
  const topic = {path_id:'path', classroom:{course_id:'yanhe'}}
  api.mockResolvedValueOnce(Response.json([{ id: 'yanhe', title: 'Analysis', lectures: [] }]))
  await click('Classroom path')
  expect(screen.queryByText('Set goal')).toBeNull()
  expect(screen.queryByText('Tutorial projects')).toBeNull()
  fireEvent.click(await screen.findByRole('radio'))
  await click('Choose sources')
  await click('Pick PDF')
  api.mockResolvedValueOnce(Response.json(topic))
  await click('Create classroom path')
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(topic, null))
  expect(api.mock.calls.at(-1)?.[0]).toBe('/api/yanhe/classroom')
  expect(JSON.parse(api.mock.calls.at(-1)?.[1].body)).toMatchObject({
    course_id: 'yanhe', sources: [{kind: 'file',label:'Original'}], llm_selection: null
  })
  expect(createTopic).not.toHaveBeenCalled()
})

it('passes the original project instructions to the tutor and ignores inactive drafts', async () => {
  const mounted = setup()
  await click('Set goal')
  fireEvent.click(screen.getByLabelText('Custom projects'))
  expect(screen.getByRole('button', { name: 'Choose sources' })).toBeDisabled()
  const instructions = 'Only these two projects.\n1) Proof\n2) Code'
  fireEvent.change(screen.getByLabelText('Project instructions'), {
    target: { value: instructions },
  })
  await click('Choose sources')
  await click('Pick PDF')
  await click('Design the outline with the tutor')
  expect(createTopic.mock.calls[0][0].project_policy).toEqual({ mode: 'custom', instructions })
  mounted.unmount()
  setup()
  fireEvent.click(screen.getByLabelText('Custom projects'))
  fireEvent.change(screen.getByLabelText('Project instructions'), {
    target: { value: instructions },
  })
  fireEvent.click(screen.getByLabelText('No projects'))
  await select()
  await click('Design the outline with the tutor')
  expect(createTopic.mock.calls[1][0].project_policy).toEqual({ mode: 'none', instructions: '' })
})

it('keeps one project brief through Codex planning, reopening and course creation', async () => {
  const spec = { chapter: '1', title: 'Proof', question: 'What makes it unique?', reviewable: true }
  const policy = { mode: 'custom', instructions: 'Proof and code. Add more if useful.' }
  const saved = {
    ...project,
    project_policy: policy,
    proposal: { ...project.proposal, projects: [spec] },
  }
  api.mockImplementation(async (_path: string, init: RequestInit) => {
    if (init.method === 'GET') return Response.json({ projects: [saved] })
    return Response.json(saved)
  })
  const mounted = setup()
  fireEvent.click(screen.getByLabelText('Custom projects'))
  fireEvent.change(screen.getByLabelText('Project instructions'), { target: { value: 'Proof' } })
  await select()
  await click('Write a tutorial with Codex')
  expect(screen.getByLabelText('Project instructions')).toHaveValue('Proof')
  fireEvent.change(screen.getByLabelText('Project instructions'), {
    target: { value: policy.instructions },
  })
  await click('Ask Codex for a plan')
  await screen.findByText(spec.question)
  expect(screen.getByText(/Review recommended/)).toBeVisible()
  expect(JSON.parse(api.mock.calls[0][1].body).project_policy).toEqual(policy)
  mounted.unmount()
  Object.assign(saved, { status: 'ready', source: file, revision: 3 })
  setup()
  await click('Tutorial projects')
  fireEvent.click(await screen.findByText('Vectors'))
  await click('Design the outline using only this PDF')
  expect(createTopic.mock.calls[0][0]).toMatchObject({
    project_policy: policy,
    tutorial_projects: [spec],
    sources: [{ kind: 'goal' }, file],
  })
})

it('keeps the tutor list anchored to its button in a short tutorial dialog', async () => {
  api.mockResolvedValueOnce(Response.json({ projects: [] }))
  setup()
  await click('Tutorial projects')
  const trigger = await screen.findByRole('button', { name: 'Select model' })
  const rect = vi.spyOn(trigger, 'getBoundingClientRect')
  rect.mockReturnValue(new DOMRect(60, 40, 120, 32))
  await click('Select model')
  // jsdom hides [popover] but does not implement the browser's showPopover().
  const last = screen.getByRole('button', { name: 'model-19 | Tutor', hidden: true })
  const menu = last.closest<HTMLElement>('[popover="manual"]')!
  expect(menu.style.left).toBe('60px')
  expect(parseFloat(menu.style.top)).toBeGreaterThanOrEqual(72)
  const y = window.innerHeight - 100
  rect.mockReturnValue(new DOMRect(60, y, 120, 32))
  fireEvent(window, new Event('resize'))
  expect(parseFloat(menu.style.bottom)).toBeGreaterThanOrEqual(100)
  expect(parseFloat(menu.style.maxHeight)).toBeLessThanOrEqual(y)
  fireEvent.scroll(menu)
  fireEvent.click(last)
  expect(trigger).toHaveTextContent('model-19')
  await click('Select model')
  fireEvent.keyDown(trigger, { key: 'Escape' })
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(trigger).toHaveFocus()
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})

it('waits for both confirmations and uses only the published PDF after reopening', async () => {
  const saved = { ...project }
  api.mockImplementation(async (_path: string, init: RequestInit) => {
    if (init.method === 'GET') return Response.json({ projects: [saved] })
    const input = JSON.parse(String(init.body))
    if (input.action === 'write')
      Object.assign(saved, { status: 'review', preview: true, revision: 2 })
    if (input.action === 'publish')
      Object.assign(saved, { status: 'ready', source: file, revision: 3 })
    return Response.json(saved)
  })
  const mounted = setup()
  await select()
  await click('Write a tutorial with Codex')
  await click('Ask Codex for a plan')
  await screen.findByText('Projections')
  expect(JSON.parse(api.mock.calls[0][1].body).sources).toEqual(project.sources)
  await click('Approve and write')
  await screen.findByText('Preview PDF')
  expect(createTopic).not.toHaveBeenCalled()
  mounted.unmount()
  setup()
  await click('Tutorial projects')
  fireEvent.click(await screen.findByText('Vectors'))
  await click('Approve and index PDF')
  fireEvent.click(screen.getByLabelText('No projects'))
  await click('Design the outline using only this PDF')
  await waitFor(() => expect(createTopic).toHaveBeenCalledTimes(1))
  expect(hydrate).not.toHaveBeenCalled()
  expect(createTopic.mock.calls[0][0]).toMatchObject({
    modules: [],
    project_policy: { mode: 'none', instructions: '' },
    goal: 'Vectors',
    emoji: '📘',
    sources: [{ kind: 'goal', excerpt: 'Vectors' }, file],
  })
})
