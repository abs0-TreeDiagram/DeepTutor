import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Player from '@/components/yanhe/Player'

function lecture() {
  return {
    sessionId: 'lecture-1',
    screenUrl: '/media/screen',
    initialTime: 4,
    cues: [
      { start: 0, end: 8, text: '原始字幕', corrected: '校正字幕' },
      { start: 12, end: 30, text: '第二段' },
    ],
    chapters: [
      { start: 0, title: '背景' },
      { start: 12, title: '定理' },
    ],
    bookmarks: [{ id: 'book', start: 12, end: 20, note: '旧笔记', tag: '重点' }],
    onTime: vi.fn(),
    onProgress: vi.fn(),
    onBookmark: vi.fn().mockResolvedValue(undefined),
    onDeleteBookmark: vi.fn().mockResolvedValue(undefined),
  }
}

function video(name = '屏幕录像') {
  const el = screen.getByLabelText(name) as HTMLVideoElement
  Object.defineProperties(el, {
    duration: { configurable: true, value: 200 },
    readyState: { configurable: true, value: 4 },
    play: { configurable: true, value: vi.fn().mockResolvedValue(undefined) },
    pause: { configurable: true, value: vi.fn() },
  })
  fireEvent.loadedMetadata(el)
  return el
}

function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }))
}

beforeEach(() => window.localStorage.clear())

