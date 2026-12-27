import type { ReactNode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import MasteryPathPage from '@/app/(workspace)/learning/mastery/page'
import MasteryTopicPage from '@/app/(workspace)/learning/mastery/[pathId]/page'
import { fetchMasteryAskHint, fetchMasteryTopic, fetchMasteryTopicIndex } from '@/lib/learning-api'
import { learningLibrary } from '@/lib/learning-library'
import { readClientCache, withClientCache } from '@/lib/client-cache'
import { initI18n } from '@/i18n/init'

const { request, push } = vi.hoisted(() => ({ request: vi.fn(), push: vi.fn() }))
vi.mock('next/navigation', () => ({
  useParams: () => ({ pathId: 'algebra' }),
  useRouter: () => ({ push, replace: push }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/learning/mastery',
}))
vi.mock('@/lib/api', async original => ({
  ...(await original<typeof import('@/lib/api')>()),
  apiFetch: request,
  apiUrl: (path: string) => path,
}))
vi.mock('@/hooks/useMasteryPathActivity', () => ({
  useMasteryPathActivity: () => ({ revision: 1, refresh: vi.fn() }),
}))
vi.mock('@/components/layout/instance-crumbs', () => ({ MasteryPathCrumb: () => null }))
vi.mock('@/components/layout/PageChrome', () => ({
  PageBarSlot: ({ children }: { children: ReactNode }) => children,
}))
initI18n('en')

const point = { id: 'roots', name: 'Roots', type: 'memory', status: 'learning', mastery_level: 0.6 }
const moduleRow = { id: 'm1', name: 'Equations', objective: '', total: 1, mastered: 0 }
const topicUrl = '/api/mastery-paths/topics/algebra'
const libraryUrl = '/api/dashboard/learning-library/mastery'
const topic = (status: 'active' | 'archived', revision = 5) => ({
  path_id: 'algebra', name: 'Algebra', path_revision: revision,
  metadata: { goal: 'Learn algebra', status },
  sources: Array.from({ length: 6 }, (_, id) => ({
    id, kind: 'file', label: `Book ${id + 1}`, excerpt: id === 5 ? 'Solving quadratics' : '',
  })),
  map: {
    counts: { total: 1, mastered: 0 },
    modules: [{ ...moduleRow, knowledge_points: [point] }],
  },
  next: { action: 'probe', knowledge_point_id: 'roots', knowledge_point_name: 'Roots' },
  session_count: 1,
  reviews: [],
})
const writes = () => request.mock.calls.filter(([url]) => url === topicUrl + '/status')

beforeEach(() => {
  push.mockReset()
  request.mockReset().mockImplementation(async (url: string, init?: RequestInit) => {
    switch (url) {
      case topicUrl:
        return Response.json(topic('active'))
      case topicUrl + '/status': {
        const { status, expected_revision } = JSON.parse(String(init?.body))
        return Response.json(topic(status, expected_revision + 1))
      }
      case topicUrl + '/sessions':
        return Response.json({
          sessions: [{ session_id: 'old', title: 'Lesson one', updated_at: 100, message_count: 4 }],
        })
      case '/api/mastery-paths/review-strategies':
        return Response.json({ strategies: [] })
      case '/api/mastery-paths/progress/algebra/board':
        return Response.json({ modules: [{ ...moduleRow, cards: [{ ...point, next_review_at: 100 }] }] })
      case '/api/mastery-paths/progress/algebra/objectives/roots':
        return Response.json({
          objective: {
            ...point, gate: 'quantitative', threshold: 0.9, mastery: 0.6,
            attempts: [], errors: [], review: { due_at: 100, stability: 2 },
          },
        })
      default:
        throw new Error('Unexpected URL ' + url)
    }
  })
})

it('scopes session steps and hints without changing the course overview', async () => {
  request.mockImplementation(async () => Response.json(topic('active')))
  await fetchMasteryTopic('algebra')
  await fetchMasteryTopic('algebra', { masteryMode: 'study' })
  await fetchMasteryTopic('algebra', { sessionId: 'lesson 1', masteryMode: 'review' })
  await fetchMasteryAskHint('algebra', 'lesson 1', { masteryMode: 'review' })
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    topicUrl, topicUrl + '?mode=study', topicUrl + '?session_id=lesson+1&mode=review',
    topicUrl + '/ask-hint?session_id=lesson+1&mode=review',
  ])
})

