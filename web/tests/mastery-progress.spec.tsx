import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useStudyProgress } from '@/components/space/learning/StudyProgress'
import { initI18n } from '@/i18n/init'
import type { MasteryTopic } from '@/lib/learning-api'
import { progressWindow } from '@/lib/mastery-progress'

initI18n('en')

function StudyProgressButton(props: Parameters<typeof useStudyProgress>[0]) {
  const { button, dialog } = useStudyProgress(props)
  return (
    <>
      {button}
      {dialog}
    </>
  )
}
afterEach(() => {
  vi.useRealTimers()
})

const today = new Date(2026, 0, 2, 12)
function at(offset: number, hour = 12, minute = 0) {
  return new Date(2026, 0, 2 + offset, hour, minute).getTime() / 1000
}

function topic(times: number[], total = 10, name = 'Analysis'): MasteryTopic {
  const points = times.map((_, i) => ({ id: String(i), name: name + ' ' + i, status: 'mastered' }))
  return {
    path_id: 'same-id',
    content_workspace_id: name,
    name,
    metadata: { status: 'active' },
    first_mastered_at: Object.fromEntries(times.map((time, i) => [String(i), time])),
    map: {
      counts: { mastered: times.length, total },
      modules: [
        {
          name: 'Chapter one',
          knowledge_points: [
            ...points,
            { id: 'project', project: { review: true }, status: 'mastered' },
            { id: 'open', status: 'learning' },
          ],
        },
      ],
    },
  } as unknown as MasteryTopic
}

it('uses local calendar days across midnight and New Year, retaining idle days but not pre-study days', () => {
  const path = topic([at(-2, 23, 59), at(-1, 0), at(-1, 9)])
  const { days, courses } = progressWindow([path], 7, today)
  expect(days.map(day => day.points.length)).toEqual([0, 0, 0, 0, 1, 2, 0])
  expect(courses[0]).toMatchObject({
    observed: 3,
    gained: 3,
    remaining: 7,
    rate: 1,
    daysLeft: 7,
    finish: new Date(2026, 0, 9),
  })
})

it('limits the rate to the selected window, rounds up, and excludes projects and removed points', () => {
  const path = topic([at(-14), at(-7), at(-6), at(0)], 7)
  Object.assign(path.first_mastered_at!, { project: at(0), open: at(0), deleted: at(0) })
  expect(progressWindow([path], 7, today).courses[0]).toMatchObject({
    observed: 7,
    gained: 2,
    remaining: 3,
    daysLeft: 11,
  })
  expect(progressWindow([path], 14, today).courses[0]).toMatchObject({
    observed: 14,
    gained: 3,
    remaining: 3,
    daysLeft: 14,
  })
})

it('does not invent dates for undated records or a pace for paused, inactive or finished courses', () => {
  const archived = topic([at(0)])
  archived.metadata.status = 'archived'
  const legacy = topic([at(0)])
  delete legacy.first_mastered_at
  const { courses } = progressWindow(
    [topic([]), topic([at(-8)]), legacy, archived, topic([at(0)], 1)],
    7,
    today
  )
  expect(courses.map(row => row.daysLeft)).toEqual([null, null, null, null, 0])
  expect(courses[2]).toMatchObject({ remaining: 9, undated: 1, gained: 0 })
  expect(courses[3].gained).toBe(1)
})

it("compares courses without merging identical IDs, filters the daily list and shows each course's forecast", () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(today)
  render(<StudyProgressButton topics={[topic([at(-9), at(0)]), topic([at(0)], 2, 'Geometry')]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Study progress' }))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText('Analysis 1')).toBeVisible()
  expect(dialog.getByText('Geometry 0')).toBeVisible()
  expect(dialog.getByRole('button', { name: /Jan 2 · 2 newly mastered/ })).toBeVisible()
  fireEvent.change(dialog.getByRole('combobox'), {
    target: { value: JSON.stringify(['Analysis', 'same-id']) },
  })
  expect(dialog.queryByText('Geometry 0')).toBeNull()
  expect(dialog.getByText('~56 days')).toBeVisible()
  fireEvent.click(dialog.getByRole('button', { name: 'Last 14 days' }))
  expect(dialog.getByText('~40 days')).toBeVisible()
  fireEvent.click(dialog.getByRole('button', { name: 'Dec 24 · 1 newly mastered' }))
  expect(dialog.getByText('Analysis 0')).toBeVisible()
  expect(dialog.queryByText('Analysis 1')).toBeNull()
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps the study header and the open chart in sync after a pass and across midnight', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 0, 2, 23, 59, 59))
  const { rerender } = render(<StudyProgressButton compact topic={topic([])} />)
  fireEvent.click(screen.getByRole('button', { name: /Study progress, 0 of 10/ }))
  expect(screen.getByText('No estimate')).toBeVisible()
  rerender(<StudyProgressButton compact topic={topic([at(0)])} />)
  expect(screen.getByText('~9 days')).toBeVisible()
  expect(screen.getByRole('button', { name: /Study progress, 1 of 10/ })).toBeVisible()
  act(() => {
    vi.advanceTimersByTime(1200)
  })
  expect(screen.getByRole('button', { name: 'Jan 3 · 0 newly mastered' })).toBeVisible()
  expect(screen.getByText('~18 days')).toBeVisible()
})