describe('课堂回放', () => {
  it('restores the initial position, follows only new seek requests and flushes the outgoing lecture once', async () => {
    const props = lecture()
    const view = render(<Player {...props} />)
    const screenVideo = video()
    expect(screenVideo.currentTime).toBe(4)
    expect(props.onProgress).not.toHaveBeenCalled()
    const seekTo = { seq: 5, seconds: 15 }
    view.rerender(<Player {...props} seekTo={seekTo} />)
    await waitFor(() => expect(screenVideo.currentTime).toBe(15))
    expect(props.onTime).toHaveBeenLastCalledWith(15)
    expect(props.onProgress).toHaveBeenLastCalledWith(15, 200)
    screenVideo.currentTime = 18
    fireEvent.timeUpdate(screenVideo)
    view.rerender(<Player {...props} initialTime={12} seekTo={{ ...seekTo }} />)
    expect(screenVideo.currentTime).toBe(18)
    const next = lecture()
    view.rerender(<Player {...next} sessionId="lecture-2" initialTime={37} />)
    expect(props.onProgress).toHaveBeenLastCalledWith(18, 200)
    expect(video().currentTime).toBe(37)
    expect(next.onProgress).not.toHaveBeenCalled()
  })

  it('offers six persistent controls, remembers only normal rates and releases temporary boost on blur', () => {
    const props = lecture()
    const view = render(<Player {...props} />)
    const screenVideo = video()
    for (const rate of [0.6, 1, 2, 3, 5, 10]) {
      click(rate + '×')
      expect(screenVideo.playbackRate).toBe(rate)
    }
    view.rerender(<Player {...props} sessionId="lecture-2" />)
    const second = video()
    expect(second.playbackRate).toBe(3)
    fireEvent.keyDown(document, { key: '[' })
    expect(second.playbackRate).toBe(2)
    fireEvent.keyDown(document, { code: 'KeyF' })
    expect(second.playbackRate).toBe(5)
    fireEvent.keyUp(document, { code: 'KeyF' })
    expect(second.playbackRate).toBe(2)
    fireEvent.keyDown(document, { code: 'KeyF', shiftKey: true })
    expect(second.playbackRate).toBe(10)
    fireEvent.blur(window)
    expect(second.playbackRate).toBe(2)
    fireEvent.keyDown(screen.getByLabelText('搜索字幕'), { key: ']' })
    expect(second.playbackRate).toBe(2)
  })

  it('keeps the camera silent and on the same clock in dual mode, then carries the position to camera mode', () => {
    const props = lecture()
    render(<Player {...props} cameraUrl="/media/camera" />)
    const screenVideo = video()
    click('双画面')
    const camera = video('教室录像')
    expect(camera.muted).toBe(true)
    expect(camera.currentTime).toBe(4)
    screenVideo.currentTime = 18
    fireEvent.timeUpdate(screenVideo)
    expect(camera.currentTime).toBe(18)
    click('5×')
    expect(camera.playbackRate).toBe(5)
    click('教室')
    expect(screen.queryByLabelText('屏幕录像')).toBeNull()
    const activeCamera = screen.getByLabelText('教室录像') as HTMLVideoElement
    Object.defineProperties(activeCamera, { duration: { value: 182 }, readyState: { value: 4 } })
    fireEvent.loadedMetadata(activeCamera)
    expect(activeCamera.currentTime).toBe(18)
    expect(activeCamera.muted).toBe(false)
    expect(activeCamera.playbackRate).toBe(5)
    activeCamera.currentTime = 27
    fireEvent.pause(activeCamera)
    expect(props.onProgress).toHaveBeenLastCalledWith(27, 200)
  })

  it('keeps the caption strip through gaps and starts each long cue at the top', () => {
    const first = '第一段较长的字幕。'.repeat(20)
    const second = '第二段较长的字幕。'.repeat(20)
    const cues = [
      { start: 0, end: 8, text: first },
      { start: 8, end: 12, text: second },
      { start: 16, end: 24, text: '短句' },
    ]
    render(<Player {...lecture()} cues={cues} />)
    const media = video()
    const strip = screen.getByRole('group', { name: '当前字幕' })
    within(strip).getByText(first).scrollTop = 45
    media.currentTime = 9
    fireEvent.timeUpdate(media)
    expect(within(strip).getByText(second).scrollTop).toBe(0)
    media.currentTime = 14
    fireEvent.timeUpdate(media)
    expect(strip).toBeInTheDocument()
    expect(strip).toBeEmptyDOMElement()
    media.currentTime = 17
    fireEvent.timeUpdate(media)
    expect(strip).toHaveTextContent('短句')
    expect(screen.getByLabelText('屏幕录像')).toBe(media)
    click('显示字幕')
    expect(strip).not.toBeInTheDocument()
  })

  it('retains corrected and original text and lets the learner navigate even without a video', () => {
    const props = lecture()
    const view = render(<Player {...props} screenUrl={undefined} />)
    expect(screen.getByText('校正字幕')).toBeVisible()
    click('原文')
    expect(screen.getByText('原始字幕')).toBeVisible()
    expect(props.onProgress).not.toHaveBeenCalled()
    click(/第二段/)
    expect(props.onTime).toHaveBeenLastCalledWith(12)
    view.rerender(<Player {...props} />)
    expect(video().currentTime).toBe(12)
  })

  it('captures point and range bookmarks without pausing and supports note edits and confirmed deletion', async () => {
    const props = lecture()
    render(<Player {...props} />)
    const media = video()
    fireEvent.keyDown(document, { code: 'KeyB' })
    expect(props.onBookmark).toHaveBeenLastCalledWith({ start: 4, end: null, note: '', tag: '' })
    fireEvent.keyDown(document, { code: 'KeyB', shiftKey: true })
    media.currentTime = 32
    fireEvent.keyDown(document, { code: 'KeyB', shiftKey: true })
    expect(props.onBookmark).toHaveBeenLastCalledWith({ start: 4, end: 32, note: '', tag: '' })
    expect(media.pause).not.toHaveBeenCalled()
    await screen.findByText('已标记 0:04 – 0:32')
    click(/书签 1/)
    click('编辑书签')
    const note = screen.getByLabelText('书签笔记')
    fireEvent.keyDown(note, { code: 'KeyB' })
    expect(props.onBookmark).toHaveBeenCalledTimes(2)
    fireEvent.change(note, { target: { value: '新笔记' } })
    click('保存')
    await waitFor(() => expect(screen.queryByLabelText('书签笔记')).toBeNull())
    expect(props.onBookmark).toHaveBeenLastCalledWith({ ...props.bookmarks[0], note: '新笔记' })
    click('删除书签')
    expect(props.onDeleteBookmark).not.toHaveBeenCalled()
    click('确认删除')
    await waitFor(() => expect(props.onDeleteBookmark).toHaveBeenCalledWith('book'))
  })
})
