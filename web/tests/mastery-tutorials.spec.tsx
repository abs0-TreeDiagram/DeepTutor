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
      profile_id: 'tutor', profile_name: 'Tutor', model_id: String(i),
      model: 'model-' + i, model_name: 'model-' + i, provider: 'openai',
    })),
    activeDefault: null, loading: false, error: false,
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
    <CreateTopicWizard onClose={vi.fn()} returnFocusRef={{ current: null }} onCreated={vi.fn()} />
  )
async function click(name: string) {
  const button = await screen.findByRole('button', { name })
  await act(async () => { fireEvent.click(button) })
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
  await click('Design the outline using only this PDF')
  await waitFor(() => expect(createTopic).toHaveBeenCalledTimes(1))
  expect(hydrate).not.toHaveBeenCalled()
  expect(createTopic.mock.calls[0][0]).toMatchObject({
    modules: [],
    goal: 'Vectors',
    emoji: '📘',
    sources: [{ kind: 'goal', excerpt: 'Vectors' }, file],
  })
})
