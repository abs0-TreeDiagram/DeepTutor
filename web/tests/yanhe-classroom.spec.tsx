import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  ClassroomUpdate,
  WaitingForLectures,
  classroomHref,
} from '@/components/space/learning/Classroom'
import type { MasteryTopic } from '@/lib/learning-api'
import { initI18n } from '@/i18n/init'

const { api } = vi.hoisted(() => ({ api: vi.fn() }))
vi.mock('@/components/yanhe/library', () => ({ api }))

initI18n('en')

const course = {
  path_id: 'path',
  path_revision: 1,
  metadata: { status: 'active' },
  classroom: {
    course_id: 'yanhe',
    llm_selection: null,
    chapters: { module: { lecture_id: 'lecture', starts: { kp: 16 } } },
  },
} as unknown as MasteryTopic
const ready = {
  pending: ['lecture'],
  revision: 1,
  job: { running: false, engine: 'codex', done: 0, total: 0, errors: [] },
}
beforeEach(() => {
  api.mockReset().mockResolvedValue(ready)
})

it('links each chapter and point by original lecture and subtitle clock', () => {
  expect(classroomHref(course, 'module')).toContain('course=yanhe&lecture=lecture')
  expect(classroomHref(course, 'module', 'kp')).toContain('lecture=lecture&clock=subtitle&t=16')
  expect(classroomHref(course)).not.toContain('lecture=')
})

it('waits for a deliberate update and allows a previously selected writer to be changed', async () => {
  render(<WaitingForLectures topic={course} />)
  expect(screen.getByText('Waiting for lectures')).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: /Update outline/ }))
  expect((await screen.findByRole('button', { name: 'Codex' })).getAttribute('aria-pressed')).toBe(
    'true'
  )
  expect(api.mock.calls.every(([_, body]) => !body)).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'DT tutor' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add studied lectures' }))
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/classroom/path',
      expect.objectContaining({ engine: 'tutor', use_frames: false })
    )
  )
})

it('offers a bounded retry of a single failed lecture and refreshes changed paths', async () => {
  const refresh = vi.fn()
  api.mockResolvedValue({
    ...ready,
    revision: 2,
    job: { ...ready.job, errors: [{ lecture_id: 'lecture', message: 'retry' }] },
  })
  render(<ClassroomUpdate topic={course} onRefresh={refresh} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Retry this lecture' }))
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/classroom/path',
      expect.objectContaining({ lecture_id: 'lecture', engine: 'codex' })
    )
  )
  expect(refresh).toHaveBeenCalled()
})
