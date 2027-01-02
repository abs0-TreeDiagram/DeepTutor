'use client'

import { ArrowDown, ArrowUp, BookOpen, Clock3, Frame, LoaderCircle, MessagesSquare } from 'lucide-react'
import { memo, useLayoutEffect, useRef, useState } from 'react'
import { DraftTextarea } from '@/components/common/DraftTextarea'
import MarkdownRenderer from '@/components/common/MarkdownRenderer'
import { formatMediaTime as clock } from '@/lib/reading-media-time'
import { api, url } from './library'
import s from './Dialogue.module.css'

type MaterialLocation = { material: string; title: string; page: number }
type TimeLocation = { lecture: string; title: string; start: number }

export type Turn = {
  id: number
  lecture: string
  position: number
  question: string
  answer: string
  refs: (TimeLocation | MaterialLocation)[]
  created: number
}

type Props = {
  sessionId: string
  turns: Turn[]
  getTime: () => number
  onAsk: (question: string, seconds: number, useFrames: boolean) => Promise<void>
  onSeek: (id: string, seconds: number) => void
}
type Request = { question: string; seconds: number; useFrames: boolean }
type Draft = { text: string; pending?: Request; error?: string; failed?: Request }
const PAGE_SIZE = 12
const EMPTY: Draft = { text: '' }

function MaterialSource({ item, number }: { item: MaterialLocation; number: number }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(false)
  const path = '/materials/' + encodeURIComponent(item.material)
  const pdf = /\.pdf$/i.test(item.title)
  async function toggle() {
    setOpen(!open)
    if (open || text || loading) return
    setLoading(true)
    try {
      const result = await api<{ text: string }>(path + '/pages/' + item.page)
      setText(result.text)
    } catch {
      setText('无法读取此处的文字，请查看原文件。')
    } finally {
      setLoading(false)
    }
  }
  return (
    <div className={open ? s.materialOpen : s.material}>
      <button type="button" aria-expanded={open} onClick={() => void toggle()}>
        <BookOpen size={12} />
        〔{number}〕{item.title} · 第 {item.page} {pdf || /\.pptx?$/i.test(item.title) ? '页' : '段'}
      </button>
      {open && (
        <div className={s.excerpt}>
          <p>{loading ? '正在读取资料…' : text}</p>
          <a href={url(path) + (pdf ? '?preview=true#page=' + item.page : '')}
             target="_blank" rel="noopener noreferrer">
            {pdf ? '打开 PDF 原页' : '下载原文件'}
          </a>
        </div>
      )}
    </div>
  )
}

function Question({
  lecture,
  position,
  text,
  onSeek,
}: {
  lecture: string
  position: number
  text: string
  onSeek: Props['onSeek']
}) {
  return (
    <div className={s.user}>
      <button
        type="button"
        aria-label={'定位到提问时刻 ' + clock(position)}
        onClick={() => onSeek(lecture, position)}
      >
        <Clock3 size={12} />
        {clock(position)}
      </button>
      <p>{text}</p>
    </div>
  )
}

