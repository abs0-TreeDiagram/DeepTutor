import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import MasteryTopicPage from '@/app/(workspace)/learning/mastery/[pathId]/page'
import { useMasteryOpening } from '@/hooks/useMasteryOpening'
import type { MasteryMode } from '@/lib/mastery-mode'
import { consumePendingPrompt } from '@/lib/pending-prompt'
import { initI18n } from '@/i18n/init'

initI18n('en')
let next = { action: 'review', knowledge_point_name: 'Quadratics', session_id: '' }
const topic = {
  path_id: 'algebra',
  name: 'Algebra',
  metadata: { goal: 'Algebra' },
  sources: [],

  map: { counts: { total: 1, mastered: 1 }, modules: [] },
  session_count: 1,
  reviews: [],
}
vi.mock('next/navigation', () => ({
  useParams: () => ({ pathId: 'algebra' }),
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/learning/mastery/algebra',
}))
vi.mock('@/lib/learning-api', async original => ({
  ...(await original<typeof import('@/lib/learning-api')>()),
  fetchMasteryTopic: async () => ({ ...topic, next }),
  fetchMasteryTopicSessions: async () => [{ session_id: 'old-outline', mode: 'outline' }],
  fetchMasteryReviewStrategies: async () => ({ strategies: [] }),
  fetchLearningBoard: async () => ({
    modules: [{
      id: 'm1', name: 'Equations', total: 1, mastered: 0,
      cards: [{ id: 'kp1', name: 'Roots', status: 'new', type: 'memory', mastery_level: 0 }],
    }],
  }),
  fetchObjectiveReport: async () => ({
    id: 'kp1', gate: 'quantitative', mastery: 0, threshold: 0.9, attempts: [], errors: [],
  }),
}))
vi.mock('@/hooks/useMasteryPathActivity', () => ({
  useMasteryPathActivity: () => ({ revision: 1 }),
}))
vi.mock('@/components/layout/instance-crumbs', () => ({ MasteryPathCrumb: () => null }))
vi.mock('@/components/space/learning/SessionCamp', () => ({ SessionCamp: () => null }))

function Opening({
  pathId,
  mode,
  send,
}: {
  pathId: string
  mode: MasteryMode
  send: (s: string) => boolean
}) {
  useMasteryOpening({
    pathId,
    topicReady: true,
    hasMessages: false,
    sessionLoading: false,
    sessionError: null,
    sessionMode: mode,
    isStreaming: false,
    submit: send,
  })
  return null
}

it('prefills only the chosen subject when starting study from the board', async () => {
  const original = next
  try {
    next = { action: 'probe', knowledge_point_name: 'Roots', session_id: '' }
    render(<MasteryTopicPage />)
    expect(await screen.findByText('Choose between practice and an explanation')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    fireEvent.click(await screen.findByRole('button', { name: /Roots/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Start tutoring' }))
    expect(consumePendingPrompt('mastery_path')).toBe("I'd like to study Roots.")
  } finally {
    next = original
  }
})

describe('the topic review action', () => {
  it('opens a new review when the most recent conversation designed the outline', async () => {
    render(<MasteryTopicPage />)
    expect(await screen.findByRole('link', { name: 'Start this review' })).toHaveAttribute(
      'href',
      '/learning/mastery/algebra/sessions?mode=review'
    )
  })

  it('resumes a pending question in its original conversation', async () => {
    const original = next
    try {
      next = { action: 'answer_pending', knowledge_point_name: 'Quadratics', session_id: 'quiz' }
      render(<MasteryTopicPage />)
      expect(
        await screen.findByRole('link', { name: 'Answer in the original session' })
      ).toHaveAttribute('href', '/learning/mastery/algebra/sessions/quiz')
    } finally {
      next = original
    }
  })

  it("only sends the selected topic's message in its review conversation", async () => {
    const page = render(<MasteryTopicPage />)
    const link = await screen.findByRole('link', { name: 'Start this review' })
    link.addEventListener('click', e => e.preventDefault())
    fireEvent.click(link)
    page.unmount()
    const send = vi.fn(() => true)
    const draft = render(<Opening pathId="biology" mode="study" send={send} />)
    expect(send).not.toHaveBeenCalled()
    draft.rerender(<Opening pathId="algebra" mode="study" send={send} />)
    expect(send).not.toHaveBeenCalled()
    draft.rerender(<Opening pathId="algebra" mode="review" send={send} />)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(expect.stringContaining('Quadratics'))
  })
})
