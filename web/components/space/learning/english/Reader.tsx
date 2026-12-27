import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUp,
  History,
  Loader2,
  MessageSquare,
  Square,
  Volume2,
  X,
} from 'lucide-react'
import type { Entry, Reading } from '@/lib/english'
import { browserStorage } from '@/shared/storage'
import { EntryHistory, Recall } from './Collection'
import { date, kindLabels, Reply, SourceLink, type Study } from './common'
import css from './workspace.module.css'

type Selected = { quote: string; context: string; left: number; top: number }
type Sidebar = 'ask' | 'review' | 'lookup' | null

// A browser may normalize spaces or insert a second newline when copying
// between paragraphs. Recover the exact quotation used by the source check.
function sourceOffset(node: Node, offset: number) {
  const paragraph = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as HTMLElement)
  if (!paragraph?.dataset?.start) return
  return (
    Number(paragraph.dataset.start) +
    (node === paragraph ? (offset ? (paragraph.textContent?.length ?? 0) : 0) : offset)
  )
}

function useSpeech() {
  const [playing, setPlaying] = useState(false)
  const [problem, setProblem] = useState('')
  const utterance = useRef<SpeechSynthesisUtterance | null>(null)
  useEffect(
    () => () => {
      if (utterance.current) {
        utterance.current = null
        window.speechSynthesis.cancel()
      }
    },
    []
  )
  function play(text: string) {
    const voice = window.speechSynthesis
    if (!voice || !window.SpeechSynthesisUtterance) {
      setProblem('浏览器不支持朗读。')
      return
    }
    if (utterance.current) {
      utterance.current = null
      voice.cancel()
      setPlaying(false)
      return
    }
    setProblem('')
    const chunks = text.match(/.{1,160}(?:\s|$)|.{1,160}/g) ?? []
    function speak(i: number) {
      if (i === chunks.length) {
        utterance.current = null
        setPlaying(false)
        return
      }
      const next = new SpeechSynthesisUtterance(chunks[i])
      utterance.current = next
      next.lang = 'en-US'
      next.onend = () => {
        if (utterance.current === next) speak(i + 1)
      }
      next.onerror = () => {
        if (utterance.current !== next) return
        utterance.current = null
        setPlaying(false)
        setProblem('朗读失败，请检查浏览器的英语语音设置。')
      }
      voice.speak(next)
    }
    setPlaying(true)
    speak(0)
  }
  return { play, playing, problem }
}

function Encounter({ entry, study, reading }: { entry: Entry; study: Study; reading: Reading }) {
  return (
    <section className="space-y-3 border-b border-[var(--border)] pb-5">
      <h4 lang="en" className={css.serif + ' text-xl'}>
        {entry.phrase}
      </h4>
      <Reply>{entry.meaning}</Reply>
      <details>
        <summary className={css.ink + ' mb-3 cursor-pointer text-[13px]'}>
          查看初遇与后续记录
        </summary>
        <EntryHistory entry={entry} {...study} />
      </details>
      <Recall {...study} entry={entry} articleId={reading.id} />
    </section>
  )
}

