'use client'

import { X } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReadRange, ReadState } from '@/lib/read-range-api'
import {
  boundsFor,
  locateRanges,
  nearestLine,
  readLayout,
  resizeRange,
  selectLines,
  type Edit,
  type Layout,
  type Line,
} from './read-lines'
import styles from './ReadRail.module.css'

type Cursor = { state: ReadState; line: Line }
type Drag = Cursor & { pointer: number; y: number; edit?: Edit }
const empty: ReadRange[] = []
type Props = {
  id: string
  ranges?: ReadRange[]
  commit: (id: string, ranges: ReadRange[]) => void
  retry?: () => void
  readOnly: boolean
}

export const ReadRail = memo(function ReadRail({
  id,
  ranges = empty,
  commit,
  retry,
  readOnly,
}: Props) {
  const { t } = useTranslation()
  const rail = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [layout, setLayout] = useState<Layout>()
  const [cursor, setCursor] = useState<Cursor>()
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

  const located = useMemo(
    () => (layout ? locateRanges(layout.text, ranges) : empty),
    [layout, ranges]
  )
  const shown = preview ?? located ?? []
  const lines = layout?.lines ?? []

  function reset() {
    drag.current = null
    setPreview(undefined)
    setCursor(undefined)
    if (!ranges.length) setLayout(undefined)
  }

  function start(e: PointerEvent, state: ReadState, edit?: Edit) {
    if (e.button !== 0 || !e.isPrimary || readOnly || drag.current) return
    const el = rail.current
    if (!el?.parentElement) return
    e.preventDefault()
    const view = layout ?? readLayout(el.parentElement)
    if (!layout) setLayout(view)
    if (!view.lines.length || !(layout ? located : locateRanges(view.text, ranges))) return
    const y = e.clientY - el.getBoundingClientRect().top
    const from = nearestLine(view.lines, y)
    // The row includes tool cards, audio controls and a potential activity
    // panel. Clicking their margin must not mark nearby prose as read.
    if (!edit && (y < from.top - 10 || y > from.bottom + 10)) return
    drag.current = { pointer: e.pointerId, line: from, state, y, edit }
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
      const state = (e.target as Element).getAttribute('data-read-track')
      if (
        (state === 'understood' || state === 'confused') &&
        y >= line.top - 10 &&
        y <= line.bottom + 10
      ) {
        if (cursor?.line !== line || cursor.state !== state) setCursor({ state, line })
      } else if (cursor) setCursor(undefined)
      return
    }
    if (!located) return
    const { line: from, state, edit } = active
    const click = Math.abs(y - active.y) < 3
    if (edit && click) return
    const next = edit
      ? resizeRange(layout, located, edit, line)
      : selectLines(layout.text, located, state, from, click ? undefined : line)
    if (finish) commit(id, next)
    else setPreview(next)
  }

  function keyboard(key: string, state: ReadState, edit?: Edit) {
    const reply = rail.current?.parentElement
    if (!reply || readOnly || retry) return
    const view = layout ?? readLayout(reply)
    if (!view.lines.length) return
    if (!layout) setLayout(view)
    const marks = layout ? located : locateRanges(view.text, ranges)
    if (!marks) return
    const rows = view.lines
    const old = edit && marks[edit.index]
    const position =
      old && edit ? old[edit.edge] - Number(edit.edge === 'end') : (cursor?.line.start ?? 0)
    const index = Math.max(
      0,
      rows.findIndex(line => line.end > position)
    )
    const step = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0
    const line = rows[Math.max(0, Math.min(index + step, rows.length - 1))]
    if (old && edit) {
      if (step) commit(id, resizeRange(view, marks, edit, line))
    } else if (step) setCursor({ state, line })
    else if (key === 'Enter' || key === ' ')
      commit(id, selectLines(view.text, marks, state, line))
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
        if (!layout && !readOnly && !retry && reply) setLayout(readLayout(reply))
      }}
      onPointerMove={move}
      onPointerUp={e => {
        if (drag.current?.pointer === e.pointerId) {
          move(e, true)
          // The first save and release share a render. Keep its geometry
          // until the new ranges land, even if hover already measured it.
          drag.current = null
          setPreview(undefined)
          setCursor(undefined)
        }
      }}
      onPointerLeave={() => {
        if (!drag.current) reset()
      }}
      onLostPointerCapture={() => {
        if (drag.current) reset()
      }}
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
          (['understood', 'confused'] as const).map(state => {
            const hint = t(state === 'understood' ? 'readMarks.understood' : 'readMarks.confused')
            return (
              <button
                key={state}
                type="button"
                data-read-track={state}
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
                onPointerDown={e => start(e, state)}
                onKeyDown={e => {
                  if (e.altKey) return
                  if (['ArrowUp', 'ArrowDown', 'Enter', ' '].includes(e.key)) {
                    e.preventDefault()
                    keyboard(e.key, state)
                  }
                }}
              />
            )
          })
        ))}
      {shown.map((span, index) => {
        const box = boundsFor(lines, span)
        if (!box) return null
        return (
          <div key={index} className={styles.mark} data-read-mark={span.state} style={box}>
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
                    onPointerDown={e => start(e, span.state, { edge, index })}
                    onKeyDown={e => {
                      if (e.altKey) return
                      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                        e.preventDefault()
                        keyboard(e.key, span.state, { edge, index })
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
        <span
          className={styles.cursor}
          data-read-cursor={cursor.state}
          aria-hidden="true"
          style={{ top: (cursor.line.top + cursor.line.bottom) / 2 }}
        >
          {cursor.state === 'understood' ? '✓' : '?'}
        </span>
      )}
    </div>
  )
})
