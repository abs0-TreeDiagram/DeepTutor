'use client'

import { X } from 'lucide-react'
import { memo, useEffect, useRef, useState, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReadRange } from '@/lib/read-range-api'
import {
  boundsFor,
  locateRanges,
  mergeRanges,
  nearestLine,
  readLayout,
  type Layout,
  type Line,
} from './read-lines'
import styles from './ReadRail.module.css'

type Edit = { index: number; edge: 'start' | 'end' }
type Drag = { pointer: number; from: Line; y: number; edit?: Edit }
type Props = {
  id: string
  ranges?: ReadRange[]
  commit: (id: string, ranges: ReadRange[]) => void
  retry?: () => void
  readOnly: boolean
}

export const ReadRail = memo(function ReadRail({
  id,
  ranges = [],
  commit,
  retry,
  readOnly,
}: Props) {
  const { t } = useTranslation()
  const rail = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [layout, setLayout] = useState<Layout>()
  const [cursor, setCursor] = useState<Line>()
  const [preview, setPreview] = useState<ReadRange[]>()
  const watching = Boolean(layout || ranges.length)

  // Idle, unmarked replies incur no geometry reads or observer subscriptions.
  // Observing only changes outside this rail avoids reacting to our own paint.
  useEffect(() => {
    const el = rail.current
    const reply = el?.parentElement
    if (!el || !reply || !watching) return
    let frame = 0
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (reply.checkVisibility?.({ contentVisibilityAuto: true }) === false) return
        setLayout(readLayout(reply))
      })
    }
    const mutations = new MutationObserver(records => {
      if (records.some(r => !el.contains(r.target))) schedule()
    })
    const resize = new ResizeObserver(schedule)
    resize.observe(reply)
    mutations.observe(reply, { subtree: true, childList: true, characterData: true })
    reply.addEventListener('contentvisibilityautostatechange', schedule)
    schedule()
    return () => {
      cancelAnimationFrame(frame)
      mutations.disconnect()
      resize.disconnect()
      reply.removeEventListener('contentvisibilityautostatechange', schedule)
    }
  }, [watching])

  const located = layout ? locateRanges(layout.text, ranges) : []
  const shown = preview ?? located ?? []
  const lines = layout?.lines ?? []
  const hint = t('readMarks.mark')

  function reset() {
    drag.current = null
    setPreview(undefined)
    setCursor(undefined)
    if (!ranges.length) setLayout(undefined)
  }

  function start(e: PointerEvent, edit?: Edit) {
    if (e.button !== 0 || !e.isPrimary || readOnly || drag.current) return
    const el = rail.current
    if (!el?.parentElement) return
    e.preventDefault()
    const view = readLayout(el.parentElement)
    setLayout(view)
    if (!view.lines.length || !locateRanges(view.text, ranges)) return
    const y = e.clientY - el.getBoundingClientRect().top
    const from = nearestLine(view.lines, y)
    // The row includes tool cards, audio controls and a potential activity
    // panel. Clicking their margin must not mark nearby prose as read.
    if (!edit && (y < from.top - 10 || y > from.bottom + 10)) return
    drag.current = { pointer: e.pointerId, from, y, edit }
    el.setPointerCapture(e.pointerId)
  }

  function move(e: PointerEvent, finish = false) {
    const active = drag.current
    const el = rail.current
    if (!el || readOnly || retry || (active && active.pointer !== e.pointerId)) return
    const y = e.clientY - el.getBoundingClientRect().top
    if (!layout || !lines.length) return
    const line = nearestLine(lines, y)
    if (!active) {
      setCursor(y < line.top - 10 || y > line.bottom + 10 ? undefined : line)
      return
    }
    if (!located) return
    const { from, edit } = active
    const spans: { start: number; end: number }[] = [...located]
    if (edit) {
      if (Math.abs(y - active.y) < 3) return
      const old = spans.splice(edit.index, 1)[0]
      if (edit.edge === 'start') {
        const last = lines.findLast(row => row.start < old.end)
        spans.push({ start: Math.min(line.start, last?.start ?? old.start), end: old.end })
      } else {
        const first = lines.find(row => row.end > old.start)
        spans.push({ start: old.start, end: Math.max(line.end, first?.end ?? old.end) })
      }
    } else {
      const click = Math.abs(y - active.y) < 3
      const start = click ? 0 : Math.min(from.start, line.start)
      const end = click ? line.end : Math.max(from.end, line.end)
      spans.push({ start, end })
    }
    const next = mergeRanges(layout.text, spans)
    if (finish) commit(id, next)
    else setPreview(next)
  }

  function keyboard(key: string, edit?: Edit) {
    const reply = rail.current?.parentElement
    if (!reply || readOnly || !located || retry) return
    const view = layout ?? readLayout(reply)
    if (!view.lines.length) return
    if (!layout) setLayout(view)
    const rows = view.lines
    const old = edit && located[edit.index]
    const position =
      old && edit ? old[edit.edge] - Number(edit.edge === 'end') : (cursor?.start ?? 0)
    const index = Math.max(
      0,
      rows.findIndex(line => line.end > position)
    )
    const step = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0
    const line = rows[Math.max(0, Math.min(index + step, rows.length - 1))]
    if (old && edit) {
      const span = { ...old, [edit.edge]: line[edit.edge] }
      if (step && span.start < span.end)
        commit(
          id,
          mergeRanges(
            view.text,
            located.map(mark => (mark === old ? span : mark))
          )
        )
    } else if (step) setCursor(line)
    else if (key === 'Enter' || key === ' ')
      commit(id, mergeRanges(view.text, [...located, { start: 0, end: line.end }]))
  }

  if (readOnly && !ranges.length) return null
  return (
    <div
      data-read-rail=""
      data-skip-note=""
      ref={rail}
      className={styles.rail}
      onPointerEnter={() => {
        const reply = rail.current?.parentElement
        if (!layout && !readOnly && reply) setLayout(readLayout(reply))
      }}
      onPointerMove={move}
      onPointerUp={e => {
        if (drag.current?.pointer === e.pointerId) {
          move(e, true)
          reset()
        }
      }}
      onPointerLeave={() => {
        if (!drag.current) reset()
      }}
      onLostPointerCapture={reset}
      onPointerCancel={reset}
      onKeyDown={e => {
        if (e.key === 'Escape') reset()
      }}
      onBlur={reset}
    >
      {!readOnly &&
        (retry || !located ? (
          <button
            type="button"
            className={styles.clear}
            onClick={retry ?? (() => commit(id, []))}
            title={t(retry ? 'readMarks.retry' : 'readMarks.clear')}
            aria-label={t(retry ? 'readMarks.retry' : 'readMarks.clear')}
          >
            !
          </button>
        ) : (
          <button
            type="button"
            data-read-track=""
            className={styles.track}
            style={
              lines.length
                ? {
                    top: Math.max(0, lines[0].top - 8),
                    height: lines[lines.length - 1].bottom - lines[0].top + 16,
                  }
                : undefined
            }
            aria-label={hint}
            title={hint}
            onPointerDown={e => start(e)}
            onKeyDown={e => {
              if (['ArrowUp', 'ArrowDown', 'Enter', ' '].includes(e.key)) {
                e.preventDefault()
                keyboard(e.key)
              }
            }}
          />
        ))}
      {shown.map((span, index) => {
        const box = boundsFor(lines, span)
        if (!box) return null
        return (
          <div key={index} className={styles.mark} data-read-mark="" style={box}>
            {!readOnly && !preview && (
              <>
                {(['start', 'end'] as const).map(edge => (
                  <button
                    key={edge}
                    type="button"
                    data-read-edge={edge}
                    title={t(edge === 'start' ? 'readMarks.start' : 'readMarks.end')}
                    aria-label={t(edge === 'start' ? 'readMarks.start' : 'readMarks.end')}
                    className={styles.handle}
                    onPointerDown={e => start(e, { edge, index })}
                    onKeyDown={e => {
                      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                        e.preventDefault()
                        keyboard(e.key, { edge, index })
                      }
                    }}
                  />
                ))}
                <button
                  type="button"
                  data-read-remove=""
                  className={styles.remove}
                  aria-label={t('readMarks.remove')}
                  title={t('readMarks.remove')}
                  onClick={() =>
                    commit(
                      id,
                      ranges.filter((_, i) => i !== index)
                    )
                  }
                >
                  <X size={13} />
                </button>
              </>
            )}
          </div>
        )
      })}
      {cursor && !preview && (
        <span className={styles.cursor} style={{ top: (cursor.top + cursor.bottom) / 2 }} />
      )}
    </div>
  )
})
