import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import CaptionAlignment, { previewLesson, type Preview } from '@/components/yanhe/CaptionAlignment'
import type { Detail } from '@/components/yanhe/library'

const lesson: Detail = {
  id: 'one',
  revision: 2,
  no_class: false,
  position: 12,
  cues: [
    { start: 12, end: 15, sourceStart: 10, sourceEnd: 13, text: '甲' },
    { start: 702, end: 712, sourceStart: 700, sourceEnd: 710, text: '乙' },
  ],
  chapters: [
    {
      start: 12,
      title: '甲',
      sourceStart: 10,
      children: [{ start: 702, title: '乙', sourceStart: 700 }],
    },
  ],
  turns: [],
  bookmarks: [{ id: 'b', start: 12, note: '重点', tag: '' }],
  warnings: [],
  timing: {
    applied: { offset: 2, scale: 1, summary: '', method: 'manual' },
    proposal: {
      offset: 1,
      scale: 1.001,
      source: 'screen',
      summary: '匹配了多个片段。',
      method: 'local',
    },
  },
}

it('previews a new fit on the source clock without moving media records or stacking shifts', () => {
  const base = { id: lesson.id, revision: lesson.revision, delta: 0 }
  const next = previewLesson(lesson, { ...base, action: 'accept', delta: -0.5 })
  expect(next.cues[1]).toMatchObject({ start: 701.2, end: 711.21 })
  expect(next.chapters[0].children?.[0].start).toBe(701.2)
  expect(next.bookmarks).toBe(lesson.bookmarks)
  expect(next.position).toBe(12)
  expect(lesson.cues[0].start).toBe(12)
  expect(previewLesson(lesson, { ...base, action: 'restore' }).cues[0].start).toBe(10)
  expect(previewLesson(lesson, { ...base, action: 'adjust', delta: -1.75 }).cues[0].start).toBe(
    10.25
  )
})

it('keeps speech opt-in per analysis and requires a separate save after preview', () => {
  const analyze = vi.fn(),
    save = vi.fn(),
    seek = vi.fn()
  function Wrapper() {
    const [preview, setPreview] = useState<Preview>()
    return (
      <CaptionAlignment
        lesson={lesson}
        shown={preview ? previewLesson(lesson, preview) : lesson}
        source="camera"
        preview={preview}
        setPreview={setPreview}
        busy={false}
        analyze={analyze}
        save={save}
        seek={seek}
        close={vi.fn()}
      />
    )
  }
  render(<Wrapper />)
  const click = (label: string) => fireEvent.click(screen.getByRole('button', { name: label }))
  expect(analyze).not.toHaveBeenCalled()
  click('重新分析')
  expect(analyze).toHaveBeenLastCalledWith('camera', false)
  fireEvent.click(screen.getByRole('checkbox'))
  click('重新分析')
  expect(analyze).toHaveBeenLastCalledWith('camera', true)
  expect(screen.getByRole('checkbox')).not.toBeChecked()
  click('预览建议')
  click('提前 0.5 秒')
  expect(save).not.toHaveBeenCalled()
  expect(seek).not.toHaveBeenCalled()
  click('应用到本节')
  expect(save).toHaveBeenCalledWith('accept', -0.5)
  click('取消预览')
  fireEvent.change(screen.getByLabelText('字幕偏移秒数'), { target: { value: '-2.25' } })
  click('应用到本节')
  expect(save).toHaveBeenLastCalledWith('adjust', -2.25)
  click('预览原始时间')
  click('恢复原始时间')
  expect(save).toHaveBeenLastCalledWith('restore', 0)
})
