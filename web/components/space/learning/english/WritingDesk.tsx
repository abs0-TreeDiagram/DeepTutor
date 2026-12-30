import { useRef, useState } from 'react'
import { DraftTextarea } from '@/components/common/DraftTextarea'
import { Check, History, Languages, Loader2, Plus, Sparkles, X } from 'lucide-react'
import { browserStorage } from '@/shared/storage'
import type { Writing } from '@/lib/english'
import { ConfirmDialog } from '../ConfirmDialog'
import { date, Remove, Reply, type Study } from './common'
import css from './workspace.module.css'

const modes = { essay: '英语写作', translation: '中译英', free: '自由练习' }
type Draft = { topic: string; text: string; mode: keyof typeof modes }
const empty: Draft = { topic: '', text: '', mode: 'essay' }

function readDraft(key: string): Draft {
  try {
    const data = JSON.parse(browserStorage.readRaw('local', key) ?? 'null')
    if (
      typeof data?.topic === 'string' &&
      typeof data.text === 'string' &&
      Object.hasOwn(modes, data.mode)
    )
      return { topic: data.topic, text: data.text, mode: data.mode }
  } catch {
    /* Ignore a malformed local draft. */
  }
  return empty
}

function Versions({
  shelf,
  pending,
  run,
  restore,
}: Pick<Study, 'shelf' | 'pending' | 'run'> & { restore: (version: Writing) => void }) {
  const [active, setActive] = useState('')
  if (!shelf.writings.length) return <p className={css.sub}>尚未保存版本。</p>
  return (
    <>
      {shelf.writings.map(version => (
        <section key={version.id} className="border-b border-[var(--border)] py-4">
          <button
            type="button"
            aria-expanded={version.id === active}
            className="block w-full space-y-1 text-left"
            onClick={() => setActive(active === version.id ? '' : version.id)}
          >
            <span className={css.sub}>
              {date(version.created_at, true)} · {version.feedback ? '已批改' : '手动保存'}
            </span>
            <span className="line-clamp-2">{version.topic || version.text}</span>
          </button>
          {version.id === active && (
            <div className="mt-4 space-y-4">
              {version.topic && <p className="whitespace-pre-line text-sm">{version.topic}</p>}
              <p className={css.quote + ' whitespace-pre-wrap'}>{version.text}</p>
              {version.feedback && <Reply>{version.feedback}</Reply>}
              {!shelf.course.archived && (
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    className={css.soft}
                    disabled={!!pending}
                    onClick={() => restore(version)}
                  >
                    用此版本继续写
                  </button>
                  <Remove
                    label="删除这个版本"
                    description="这个版本及其批改记录会一并删除，当前草稿保留。"
                    busy={!!pending}
                    onRemove={() => void run({ action: 'remove_writing', writing_id: version.id })}
                  />
                </div>
              )}
            </div>
          )}
        </section>
      ))}
    </>
  )
}