export function Reader({
  reading,
  back,
  ...study
}: Study & { reading: Reading; back: () => void }) {
  const { pending, run, shelf } = study
  const { archived } = shelf.course
  const root = useRef<HTMLDivElement>(null)
  const prose = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const panelBody = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState<Selected>()
  const [side, setSide] = useState<Sidebar>(null)
  const [source, setSource] = useState<Selected>()
  const [question, setQuestion] = useState('')
  const [inFlight, setInFlight] = useState('')
  const [lookup, setLookup] = useState<{ answer: string; id?: string; isNew: boolean }>()
  const speech = useSpeech()
  const paragraphs = useMemo(
    () =>
      Array.from(reading.text.matchAll(/[^\n]+/g), m =>
        m[0].trim() ? (
          <p data-start={m.index} key={m.index}>
            {m[0]}
          </p>
        ) : null
      ),
    [reading.text]
  )
  const key = 'deeptutor:english:scroll:' + shelf.course.id + ':' + reading.id
  useEffect(() => {
    const element = viewport.current
    if (!element) return
    element.scrollTop = Number(browserStorage.readRaw('session', key)) || 0
    return () => {
      browserStorage.writeRaw('session', key, String(element.scrollTop))
    }
  }, [key])
  useEffect(() => {
    const box = panelBody.current
    if (!box) return
    if (side === 'ask') box.scrollTop = box.scrollHeight
    else box.scrollTop = 0
  }, [side, reading.messages.length, inFlight, lookup])

  function select() {
    const selection = window.getSelection()
    if (!selection?.rangeCount || selection.isCollapsed || !root.current || !prose.current) {
      setSelected(undefined)
      return
    }
    const range = selection.getRangeAt(0)
    if (!prose.current.contains(range.commonAncestorContainer)) {
      setSelected(undefined)
      return
    }
    const first = sourceOffset(range.startContainer, range.startOffset)
    const last = sourceOffset(range.endContainer, range.endOffset)
    const quote = (
      first === undefined || last === undefined
        ? selection.toString()
        : reading.text.slice(first, last)
    ).trim()
    if (!quote) {
      setSelected(undefined)
      return
    }
    const rect = range.getBoundingClientRect?.() ?? prose.current.getBoundingClientRect()
    const body = root.current.getBoundingClientRect()
    const paragraph = range.startContainer.parentElement?.closest('p')?.textContent ?? ''
    const offset = Math.max(0, paragraph.indexOf(quote) - 1800)
    setSelected({
      quote,
      context: paragraph.slice(offset, offset + 5000),
      left: Math.max(8, Math.min(body.width - 254, rect.left - body.left + rect.width / 2 - 122)),
      top: Math.max(
        6,
        Math.min(
          body.height - 60,
          rect.bottom + 60 > body.bottom ? rect.top - body.top - 54 : rect.bottom - body.top + 7
        )
      ),
    })
  }

  function clearSelection() {
    setSelected(undefined)
    window.getSelection()?.removeAllRanges()
  }
  async function define(part: Selected) {
    setSide('lookup')
    setSource(part)
    clearSelection()
    setLookup(undefined)
    const next = await run({
      action: 'lookup',
      article_id: reading.id,
      quote: part.quote,
      context: part.context,
    })
    if (!next) return
    setLookup({
      answer: next.answer || '',
      id: next.entry_id,
      isNew: !shelf.entries.some(e => e.id === next.entry_id),
    })
  }
  function ask(quote?: Selected) {
    setSource(quote)
    setSide('ask')
    clearSelection()
    requestAnimationFrame(() => input.current?.focus())
  }
  async function send() {
    if (!question.trim() || pending) return
    const value = question.trim()
    setInFlight(value)
    setQuestion('')
    const next = await run({
      action: 'ask',
      quote: source?.quote ?? '',
      article_id: reading.id,
      question: value,
      context: source?.context,
    })
    setInFlight('')
    if (next) setSource(undefined)
    else setQuestion(value)
    requestAnimationFrame(() => input.current?.focus())
  }
  const entry = shelf.entries.find(e => e.id === lookup?.id)
  const matches = side === 'review' ? shelf.entries.filter(e => reading.matches.includes(e.id)) : []
  return (
    <div className={css.split} ref={root}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-1 border-b border-[var(--border)] px-3 py-2 sm:px-6">
          <button type="button" className={css.icon} disabled={!!pending} onClick={back}>
            <ArrowLeft size={15} />
            书架
          </button>
          <div className="flex flex-wrap items-center gap-1">
            <button type="button" className={css.icon} onClick={() => speech.play(reading.text)}>
              {speech.playing ? (
                <>
                  <Square size={15} />
                  停止
                </>
              ) : (
                <>
                  <Volume2 size={15} />
                  朗读
                </>
              )}
            </button>
            <button
              type="button"
              className={side === 'review' ? css.soft : css.icon}
              disabled={!!pending}
              onClick={() => {
                clearSelection()
                setSide(side === 'review' ? null : 'review')
              }}
            >
              <History size={15} />
              回看重逢
            </button>
            <button
              type="button"
              className={side === 'ask' ? css.soft : css.icon}
              disabled={!!pending}
              onClick={() => (side === 'ask' ? setSide(null) : ask())}
            >
              <MessageSquare size={15} />
              {archived ? '讨论记录' : '问导师'}
            </button>
          </div>
        </div>
        {speech.problem && (
          <p role="status" className={css.sub + ' mx-6 mt-2'}>
            {speech.problem}
          </p>
        )}
        <div
          className={css.page}
          ref={viewport}
          onScroll={() => {
            if (selected) setSelected(undefined)
          }}
        >
          <article className={css.article}>
            <div
              className={
                css.articleTools +
                ' mb-5 flex flex-wrap items-center gap-2 text-[var(--muted-foreground)]'
              }
            >
              <span className={css.ink}>{kindLabels[reading.kind]}</span>· {reading.word_count} 词 ·{' '}
              {date(reading.created_at)}
              <SourceLink url={reading.url} />
            </div>
            <h2 lang="en">{reading.title}</h2>
            {reading.note && (
              <details className={css.articleTools + ' mt-4 text-[var(--muted-foreground)]'}>
                <summary className="cursor-pointer">来源与说明</summary>
                <p className="mt-2 whitespace-pre-line">{reading.note}</p>
              </details>
            )}
            {!archived && (
              <p className={css.articleTools + ' mt-5 text-[var(--muted-foreground)]'}>
                划选英文即可查阅、朗读或追问。查过的单词和短语会自动保存到「我的积累」。
              </p>
            )}
            <div
              ref={prose}
              lang="en"
              className="mt-7 select-text"
              onMouseUp={select}
              onTouchEnd={() => requestAnimationFrame(select)}
              onKeyUp={e => (e.key === 'Escape' ? clearSelection() : select())}
            >
              {paragraphs}
            </div>
          </article>
        </div>
      </div>
      {selected && (
        <div
          role="group"
          aria-label="选中文字"
          style={{ left: selected.left, top: selected.top }}
          className="absolute z-20 flex max-w-[95%] flex-wrap items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--card)] p-1.5 shadow-lg"
          onMouseDown={e => e.preventDefault()}
        >
          {!archived && selected.quote.length <= 150 && !selected.quote.includes('\n') && (
            <button
              type="button"
              className={css.primary}
              disabled={!!pending}
              onClick={() => void define(selected)}
            >
              查阅
            </button>
          )}
          {!archived && selected.quote.length <= 4000 && (
            <button
              type="button"
              className={css.icon}
              disabled={!!pending}
              onClick={() => ask(selected)}
            >
              追问
            </button>
          )}
          <button
            type="button"
            className={css.icon}
            onClick={() => {
              speech.play(selected.quote)
              clearSelection()
            }}
          >
            {speech.playing ? '停止' : '朗读'}
          </button>
          <button type="button" className={css.icon} aria-label="取消划选" onClick={clearSelection}>
            <X size={15} />
          </button>
        </div>
      )}
      {side && (
        <aside className={css.aside}>
          <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-2">
            <h3 className="font-semibold">
              {side === 'ask' ? '文章讨论' : side === 'review' ? '在这篇文章里重逢' : '文中释义'}
            </h3>
            <button
              type="button"
              aria-label="收起侧栏"
              className={css.icon}
              disabled={!!pending}
              onClick={() => setSide(null)}
            >
              <X size={16} />
            </button>
          </div>
          <div ref={panelBody} className={css.page + ' space-y-5 px-5 py-5'}>
            {side === 'review' && (
              <>
                {!matches.length && <p className={css.sub}>这篇文章中暂未发现已保存的表达。</p>}
                {matches.map(item => (
                  <Encounter key={item.id} entry={item} study={study} reading={reading} />
                ))}
              </>
            )}
            {side === 'lookup' && source && (
              <>
                <blockquote className={css.quote}>{source.quote}</blockquote>
                {lookup ? (
                  <>
                    <Reply>{lookup.answer}</Reply>
                    {entry && (
                      <div className="space-y-3">
                        {lookup.isNew ? (
                          <div
                            className={
                              css.sub + ' flex flex-wrap items-center justify-between gap-2'
                            }
                          >
                            已加入我的积累
                            <button
                              type="button"
                              disabled={!!pending}
                              className={css.ink + ' hover:underline'}
                              onClick={() =>
                                void run({ action: 'remove_term', entry_id: entry.id })
                              }
                            >
                              撤销收录
                            </button>
                          </div>
                        ) : (
                          <Encounter key={entry.id} entry={entry} study={study} reading={reading} />
                        )}
                      </div>
                    )}
                    <button
                      type="button"
                      className={css.btn}
                      disabled={!!pending}
                      onClick={() => ask(source)}
                    >
                      <MessageSquare size={14} />
                      继续追问
                    </button>
                  </>
                ) : pending === 'lookup' ? (
                  <p role="status" className={css.sub}>
                    正在查阅…
                  </p>
                ) : (
                  <button
                    type="button"
                    className={css.btn}
                    disabled={!!pending}
                    onClick={() => void define(source)}
                  >
                    重新查阅
                  </button>
                )}
              </>
            )}
            {side === 'ask' && (
              <>
                {!reading.messages.length && !inFlight && (
                  <p className={css.sub}>
                    {archived
                      ? '这篇文章还没有讨论记录。'
                      : '可以问一句话的用法，也可以讨论文章的观点。'}
                  </p>
                )}
                {reading.messages.map((m, i) => (
                  <div
                    key={i}
                    className={
                      m.role === 'user'
                        ? 'ml-4 space-y-2 rounded-xl bg-[var(--wash)] p-3'
                        : 'space-y-2'
                    }
                  >
                    {m.quote && <blockquote className={css.quote}>{m.quote}</blockquote>}
                    {m.role === 'user' ? (
                      <p className="whitespace-pre-wrap">{m.content}</p>
                    ) : (
                      <Reply>{m.content}</Reply>
                    )}
                  </div>
                ))}
                {inFlight && <p className="ml-4 rounded-xl bg-[var(--wash)] p-3">{inFlight}</p>}
                {inFlight && <Loader2 size={15} className="animate-spin" />}
              </>
            )}
          </div>
          {side === 'ask' && !archived && (
            <div className="space-y-2 border-t border-[var(--border)] p-4">
              {source && (
                <div className="flex gap-2">
                  <blockquote className={css.quote + ' line-clamp-3 flex-1'}>
                    {source.quote}
                  </blockquote>
                  <button
                    type="button"
                    className={css.icon}
                    aria-label="取消引用"
                    onClick={() => setSource(undefined)}
                  >
                    <X size={14} />
                  </button>
                </div>
              )}
              <textarea
                aria-label="向导师提问"
                ref={input}
                className={css.field}
                placeholder="就这篇文章提问…"
                value={question}
                rows={3}
                maxLength={2000}
                disabled={!!inFlight}
                onChange={e => setQuestion(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void send()
                  }
                }}
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  className={css.primary}
                  disabled={!question.trim() || !!pending}
                  onClick={() => void send()}
                >
                  <ArrowUp size={15} />
                  发送
                </button>
              </div>
            </div>
          )}
        </aside>
      )}
    </div>
  )
}
