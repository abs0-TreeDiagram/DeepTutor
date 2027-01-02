'use client'

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  BookmarkPlus,
  BookMarked,
  Captions,
  Check,
  ChevronLeft,
  ChevronRight,
  Maximize,
  Minimize,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  RotateCw,
  Scissors,
  Search,
  Trash2,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { DraftTextarea } from '@/components/common/DraftTextarea'
import { formatMediaTime as clock } from '@/lib/reading-media-time'
import { browserStorage } from '@/shared/storage'
import Tooltip from '@/shared/ui/Tooltip'
import s from './Player.module.css'

export type Cue = {
  start: number
  end: number
  sourceStart?: number
  sourceEnd?: number
  text: string
  corrected?: string
}
export type Chapter = {
  start: number
  sourceStart?: number
  title: string
  summary?: string
  children?: { start: number; sourceStart?: number; title: string }[]
}
export type Bookmark = { id: string; start: number; end?: number | null; note: string; tag: string }
type Draft = Omit<Bookmark, 'id'> & { id?: string }
type PlayerProps = {
  sessionId: string
  screenUrl?: string
  cameraUrl?: string
  cues: Cue[]
  chapters: Chapter[]
  bookmarks: Bookmark[]
  initialTime: number
  initialDuration?: number
  seekTo?: { seconds: number; seq: number }
  onTime: (seconds: number) => void
  onAudioSource?: (kind: 'screen' | 'camera') => void
  onProgress: (seconds: number, duration: number) => void
  onBookmark: (item: Draft) => Promise<void>
  onDeleteBookmark: (id: string) => Promise<void>
}

const SPEEDS = [0.75, 1, 1.5, 2, 3, 4, 5, 10]
const SPEED_KEY = 'dt:yanhe:playback-rate'
const modes = { screen: '屏幕', camera: '教室', both: '双画面' }

function activeIndex(rows: { start: number }[], t: number) {
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const i = (hi + lo) >>> 1
    if (rows[i].start <= t) lo = i + 1
    else hi = i
  }
  return lo - 1
}

function cueText(row: Cue, original: boolean) {
  return original ? row.text : row.corrected || row.text
}

function bookmarkTime({ start, end }: Bookmark) {
  return end == null ? clock(start) : clock(start) + ' – ' + clock(end)
}

function Timeline({
  time,
  duration,
  chapters,
  bookmarks,
  seek,
}: {
  time: number
  duration: number
  chapters: Chapter[]
  bookmarks: Bookmark[]
  seek: (t: number) => void
}) {
  const [hover, setHover] = useState<number | null>(null)
  const percentage = (value: number) =>
    (duration ? Math.min(100, (100 * value) / duration) : 0) + '%'
  const preview = hover == null ? undefined : chapters[activeIndex(chapters, hover)]
  return (
    <div className={s.timeline}>
      <div className={s.track}>
        <div className={s.fill} style={{ width: percentage(time) }} />
        {chapters.map(
          (c, i) =>
            c.start > 0 &&
            c.start < duration && (
              <span className={s.break} key={i} style={{ left: percentage(c.start) }} />
            )
        )}
        {bookmarks.map(
          b =>
            b.start <= duration && (
              <span
                key={b.id}
                className={s.marker}
                style={{
                  left: percentage(b.start),
                  width: percentage((b.end ?? b.start) - b.start),
                }}
              />
            )
        )}
        <span className={s.knob} style={{ left: percentage(time) }} />
      </div>
      {hover != null && (
        <span className={s.preview} style={{ left: 'clamp(20%, ' + percentage(hover) + ', 80%)' }}>
          {clock(hover)} {preview?.title}
        </span>
      )}
      <input
        type="range"
        aria-label="播放位置"
        min="0"
        max={duration}
        step="0.1"
        aria-valuetext={clock(time)}
        value={Math.min(time, duration)}
        disabled={!duration}
        onChange={e => seek(Number(e.target.value))}
        onPointerLeave={() => setHover(null)}
        onPointerMove={e => {
          const box = e.currentTarget.getBoundingClientRect()
          if (duration && box.width)
            setHover(duration * Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)))
        }}
      />
    </div>
  )
}