it('keeps default dashboard and sidebar requests active-only and opts into the full index', async () => {
  const rows = [{ path_id: 'a', status: 'archived' }]
  request.mockImplementation(async () => Response.json({ topics: rows, items: [] }))
  await learningLibrary('mastery')
  await fetchMasteryTopicIndex()
  expect(await fetchMasteryTopicIndex({ status: 'all', cache: 'no-store' })).toEqual(rows)
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    libraryUrl, '/api/mastery-paths/topics/index', '/api/mastery-paths/topics/index?status=all',
  ])
  expect(request.mock.calls[2][1]).toEqual({ cache: 'no-store' })
})

it('counts courses by status, preserves workspace links and shows reminders only on Active', async () => {
  const reviews = [{ due: true, knowledge_point_name: 'Roots' }]
  request.mockImplementation(async (url: string) => url === '/api/mastery-paths/english' ? Response.json([]) : Response.json({ items: [
    { ...topic('active'), content_workspace_id: 'school', reviews },
    { ...topic('archived'), content_workspace_id: 'home', name: 'Old algebra', reviews },
  ] }))
  render(<MasteryPathPage />)
  expect(await screen.findByRole('button', { name: /^Active\s*1$/ })).toHaveAttribute('aria-pressed', 'true')
  expect(request).toHaveBeenCalledWith(libraryUrl + '?status=all', { cache: 'no-store' })
  expect(screen.getByRole('link', { name: /Start review/ })).toHaveAttribute('href', expect.stringContaining('dt_workspace=school'))
  expect(screen.queryByText('Old algebra')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /^Archived\s*1$/ }))
  expect(screen.getByRole('link', { name: /Open Old algebra/ })).toHaveAttribute('href', '/learning/mastery/algebra?dt_workspace=home')
  expect(screen.queryByRole('link', { name: /Start review/ })).not.toBeInTheDocument()
  expect(screen.queryByText('Algebra')).not.toBeInTheDocument()
  expect(writes()).toHaveLength(0)
})

it('keeps English courses in the same library and archives them without a review reminder', async () => {
  let row = { id:'a'.repeat(32), title:'Reading', article_count:3, term_count:5, archived:false, revision:1 }
  request.mockImplementation(async (url:string, init?: RequestInit) => {
    if(url === '/api/mastery-paths/english') return Response.json([row])
    if(url === '/api/mastery-paths/english/'+row.id && init?.method === 'POST'){
      const body=JSON.parse(String(init.body))
      if(body.revision!==row.revision)throw new Error('Wrong revision')
      row={...row,archived:body.action==='archive',revision:row.revision+1}
      return Response.json({course:row})
    }
    return Response.json({items:[]})
  })
  render(<MasteryPathPage />)
  expect(await screen.findByRole('link',{name:/Reading/})).toHaveAttribute('href','/learning/mastery/english/'+row.id)
  fireEvent.click(screen.getByRole('button',{name:'归档'}))
  fireEvent.click(await screen.findByRole('button',{name:/^Archived\s*1$/}))
  expect(screen.queryByRole('link',{name:/Start review/})).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button',{name:'恢复'}))
  expect(await screen.findByRole('button',{name:/^Active\s*1$/})).toBeInTheDocument()
  expect(row.revision).toBe(3)
})