const History = memo(function History({
  sessionId,
  turns,
  pending,
  onSeek,
}: Pick<Props, 'sessionId' | 'turns' | 'onSeek'> & {
  pending?: Request
}) {
  const pane = useRef<HTMLDivElement>(null)
  const feed = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [back, setBack] = useState(false)
  const [limit, setLimit] = useState(PAGE_SIZE)
  const visible = turns.filter(t => t.lecture === sessionId)
  const first = Math.max(0, visible.length - limit)
  const last = visible.at(-1)
  const anchor = useRef<number | null>(null)

  function latest() {
    if (pane.current) pane.current.scrollTop = pane.current.scrollHeight
    follow.current = true
    setBack(false)
  }
  useLayoutEffect(() => {
    const el = pane.current
    if (!el) return
    if (anchor.current != null) {
      el.scrollTop = el.scrollHeight - anchor.current
      anchor.current = null
    } else if (pending || follow.current) {
      el.scrollTop = el.scrollHeight
      follow.current = true
    }
  }, [last?.id, pending, limit])

  // Math and code renderer chunks can finish after the answer was inserted.
  useLayoutEffect(() => {
    const el = pane.current
    if (!el || !feed.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (follow.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(feed.current)
    return () => observer.disconnect()
  }, [])

  return (
    <div className={s.body}>
      <div
        className={s.history}
        ref={pane}
        onScroll={e => {
          const node = e.currentTarget
          follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 36
          setBack(!follow.current)
        }}
      >
        <div ref={feed}>
          {first > 0 && (
            <button
              type="button"
              className={s.earlier}
              onClick={() => {
                const el = pane.current
                if (el) anchor.current = el.scrollHeight - el.scrollTop
                follow.current = false
                setLimit(limit + PAGE_SIZE)
              }}
            >
              查看更早的对话
            </button>
          )}
          {!last && !pending && (
            <div className={s.empty}>
              <MessagesSquare size={22} />
              <p>在这里提问，导师会结合发送时的播放位置和课堂资料回答。</p>
            </div>
          )}
          {visible.slice(first).map(turn => (
            <article className={s.turn} key={turn.id}>
              <Question
                lecture={turn.lecture}
                text={turn.question}
                position={turn.position}
                onSeek={onSeek}
              />
              {/* Keep even plain text on the renderer that honors enableImages. */}
              <MarkdownRenderer
                content={turn.answer}
                variant="compact"
                enableMath
                allowHtml={false}
                enableImages={false}
                enableMermaid={false}
              />
              {turn.refs.length > 0 && (
                <div className={s.refs} aria-label="课堂出处">
                  {turn.refs.map((ref, index) => 'material' in ref ? (
                    <MaterialSource key={ref.material + ':' + ref.page} item={ref} number={index + 1} />
                  ) : (
                    <button
                      type="button"
                      key={index}
                      onClick={() => onSeek(ref.lecture, ref.start)}
                    >
                      <Clock3 size={12} />
                      <time>{clock(ref.start)}</time>
                      {ref.title}
                    </button>
                  ))}
                </div>
              )}
            </article>
          ))}
          {pending && (
            <div className={s.turn}>
              <Question
                lecture={sessionId}
                text={pending.question}
                position={pending.seconds}
                onSeek={onSeek}
              />
              <p className={s.wait} role="status">
                <LoaderCircle size={14} className="animate-spin" />
                导师正在回答…
              </p>
            </div>
          )}
        </div>
      </div>
      {back && (
        <button type="button" className={s.latest} onClick={latest}>
          <ArrowDown size={13} />
          最新消息
        </button>
      )}
    </div>
  )
})

export default function Dialogue({ sessionId, turns, getTime, onAsk, onSeek }: Props) {
  // Keep drafts and requests separate, including when an answer arrives after navigation.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [allowFor, setAllowFor] = useState('')
  const draft = drafts[sessionId] || EMPTY
  const frames = allowFor === sessionId
  function change(next: Draft) {
    setDrafts(previous => ({ ...previous, [sessionId]: next }))
  }
  async function send(frozenTime?: number) {
    if (draft.pending || !draft.text.trim()) return
    const request = {
      question: draft.text.trim(),
      seconds: Math.max(0, frozenTime ?? getTime()),
      useFrames: frames,
    }
    change({ text: '', pending: request })
    try {
      await onAsk(request.question, request.seconds, request.useFrames)
      change(EMPTY)
    } catch (error) {
      change({
        text: draft.text,
        failed: request,
        error: error instanceof Error && error.message ? error.message : '发送失败，已保留草稿。',
      })
    }
  }
  return (
    <section className={s.dialogue} aria-label="课堂对话">
      <History key={sessionId} {...{ sessionId, turns, onSeek }} pending={draft.pending} />
      <form
        className={s.form}
        onSubmit={e => {
          e.preventDefault()
          void send()
        }}
      >
        {draft.error && (
          <div className={s.retry}>
            <p role="alert">{draft.error}</p>
            {draft.failed && (
              <button type="button" onClick={() => void send(draft.failed?.seconds)}>
                按原时间 {clock(draft.failed.seconds)} 重试
              </button>
            )}
          </div>
        )}
        <DraftTextarea
          key={sessionId}
          maxLength={9000}
          rows={3}
          aria-label="向导师提问"
          placeholder="这一段为什么可以这样推导？"
          value={draft.text}
          readOnly={!!draft.pending}
          onChange={e => change({ text: e.target.value })}
          onKeyDown={e => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229
            ) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <div className={s.row}>
          <label>
            <input
              type="checkbox"
              checked={frames}
              disabled={!!draft.pending}
              onChange={e => setAllowFor(e.target.checked ? sessionId : '')}
            />
            <Frame size={14} />
            允许查看画面
          </label>
          <button
            type="submit"
            disabled={!draft.text.trim() || !!draft.pending}
            aria-label="发送问题"
          >
            <ArrowUp size={17} strokeWidth={2.5} />
          </button>
        </div>
        <p className={s.hint}>开启后，相关录像截图可能随问题发送给模型。</p>
      </form>
    </section>
  )
}