export function WritingDesk(study: Study) {
  const { shelf, run, pending } = study
  const key = 'deeptutor:english:draft:' + shelf.course.id
  const [draft, setDraft] = useState(() => readDraft(key))
  const [localError, setLocalError] = useState(false)
  const [side, setSide] = useState<'help' | 'history' | 'feedback' | null>(null)
  const [feedback, setFeedback] = useState('')
  const [question, setQuestion] = useState('')
  const [help, setHelp] = useState<{
    answer: string
    question: string
    entryId?: string
    isNew: boolean
  }>()
  const [request, setRequest] = useState('')
  const [replace, setReplace] = useState<Draft>()
  const [saved, setSaved] = useState(false)
  const [custom, setCustom] = useState(false)
  const [theme, setTheme] = useState('')
  const editor = useRef<HTMLTextAreaElement>(null)
  const returnFocus = useRef<HTMLButtonElement>(null)
  const { topic, text, mode } = draft
  const words = text.match(/[A-Za-z]+(?:[-'’][A-Za-z]+)*/g)?.length ?? 0
  const busy = !!pending

  function update(next: Draft) {
    setDraft(next)
    setSaved(false)
    const ok =
      next === empty
        ? browserStorage.removeRaw('local', key)
        : browserStorage.writeRaw('local', key, JSON.stringify(next))
    setLocalError(!ok)
  }

  function replaceDraft(next: Draft) {
    update(next)
    setQuestion('')
    setHelp(undefined)
    setFeedback('')
    setRequest('')
    setCustom(false)
    setTheme('')
    setReplace(undefined)
    setSide(null)
  }
  function start(next: Draft) {
    if (topic.trim() || text.trim()) setReplace(next)
    else replaceDraft(next)
  }

  async function prompt() {
    const result = await run({ action: 'prompt', mode, topic: theme.trim() })
    if (!result?.topic) return
    start({ topic: result.topic, text: '', mode })
  }
  function showHelp() {
    const area = editor.current
    const selected = area?.value.substring(area.selectionStart, area.selectionEnd).trim()
    if (selected) setQuestion(selected.slice(0, 2000))
    setSide('help')
  }
  async function ask() {
    const result = await run({ action: 'help', topic, text, question: question.trim() })
    if (result?.answer)
      setHelp({
        answer: result.answer,
        question: question.trim(),
        entryId: result.entry_id,
        isNew: !shelf.entries.some(e => e.id === result.entry_id),
      })
  }
  async function submit(action: 'feedback' | 'save') {
    const result = await run({
      action,
      topic,
      text,
      ...(action === 'feedback' && request.trim() ? { question: request.trim() } : {}),
    })
    if (!result) return
    setSaved(true)
    if (action === 'feedback') {
      setFeedback(result.answer || '')
      setSide('feedback')
    }
  }
  if (shelf.course.archived)
    return (
      <div className={css.page}>
        <div className={css.wrap}>
          <h2 className={css.h2 + ' mb-5'}>写作记录</h2>
          <Versions {...study} restore={() => {}} />
        </div>
      </div>
    )

  return (
    <div className={css.split}>
      <div className={css.page}>
        <div className={css.wrap + ' space-y-5'}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className={css.h2}>写作与翻译</h2>
            <div className="flex gap-1">
              <button
                type="button"
                className={css.icon}
                ref={returnFocus}
                disabled={busy}
                onClick={() => start(empty)}
              >
                <Plus size={15} />
                新练习
              </button>
              <button type="button" className={css.icon} onClick={() => setSide('history')}>
                <History size={15} />
                版本记录 · {shelf.writings.length}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {Object.entries(modes).map(([id, label]) => (
              <button
                type="button"
                key={id}
                disabled={busy}
                aria-pressed={mode === id}
                className={mode === id ? css.soft : css.icon}
                onClick={() => update({ ...draft, mode: id as Draft['mode'] })}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className={css.btn + ' ml-auto'}
              aria-expanded={custom}
              disabled={busy}
              onClick={() => setCustom(!custom)}
            >
              <Sparkles size={14} />
              请导师出题
            </button>
          </div>
          {custom && (
            <form
              onSubmit={e => {
                e.preventDefault()
                void prompt()
              }}
              className={css.panel + ' space-y-3'}
            >
              <label className="block">
                选题偏好
                <input
                  value={theme}
                  maxLength={4000}
                  className={css.field + ' mt-2'}
                  placeholder="可选，例如六级翻译中的中国传统工艺"
                  disabled={busy}
                  onChange={e => setTheme(e.target.value)}
                />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className={css.sub}>导师会设计新情境，措辞由你自己决定。</p>
                <button className={css.primary} disabled={busy}>
                  {pending === 'prompt' ? (
                    <>
                      <Loader2 className="animate-spin" size={14} />
                      正在出题
                    </>
                  ) : (
                    '生成题目'
                  )}
                </button>
              </div>
            </form>
          )}
          <label className="block">
            题目或原文
            <DraftTextarea
              className={css.field + ' mt-2'}
              rows={mode === 'translation' ? 5 : 3}
              value={topic}
              placeholder={
                mode === 'translation'
                  ? '在这里粘贴中文原文，或请导师出题。'
                  : '可以自己拟题，也可以直接动笔。'
              }
              maxLength={4000}
              readOnly={busy}
              onChange={e => update({ ...draft, topic: e.target.value })}
            />
          </label>
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
              <label htmlFor="english-composition">
                {mode === 'translation' ? '译文' : '正文'}
              </label>
              <button
                type="button"
                className={css.soft}
                disabled={busy}
                onMouseDown={e => e.preventDefault()}
                onClick={showHelp}
              >
                <Languages size={15} />
                问表达
              </button>
            </div>
            <DraftTextarea
              ref={editor}
              id="english-composition"
              className={css.field + ' ' + css.editor}
              rows={11}
              value={text}
              readOnly={busy && pending !== 'help'}
              maxLength={16000}
              onChange={e => update({ ...draft, text: e.target.value })}
              placeholder="写到不确定的地方，可以先用中文占位。选中词句后点「问表达」，只讨论这部分。"
            />
            <div className={css.sub + ' mt-2 flex flex-wrap justify-between gap-2'}>
              <span>{words} 个英文词</span>
              {localError ? (
                <span role="alert" className="text-red-600 dark:text-red-300">
                  无法保存本地草稿，请先保存版本。
                </span>
              ) : (
                (topic || text) && <span>草稿已保存在此浏览器</span>
              )}
            </div>
          </div>
          <details>
            <summary className={css.sub + ' cursor-pointer'}>补充批改要求（可选）</summary>
            <input
              aria-label="批改要求"
              value={request}
              maxLength={2000}
              className={css.field + ' mt-2'}
              readOnly={busy}
              placeholder="例如，帮我判断语气和措辞是否适合这位读者。"
              onChange={e => setRequest(e.target.value)}
            />
          </details>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {saved && (
              <p
                className={css.ink + ' mr-auto inline-flex items-center gap-1 text-[13px]'}
                role="status"
              >
                <Check size={15} />
                已保存版本
              </p>
            )}
            <button
              type="button"
              className={css.btn}
              disabled={!text.trim() || busy || saved}
              onClick={() => void submit('save')}
            >
              保存版本
            </button>
            <button
              type="button"
              className={css.primary}
              disabled={!text.trim() || busy}
              onClick={() => void submit('feedback')}
            >
              {pending === 'feedback' ? (
                <>
                  <Loader2 className="animate-spin" size={15} />
                  正在批改
                </>
              ) : (
                '批改并保存'
              )}
            </button>
          </div>
        </div>
      </div>
      {side && (
        <aside className={css.aside}>
          <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-2">
            <h3 className="font-semibold">
              {{ feedback: '导师批改', help: '问表达', history: '版本记录' }[side]}
            </h3>
            <button
              type="button"
              className={css.icon}
              aria-label="收起侧栏"
              onClick={() => setSide(null)}
            >
              <X size={15} />
            </button>
          </div>
          <div key={side} className={css.page + ' space-y-4 p-5'}>
            {side === 'feedback' && <Reply>{feedback}</Reply>}
            {side === 'history' && (
              <Versions {...study} restore={v => start({ topic: v.topic, text: v.text, mode })} />
            )}
            {side === 'help' && (
              <>
                <label className="block">
                  想表达什么？
                  <DraftTextarea
                    value={question}
                    className={css.field + ' mt-2'}
                    maxLength={2000}
                    rows={4}
                    placeholder="输入中文或英文，导师会结合上下文给出建议。"
                    readOnly={busy}
                    onChange={e => setQuestion(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  disabled={busy || !question.trim()}
                  className={css.primary}
                  onClick={() => void ask()}
                >
                  {pending === 'help' ? '正在斟酌…' : '询问表达'}
                </button>
                {help && (
                  <div className="space-y-3 border-t border-[var(--border)] pt-4">
                    <blockquote className={css.quote}>{help.question}</blockquote>
                    <Reply>{help.answer}</Reply>
                    {help.entryId && shelf.entries.some(e => e.id === help.entryId) && (
                      <div className={css.sub + ' flex items-center justify-between'}>
                        已收录到「我的积累」
                        {help.isNew && (
                          <button
                            type="button"
                            disabled={busy}
                            className={css.ink + ' hover:underline'}
                            onClick={() =>
                              help.entryId &&
                              void run({ action: 'remove_term', entry_id: help.entryId })
                            }
                          >
                            撤销收录
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </aside>
      )}
      {replace && (
        <ConfirmDialog
          title="替换当前草稿？"
          description="当前草稿会被替换，已保存的版本会保留。需要留存草稿时，请先取消并保存版本。"
          confirmLabel="替换草稿"
          cancelLabel="取消"
          onConfirm={() => replaceDraft(replace)}
          onClose={() => setReplace(undefined)}
          returnFocusRef={returnFocus}
        />
      )}
    </div>
  )
}