it('archives the displayed revision and restores only on request, keeping histories and evidence readable', async () => {
  const changed = vi.fn()
  window.addEventListener('mastery-topics-changed', changed)
  try {
    await withClientCache('navigation:learning-index', async () => 'old index')
    render(<MasteryTopicPage />)
    fireEvent.click(await screen.findByText('More actions'))
    fireEvent.click(screen.getByRole('button', { name: 'Archive course' }))
    const restore = await screen.findByRole('button', { name: 'Restore course' })
    expect(readClientCache('navigation:learning-index')).toBeUndefined()
    expect(changed).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('Book 6'))
    expect(screen.getByText('Solving quadratics')).toBeVisible()
    expect(screen.getByText('Mastery outline')).toBeInTheDocument()
    for (const label of ['Next up', 'Next', 'More actions', 'Edit materials', 'Edit modules', 'Review plan', 'Start from a fresh angle']) {
      expect(screen.queryByText(label)).not.toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: 'Start a new learning session' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Lesson one/ }))
    expect(push).toHaveBeenCalledWith('/learning/mastery/algebra/sessions/old')
    for (const view of ['Outline', 'Board']) {
      fireEvent.click(screen.getByRole('button', { name: view }))
      fireEvent.click(await screen.findByRole('button', { name: /Roots/ }))
      expect(await screen.findByText('Quantitative gate: 90%')).toBeInTheDocument()
      expect(screen.queryByText('Spaced review')).not.toBeInTheDocument()
      expect(screen.queryByText('Start tutoring')).not.toBeInTheDocument()
      expect(screen.queryByText('I already know this — advance')).not.toBeInTheDocument()
    }
    expect(writes()).toHaveLength(1)
    fireEvent.click(restore)
    expect(await screen.findByText('Next up')).toBeInTheDocument()
    expect(screen.getByText('Review plan')).toBeInTheDocument()
    expect(changed).toHaveBeenCalledTimes(2)
    expect(writes().map(([, init]) => [init.method, JSON.parse(init.body)])).toEqual([
      ['PUT', { status: 'archived', expected_revision: 5 }],
      ['PUT', { status: 'active', expected_revision: 6 }],
    ])
  } finally {
    window.removeEventListener('mastery-topics-changed', changed)
  }
})

it.each([false, true])('keeps archived notes unless removal is explicit (%s)', async purge => {
  request.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return Response.json({deleted:true})
    if (url === topicUrl) return Response.json(topic('archived'))
    if (url.endsWith('/sessions')) return Response.json({sessions:[]})
    return Response.json({strategies:[], modules:[]})
  })
  render(<MasteryTopicPage />)
  fireEvent.click(await screen.findByRole('button', {name:'Delete topic'}))
  const checkbox = screen.getByRole('checkbox', {name:/Also delete course notes/})
  expect(checkbox).not.toBeChecked()
  if (purge) fireEvent.click(checkbox)
  fireEvent.click(screen.getByRole('button', {name:'Delete permanently'}))
  await waitFor(() => expect(push).toHaveBeenCalled())
  expect(request.mock.calls.find(([,init]) => init?.method === 'DELETE')?.[0]).toBe(
    '/api/mastery-paths/progress/algebra?' + (purge ? 'delete_notes=true&' : '') + 'allow_archived=true')
})

it('does not launch an outline or session from an empty archived course', async () => {
  request.mockImplementation(async (url: string) => {
    if (url === topicUrl) return Response.json({
      ...topic('archived'), map: { counts: { total: 0, mastered: 0 }, modules: [] },
    })
    return Response.json({ sessions: [], strategies: [] })
  })
  render(<MasteryTopicPage />)
  expect(await screen.findByText('No outline yet')).toBeInTheDocument()
  expect(await screen.findByText('No sessions yet')).toBeInTheDocument()
  expect(screen.queryByText('Begin learning')).not.toBeInTheDocument()
  expect(screen.queryByText('Design the outline with the tutor')).not.toBeInTheDocument()
  expect(screen.queryByText('Write the modules myself')).not.toBeInTheDocument()
  expect(writes()).toHaveLength(0)
})

it('refreshes after a conflict, then waits for an explicit retry with the new revision', async () => {
  render(<MasteryTopicPage />)
  fireEvent.click(await screen.findByText('More actions'))
  request.mockResolvedValueOnce(Response.json({}, { status: 409 }))
    .mockResolvedValueOnce(Response.json(topic('active', 12)))
  fireEvent.click(screen.getByRole('button', { name: 'Archive course' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not change the course status')
  expect(screen.queryByText('Restore course')).not.toBeInTheDocument()
  expect(writes()).toHaveLength(1)
  fireEvent.click(screen.getByText('More actions'))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Archive course' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Archive course' }))
  expect(await screen.findByText('Restore course')).toBeInTheDocument()
  expect(JSON.parse(writes()[1][1].body)).toEqual({ status: 'archived', expected_revision: 12 })
})