// Only mount a window of rows. Keep it stationary when someone is reading back or searching.
const ROWS = 60
const Transcript = memo(function Transcript({
  cues,
  active,
  original,
  seek,
}: {
  cues: Cue[]
  active: number
  original: boolean
  seek: (t: number) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState<number | null>(null)
  const search = query.trim().toLowerCase()
  const rows = useMemo(
    () =>
      search ? cues.filter(row => cueText(row, original).toLowerCase().includes(search)) : cues,
    [cues, search, original]
  )
  const follow = offset == null && !search
  const first = Math.max(0, Math.min(offset ?? active - 10, rows.length - ROWS))
  useLayoutEffect(() => {
    if (!follow) return
    const node = list.current
    const target = node?.querySelector<HTMLButtonElement>('[aria-current=true]')
    if (node && target)
      node.scrollTop = target.offsetTop - (node.clientHeight - target.offsetHeight) / 2
  }, [active, first, follow, original, rows])
  function hold() {
    if (follow) setOffset(first)
  }
  function page(index: number) {
    setOffset(index)
    if (list.current) list.current.scrollTop = 0
  }
  if (!cues.length) return <p className={s.empty}>导入字幕后，可按时间浏览和搜索讲解。</p>
  return (
    <>
      <div className={s.row}>
        <label className={s.search}>
          <Search size={15} />
          <input
            type="search"
            aria-label="搜索字幕"
            placeholder="搜索本节字幕"
            value={query}
            onChange={e => {
              setQuery(e.target.value)
              page(0)
            }}
          />
        </label>
        {rows.length > ROWS && (
          <>
            <button
              type="button"
              aria-label="上一组字幕"
              disabled={!first}
              onClick={() => page(first - ROWS)}
            >
              <ChevronLeft size={15} />
            </button>
            <span className={s.count}>
              {first + 1} – {Math.min(first + ROWS, rows.length)} / {rows.length}
            </span>
            <button
              type="button"
              aria-label="下一组字幕"
              disabled={first + ROWS >= rows.length}
              onClick={() => page(first + ROWS)}
            >
              <ChevronRight size={15} />
            </button>
          </>
        )}
        <button
          type="button"
          aria-pressed={follow}
          onClick={() => {
            setQuery('')
            setOffset(follow ? first : null)
          }}
        >
          {follow ? '跟随播放' : '返回当前句'}
        </button>
      </div>
      <div
        className={s.cues}
        ref={list}
        onWheel={hold}
        onTouchMove={hold}
        onPointerDown={e => {
          if (e.target === list.current) hold()
        }}
        onKeyDown={e => {
          if (['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Tab'].includes(e.key)) hold()
        }}
      >
        {!rows.length && <p className={s.empty}>没有匹配的字幕。</p>}
        {rows.slice(first, first + ROWS).map((row, i) => (
          <button
            type="button"
            key={first + i}
            aria-current={row === cues[active]}
            onClick={() => seek(row.start)}
          >
            <time>{clock(row.start)}</time>
            <span>{cueText(row, original)}</span>
          </button>
        ))}
      </div>
    </>
  )
})

function BookmarkEditor({
  item,
  save,
  close,
}: {
  item: Bookmark
  save: PlayerProps['onBookmark']
  close: () => void
}) {
  const [note, setNote] = useState(item.note)
  const [tag, setTag] = useState(item.tag)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const tagId = useId()
  return (
    <form
      className={s.edit}
      onSubmit={async e => {
        e.preventDefault()
        setSaving(true)
        try {
          await save({ ...item, note: note.trim(), tag: tag.trim() })
          close()
        } catch {
          setSaving(false)
          setError('保存失败，请重试。')
        }
      }}
    >
      <DraftTextarea
        aria-label="书签笔记"
        maxLength={12000}
        rows={3}
        placeholder="添加笔记"
        value={note}
        disabled={saving}
        onChange={e => setNote(e.target.value)}
      />
      <div className={s.row}>
        <input
          aria-label="书签标签"
          maxLength={100}
          placeholder="自定义标签"
          list={tagId}
          value={tag}
          disabled={saving}
          onChange={e => setTag(e.target.value)}
        />
        <datalist id={tagId}>
          {['疑问', '重点', '待整理'].map(label => (
            <option key={label} value={label} />
          ))}
        </datalist>
        <button type="button" disabled={saving} onClick={close}>
          取消
        </button>
        <button type="submit" disabled={saving} className={s.save}>
          <Check size={14} />
          保存
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  )
}

function BookmarkList({
  bookmarks,
  chapters,
  onBookmark,
  onDeleteBookmark,
  seek,
}: Pick<PlayerProps, 'bookmarks' | 'chapters' | 'onBookmark' | 'onDeleteBookmark'> & {
  seek: (t: number) => void
}) {
  const [editing, setEditing] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  if (!bookmarks.length)
    return <p className={s.empty}>按 B 标记当前时间。按两次 Shift + B 标记一段讲解。</p>
  return (
    <div className={s.cues}>
      {error && <p role="alert">{error}</p>}
      {[...bookmarks]
        .sort((a, b) => a.start - b.start)
        .map(item => (
          <div key={item.id} className={s.item}>
            <div className={s.row}>
              <button type="button" onClick={() => seek(item.start)}>
                <time>{bookmarkTime(item)}</time>
                {item.tag && <strong>{item.tag}</strong>}
                {chapters[activeIndex(chapters, item.start)]?.title || '课堂书签'}
              </button>
              <button
                type="button"
                aria-label="编辑书签"
                onClick={() => {
                  setEditing(item.id)
                  setConfirm('')
                }}
              >
                <Pencil size={14} />
              </button>
              {confirm !== item.id ? (
                <button type="button" aria-label="删除书签" onClick={() => setConfirm(item.id)}>
                  <Trash2 size={14} />
                </button>
              ) : (
                <>
                  <button type="button" onClick={() => setConfirm('')}>
                    取消
                  </button>
                  <button
                    type="button"
                    className={s.danger}
                    onClick={async () => {
                      setError('')
                      try {
                        await onDeleteBookmark(item.id)
                        setConfirm('')
                      } catch {
                        setError('删除失败，请重试。')
                      }
                    }}
                  >
                    确认删除
                  </button>
                </>
              )}
            </div>
            {editing === item.id ? (
              <BookmarkEditor item={item} save={onBookmark} close={() => setEditing('')} />
            ) : (
              item.note && <p>{item.note}</p>
            )}
          </div>
        ))}
    </div>
  )
}

export default function Player(props: PlayerProps) {
  // A new lecture always owns a fresh clock. Parent refreshes of this lecture
  // (e.g. a bookmark save) must never cause a seek or interrupt playback.
  return <SessionPlayer key={props.sessionId} {...props} />
}

function SessionPlayer({
  screenUrl,
  cameraUrl,
  cues,
  chapters,
  bookmarks,
  initialTime,
  initialDuration = 0,
  seekTo,
  onTime,
  onAudioSource,
  onProgress,
  onBookmark,
  onDeleteBookmark,
}: PlayerProps) {
  const stage = useRef<HTMLDivElement>(null)
  const main = useRef<HTMLVideoElement>(null)
  const peer = useRef<HTMLVideoElement>(null)
  const position = useRef(Math.max(0, initialTime || 0))
  const storedLength = useRef(initialDuration)
  const [time, setTime] = useState(Math.max(0, initialTime || 0))
  const [mediaLength, setMediaLength] = useState(0)
  const [mode, setMode] = useState<keyof typeof modes>(
    cameraUrl && !screenUrl ? 'camera' : 'screen'
  )
  const [playing, setPlaying] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [volume, setVolume] = useState(1)
  const [muted, setMuted] = useState(false)
  const [rate, setRate] = useState(() => {
    const stored = Number(browserStorage.readRaw('local', SPEED_KEY))
    if (stored === 0.6) return 0.75
    return stored < 10 && SPEEDS.includes(stored) ? stored : 1
  })
  const [boost, setBoost] = useState(0)
  const [original, setOriginal] = useState(false)
  const [captions, setCaptions] = useState(true)
  const [notes, setNotes] = useState(false)
  const [start, setStart] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const dirty = useRef(false)
  const lastWrite = useRef(0)
  const resume = useRef(false)
  const notice = useRef<number | undefined>(undefined)
  const callbacks = useRef({ onProgress, onTime, onAudioSource })
  useLayoutEffect(() => {
    callbacks.current = { onProgress, onTime, onAudioSource }
  }, [onProgress, onTime, onAudioSource])
  const both = Boolean(screenUrl && cameraUrl)
  const dual = both && mode === 'both'
  const audioSource = cameraUrl && (!screenUrl || mode === 'camera') ? 'camera' : 'screen'
  const url = audioSource === 'camera' ? cameraUrl : screenUrl
  useLayoutEffect(() => {
    if (url) callbacks.current.onAudioSource?.(audioSource)
  }, [audioSource, dual, url])
  const speed = boost || rate
  // Browsing at 10× must not change the learner's own mute or volume setting.
  const autoMuted = speed === 10
  const outputMuted = autoMuted || muted
  const current = activeIndex(cues, time)
  const activeCue = cues[current]
  const chapter = chapters[activeIndex(chapters, time)]
  const duration =
    (url && mediaLength) ||
    Math.max(
      initialDuration,
      time,
      cues.at(-1)?.end ?? 0,
      chapters.at(-1)?.start ?? 0,
      ...bookmarks.map(b => b.end ?? b.start)
    )
  const hasCorrection = useMemo(() => cues.some(c => c.corrected && c.corrected !== c.text), [cues])

  const persist = useCallback(() => {
    if (!dirty.current) return
    dirty.current = false
    lastWrite.current = Date.now()
    callbacks.current.onProgress(position.current, storedLength.current)
  }, [])

  useLayoutEffect(() => {
    lastWrite.current = Date.now()
    window.addEventListener('pagehide', persist)
    return () => {
      window.removeEventListener('pagehide', persist)
      window.clearTimeout(notice.current)
      persist()
    }
  }, [persist])

  const update = useCallback(
    (t: number, changed: boolean) => {
      if (!Number.isFinite(t) || t < 0) return
      if (changed && t !== position.current) dirty.current = true
      position.current = t
      setTime(t)
      callbacks.current.onTime(t)
      if (Date.now() - lastWrite.current >= 5000) persist()
    },
    [persist]
  )

  const syncPeer = useCallback((force = false) => {
    const a = main.current,
      b = peer.current
    if (!a || !b || !a.readyState || !b.readyState) return
    // The main recording is the only audio source. Never drag its clock
    // backwards to match a slow or shorter camera recording.
    if (b.playbackRate !== a.playbackRate) b.playbackRate = a.playbackRate
    if (a.currentTime >= b.duration) {
      if (!b.paused) b.pause()
      return
    }
    if (force || (!b.seeking && Math.abs(b.currentTime - a.currentTime) > 0.35 * a.playbackRate)) {
      b.currentTime = a.currentTime
    }
    if (a.paused || a.seeking || a.readyState < 3) {
      if (!b.paused) b.pause()
    } else if (b.paused && !b.error) {
      void b.play().catch(e => {
        if (e.name !== 'AbortError' && peer.current === b)
          setError('教室画面暂时无法播放，可切换至屏幕。')
      })
    }
  }, [])

  const seek = useCallback(
    (seconds: number) => {
      if (!Number.isFinite(seconds)) return
      const media = main.current
      const max = media && Number.isFinite(media.duration) ? media.duration : Infinity
      const next = Math.max(0, Math.min(max, seconds))
      if (media?.readyState) media.currentTime = next
      syncPeer(true)
      update(next, true)
      if (!media || media.paused) persist()
    },
    [syncPeer, update, persist]
  )

  // Parent renders can recreate the same request. Apply each sequence once.
  const target = seekTo?.seconds
  useEffect(() => {
    if (target == null) return
    const frame = window.requestAnimationFrame(() => seek(target))
    return () => window.cancelAnimationFrame(frame)
  }, [target, seekTo?.seq, seek])

  useEffect(() => {
    const change = () => setFullscreen(document.fullscreenElement === stage.current)
    document.addEventListener('fullscreenchange', change)
    return () => document.removeEventListener('fullscreenchange', change)
  }, [])

  useEffect(() => {
    if (main.current) main.current.volume = volume
  }, [volume, url])

  useLayoutEffect(() => {
    if (!main.current) return
    try {
      main.current.defaultPlaybackRate = main.current.playbackRate = speed
      if (peer.current) peer.current.defaultPlaybackRate = peer.current.playbackRate = speed
    } catch {
      const timer = window.setTimeout(() => {
        setError('浏览器不支持该倍速，已恢复正常播放。')
        setBoost(0)
        setRate(1)
      }, 0)
      return () => window.clearTimeout(timer)
    }
  }, [speed, url, dual, cameraUrl])

  const play = useCallback(() => {
    const video = main.current
    if (!video) return
    void video.play().catch(e => {
      if (e.name !== 'AbortError' && main.current === video)
        setError('无法播放，请检查录像文件或切换画面。')
    })
  }, [])
  const pause = useCallback(() => {
    setBoost(0)
    main.current?.pause()
  }, [])
  const chooseRate = useCallback(
    (value: number) => {
      setRate(value)
      setBoost(0)
      if (value < 10) browserStorage.writeRaw('local', SPEED_KEY, String(value))
      if (main.current?.paused) play()
    },
    [play]
  )
  const toggle = useCallback(() => {
    const video = main.current
    if (video?.paused) play()
    else pause()
  }, [pause, play])
  const currentTime = useCallback(() => {
    const video = main.current
    return video?.readyState ? video.currentTime : position.current
  }, [])

  const mark = useCallback(
    async (range: boolean) => {
      const now = currentTime()
      if (range && start == null) {
        setStart(now)
        return
      }
      const from = range && start != null ? Math.min(start, now) : now
      const end = range && start != null ? Math.max(start, now) : null
      if (end != null && end === from) {
        setError('请先移到另一时间点。')
        return
      }
      setError('')
      try {
        await onBookmark({ start: from, end, note: '', tag: '' })
        if (range) setStart(null)
        setStatus('已标记 ' + clock(from) + (end != null ? ' – ' + clock(end) : ''))
        window.clearTimeout(notice.current)
        notice.current = window.setTimeout(() => setStatus(''), 3000)
      } catch {
        setError('书签保存失败，请重试。')
      }
    },
    [onBookmark, start, currentTime]
  )

  useEffect(() => {
    function down(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        e.isComposing ||
        document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')
      )
        return
      const target = e.target instanceof HTMLElement ? e.target : null
      if (target?.isContentEditable || target?.closest('input,textarea,select,[role="textbox"]'))
        return
      if (e.code === 'KeyB' && !e.repeat) {
        e.preventDefault()
        void mark(e.shiftKey)
        return
      }
      if (!url) return
      const slower = e.key === '[' || e.key === '【'
      const faster = e.key === ']' || e.key === '】'
      if (e.code === 'KeyF') {
        e.preventDefault()
        if (!e.repeat) setBoost(e.shiftKey ? 10 : Math.max(5, rate))
      } else if (slower || faster) {
        e.preventDefault()
        if (e.repeat || !main.current) return
        // Pause sits one step before the first rate. P still remembers the last rate.
        const current = main.current.paused ? -1 : SPEEDS.indexOf(speed)
        const next = current + (slower ? -1 : 1)
        if (next === -1) pause()
        else if (SPEEDS[next] !== undefined) chooseRate(SPEEDS[next])
      } else if (!e.shiftKey) {
        if (
          e.code === 'KeyP' ||
          (e.code === 'Space' && !target?.closest('a,button,[role="button"]'))
        ) {
          e.preventDefault()
          if (!e.repeat) toggle()
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          seek(currentTime() + (e.key === 'ArrowLeft' ? -10 : 10))
        }
      }
    }
    const release = () => setBoost(0)
    const up = (e: KeyboardEvent) => {
      if (e.code === 'KeyF') release()
    }
    document.addEventListener('keydown', down)
    document.addEventListener('keyup', up)
    window.addEventListener('blur', release)
    return () => {
      document.removeEventListener('keydown', down)
      document.removeEventListener('keyup', up)
      window.removeEventListener('blur', release)
    }
  }, [url, rate, speed, toggle, pause, mark, currentTime, chooseRate, seek])

  return (
    <section className={s.player} aria-label="课堂播放器">
      <div className={s.stage} ref={stage}>
        {url ? (
          <>
            <div className={dual ? s.dual : s.picture}>
              <video
                src={url}
                key={'main:' + url}
                ref={main}
                muted={outputMuted}
                preload="metadata"
                playsInline
                aria-label={audioSource === 'screen' ? '屏幕录像' : '教室录像'}
                onClick={toggle}
                onLoadedMetadata={e => {
                  const media = e.currentTarget
                  if (Number.isFinite(media.duration) && media.duration > 0) {
                    setMediaLength(media.duration)
                    // Keep one canonical duration when the two recordings have different lengths.
                    if (audioSource === 'screen' || (!screenUrl && !storedLength.current)) {
                      if (
                        storedLength.current &&
                        Math.abs(storedLength.current - media.duration) > 5
                      ) {
                        setError('录像时长发生变化，请核对字幕和书签时间。')
                      }
                      storedLength.current = media.duration
                    }
                    if (both && mode === 'camera' && position.current >= media.duration) {
                      setError('教室录像未覆盖该时刻，已切回屏幕。')
                      setMode('screen')
                      return
                    }
                  }
                  media.currentTime = Math.min(position.current, media.duration || Infinity)
                  update(media.currentTime, false)
                  if (resume.current) {
                    resume.current = false
                    play()
                  } else setPlaying(false)
                }}
                onDurationChange={e => {
                  if (Number.isFinite(e.currentTarget.duration))
                    setMediaLength(e.currentTarget.duration)
                }}
                onPlay={() => setPlaying(true)}
                onPlaying={() => syncPeer()}
                onWaiting={() => peer.current?.pause()}
                onSeeked={() => syncPeer(true)}
                onTimeUpdate={e => {
                  const media = e.currentTarget
                  if (!media.readyState || media.seeking) return
                  update(media.currentTime, true)
                  syncPeer()
                }}
                onPause={e => {
                  setPlaying(false)
                  peer.current?.pause()
                  if (e.currentTarget.readyState) update(e.currentTarget.currentTime, true)
                  persist()
                }}
                onEnded={persist}
                onError={() => {
                  setPlaying(false)
                  setError('无法读取此录像。可切换画面或重新下载。')
                }}
              />
              {dual && (
                <video
                  key={'peer:' + cameraUrl}
                  ref={peer}
                  src={cameraUrl}
                  preload="auto"
                  muted
                  playsInline
                  aria-label="教室录像"
                  onClick={toggle}
                  onLoadedMetadata={() => syncPeer(true)}
                  onError={() => setError('教室画面暂时无法读取。')}
                />
              )}
              {both && (
                <div className={s.modes} role="group" aria-label="画面">
                  {(Object.keys(modes) as (keyof typeof modes)[]).map(key => (
                    <button
                      type="button"
                      key={key}
                      aria-pressed={mode === key}
                      onClick={() => {
                        if (key === mode) return
                        if ((mode === 'camera') !== (key === 'camera')) {
                          position.current = currentTime()
                          resume.current = playing
                        }
                        setMode(key)
                        setError('')
                      }}
                    >
                      {modes[key]}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {captions && cues.length > 0 && (
              <div className={s.caption} role="group" aria-label="当前字幕">
                {activeCue && activeCue.end > time && (
                  <span key={`${current}:${original}`}>{cueText(activeCue, original)}</span>
                )}
              </div>
            )}
          </>
        ) : (
          <div className={s.offline}>
            <VideoOff size={23} />
            <span>本地暂无录像，下载后可从当前位置继续播放。</span>
          </div>
        )}
        <div className={s.controls}>
          <Timeline
            time={time}
            duration={duration}
            chapters={chapters}
            bookmarks={bookmarks}
            seek={seek}
          />
          <div className={s.row}>
            {url && (
              <>
                <button
                  type="button"
                  className={s.play}
                  onClick={toggle}
                  aria-label={playing ? '暂停' : '播放'}
                  aria-keyshortcuts="P Space"
                  title="播放或暂停（P / 空格）"
                >
                  {playing ? (
                    <Pause size={17} fill="currentColor" />
                  ) : (
                    <Play size={17} fill="currentColor" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => seek(currentTime() - 5)}
                  aria-label="后退 5 秒"
                >
                  <RotateCcw size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => seek(currentTime() + 5)}
                  aria-label="前进 5 秒"
                >
                  <RotateCw size={16} />
                </button>
              </>
            )}
            <time>
              {clock(time)}
              {duration > 0 && ' / ' + clock(duration)}
            </time>
            {url && (
              <>
                <div className={s.speeds} role="group" aria-label="播放倍速">
                  <button
                    type="button"
                    aria-label="暂停档"
                    title="暂停（P）"
                    aria-pressed={!playing}
                    onClick={pause}
                  >
                    暂停
                  </button>
                  {SPEEDS.map(r => (
                    <button
                      type="button"
                      key={r}
                      aria-pressed={playing && speed === r}
                      onClick={() => chooseRate(r)}
                    >
                      {r}×
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  aria-label={autoMuted ? '10× 自动静音' : muted || !volume ? '打开声音' : '静音'}
                  disabled={autoMuted}
                  onClick={() => {
                    if (volume === 0) {
                      setVolume(1)
                      setMuted(false)
                    } else setMuted(!muted)
                  }}
                >
                  {outputMuted || !volume ? <VolumeX size={17} /> : <Volume2 size={17} />}
                </button>
                <input
                  className={s.volume}
                  aria-label="音量"
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  disabled={autoMuted}
                  value={outputMuted ? 0 : volume}
                  onChange={e => {
                    setVolume(+e.target.value)
                    setMuted(false)
                  }}
                />
                {cues.length > 0 && (
                  <button
                    type="button"
                    aria-pressed={captions}
                    aria-label="显示字幕"
                    onClick={() => setCaptions(!captions)}
                  >
                    <Captions size={17} />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={fullscreen ? '退出全屏' : '全屏'}
                  onClick={async () => {
                    try {
                      if (fullscreen) await document.exitFullscreen()
                      else await stage.current?.requestFullscreen()
                    } catch {
                      setError('当前浏览器无法切换全屏。')
                    }
                  }}
                >
                  {fullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
                </button>
              </>
            )}
          </div>
          <div className={s.tools}>
            <span>{chapter?.title}</span>
            <span role="status">{status || (boost === 5 ? '临时 5×' : '')}</span>
            <Tooltip label="按 B 快速标记当前位置">
              <button type="button" onClick={() => void mark(false)}>
                <BookmarkPlus size={14} />
                打书签
              </button>
            </Tooltip>
            <Tooltip label="按两次 Shift + B 标记一段讲解">
              <button type="button" aria-pressed={start != null} onClick={() => void mark(true)}>
                <Scissors size={14} />
                {start == null ? '标记片段' : clock(start) + ' · 结束'}
              </button>
            </Tooltip>
            {start != null && (
              <button type="button" aria-label="取消标记片段" onClick={() => setStart(null)}>
                <X size={15} />
              </button>
            )}
          </div>
          {error && (
            <p role="alert">
              {error}
              <button type="button" aria-label="关闭提示" onClick={() => setError('')}>
                <X size={14} />
              </button>
            </p>
          )}
        </div>
      </div>
      <div className={s.pane}>
        <div className={s.row}>
          <button type="button" aria-pressed={!notes} onClick={() => setNotes(false)}>
            <Captions size={16} />
            字幕
          </button>
          <button type="button" aria-pressed={notes} onClick={() => setNotes(true)}>
            <BookMarked size={15} />
            书签 {bookmarks.length}
          </button>
          {!notes && hasCorrection && (
            <div className={s.variant} role="group" aria-label="字幕版本">
              <button type="button" aria-pressed={!original} onClick={() => setOriginal(false)}>
                校正
              </button>
              <button type="button" aria-pressed={original} onClick={() => setOriginal(true)}>
                原文
              </button>
            </div>
          )}
        </div>
        <div hidden={notes}>
          <Transcript cues={cues} original={original} active={current} seek={seek} />
        </div>
        <div hidden={!notes}>
          <BookmarkList {...{ bookmarks, chapters, onBookmark, onDeleteBookmark, seek }} />
        </div>
        {url && (
          <p className={s.hint}>
            按 [ 或 ] 在暂停与 10× 之间逐档切换。按 P 暂停或恢复原倍速。按住 F 临时加速至 5×，按住 Shift + F 加速至 10×。10× 时自动静音。
          </p>
        )}
      </div>
    </section>
  )
}
