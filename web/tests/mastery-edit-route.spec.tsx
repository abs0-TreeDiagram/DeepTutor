import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { EditTopicRouteDialog } from '@/components/space/learning/EditTopicRouteDialog'
import { initI18n } from '@/i18n/init'
import { updateMasteryTopicMap, type MasteryTopic } from '@/lib/learning-api'

vi.mock('@/lib/learning-api', () => ({ updateMasteryTopicMap: vi.fn() }))
initI18n('en')

it('edits project review and question without turning projects into quizzes', async () => {
  const topic = {
    path_id: 'path',
    path_revision: 2,
    metadata: { description: '' },
    map: {
      modules: [
        {
          id: 'm',
          order: 0,
          name: 'Algebra',
          knowledge_points: [
            { id: 'a', name: 'Terms', type: 'memory' },
            {
              id: 'b',
              name: 'Roots',
              type: 'memory',
              project: { review: false, question: 'Old question' },
            },
          ],
        },
      ],
    },
  } as MasteryTopic
  vi.mocked(updateMasteryTopicMap).mockResolvedValue(topic)
  render(
    <EditTopicRouteDialog
      topic={topic}
      onSaved={vi.fn()}
      onClose={vi.fn()}
      returnFocusRef={{ current: null }}
    />
  )
  fireEvent.click(screen.getByRole('checkbox', { name: /Review/ }))
  fireEvent.change(screen.getByDisplayValue('Old question'), { target: { value: 'Why?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add optional project' }))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  })
  const points = vi.mocked(updateMasteryTopicMap).mock.lastCall![1][0].knowledge_points
  expect(points[1]).toMatchObject({ id: 'b', project: { review: true, question: 'Why?' } })
  expect(points[2]).toMatchObject({
    type: 'procedure',
    project: { review: false },
    assessment_capacity: null,
  })
})

it('keeps the draft and its opening revision when the topic refreshes', async () => {
  const topic = {
    path_id: 'path',
    path_revision: 1,
    metadata: { description: '' },
    map: {
      modules: [
        {
          id: 'm',
          order: 0,
          name: 'Algebra',
          knowledge_points: [{ id: 'kp', name: 'Roots', type: 'concept' }],
        },
      ],
    },
  } as MasteryTopic
  const props = { onClose: vi.fn(), onSaved: vi.fn(), returnFocusRef: { current: null } }
  const view = render(<EditTopicRouteDialog topic={topic} {...props} />)
  const name = screen.getByDisplayValue('Algebra')
  fireEvent.change(name, { target: { value: 'Quadratics' } })
  view.rerender(<EditTopicRouteDialog topic={{ ...topic, path_revision: 2 }} {...props} />)
  vi.mocked(updateMasteryTopicMap).mockRejectedValue(new Error('Reload the latest outline'))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Reload the latest outline')).toBeInTheDocument()
  expect(updateMasteryTopicMap).toHaveBeenCalledWith(
    'path',
    [expect.objectContaining({ name: 'Quadratics' })],
    1
  )
  expect(screen.getByDisplayValue('Quadratics')).toBeInTheDocument()
  expect(props.onSaved).not.toHaveBeenCalled()
})

it('keeps existing capacities and defaults only newly added points to three questions', async () => {
  const topic = {
    path_id: 'path',
    path_revision: 1,
    metadata: { description: '' },
    map: {
      modules: [
        {
          id: 'm',
          order: 0,
          name: 'Algebra',
          knowledge_points: [
            { id: 'a', name: 'Roots', type: 'procedure', assessment_capacity: 4 },
            { id: 'b', name: 'Terms', type: 'memory', assessment_capacity: null },
            { id: 'c', name: 'Proof', type: 'concept' },
          ],
        },
      ],
    },
  } as MasteryTopic
  const onSaved = vi.fn()
  vi.mocked(updateMasteryTopicMap).mockResolvedValue(topic)
  render(
    <EditTopicRouteDialog
      topic={topic}
      onSaved={onSaved}
      onClose={vi.fn()}
      returnFocusRef={{ current: null }}
    />
  )
  expect(screen.getByText('4 questions')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Move “Roots” down' }))
  fireEvent.change(screen.getByDisplayValue('Roots'), { target: { value: 'Square roots' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add knowledge point' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add module' }))
  expect(screen.getAllByText('3 questions')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(topic))
  const modules = vi.mocked(updateMasteryTopicMap).mock.lastCall![1]
  expect(modules[0].knowledge_points).toMatchObject([
    { id: 'b', type: 'memory', assessment_capacity: null },
    { id: 'a', name: 'Square roots', type: 'procedure', assessment_capacity: 4 },
    { id: 'c', type: 'concept' },
    { type: 'memory', assessment_capacity: 3 },
  ])
  expect(modules[1].knowledge_points).toMatchObject([{ type: 'memory', assessment_capacity: 3 }])
})
