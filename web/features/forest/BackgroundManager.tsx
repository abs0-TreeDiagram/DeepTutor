'use client'

import { ArrowUp, Check, History, MessagesSquare, Plus, RefreshCw, Undo2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { dateBoundary, type Entry, type Forest, type ForestSettings, type Submit } from './forest'
import { useForest, useForestText } from './useForest'
import { Feedback } from './Feedback'
import s from './forest.module.css'

interface SectionProps {
  data: Forest
  submit: Submit
}

function Profile({ data, submit }: SectionProps) {
  const l = useForestText()
  const labels = {
    preference: l('学习偏好', 'Preferences'),
    habit: l('学习习惯', 'Habits'),
    personal: l('个人信息', 'Personal information'),
  }
  const [editing, setEditing] = useState<Entry | null>(null)
  return (
    <>
      <p className={s.hint}>
        {l(
          '在这里直接修改已确认的资料。知识背景可在记忆页的知识森林中管理。',
          'Edit confirmed details here. Knowledge is managed in the forest on the Memory page.'
        )}
      </p>
      {editing ? (
        <form
          className={s.stack}
          onSubmit={async event => {
            event.preventDefault()
            const result = await submit({
              action: 'update_profile',
              kind: editing.kind,
              text: editing.text.trim(),
              id: editing.id || undefined,
            })
            if (result) setEditing(null)
          }}
        >
          <select
            aria-label={l('类别', 'Category')}
            value={editing.kind}
            onChange={event =>
              setEditing({ ...editing, kind: event.target.value as Entry['kind'] })
            }
          >
            {Object.entries(labels).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <textarea
            aria-label={l('内容', 'Details')}
            rows={4}
            value={editing.text}
            onChange={event => setEditing({ ...editing, text: event.target.value })}
          />
          <div className={s.row}>
            <button className={s.primary} disabled={!editing.text.trim()}>
              {l('保存', 'Save')}
            </button>
            <button className={s.quiet} type="button" onClick={() => setEditing(null)}>
              {l('取消', 'Cancel')}
            </button>
            {editing.id && (
              <button
                className={s.danger}
                type="button"
                onClick={async () => {
                  if (
                    window.confirm(l('删除这条资料？', 'Delete this entry?')) &&
                    (await submit({ action: 'delete_profile', id: editing.id }))
                  )
                    setEditing(null)
                }}
              >
                {l('删除', 'Delete')}
              </button>
            )}
          </div>
        </form>
      ) : (
        <button
          className={s.button}
          onClick={() => setEditing({ id: '', text: '', kind: 'preference' })}
        >
          <Plus size={14} />
          {l('添加资料', 'Add entry')}
        </button>
      )}
      {data.profile.map(entry => (
        <article key={entry.id} className={s.box}>
          <div className={s.row}>
            <span className={s.eyebrow}>{labels[entry.kind]}</span>
            <button
              className={s.quiet}
              style={{ marginLeft: 'auto' }}
              disabled={!!editing}
              onClick={() => setEditing(entry)}
            >
              {l('编辑', 'Edit')}
            </button>
          </div>
          <p className="whitespace-pre-wrap">{entry.text}</p>
        </article>
      ))}
    </>
  )
}

function Permissions({ data, submit }: SectionProps) {
  const l = useForestText()
  function toggle(key: keyof ForestSettings, text: string) {
    return (
      <label className={s.row}>
        <input
          type="checkbox"
          checked={data.settings[key]}
          onChange={event =>
            void submit({
              action: 'settings',
              settings: { ...data.settings, [key]: event.target.checked },
            })
          }
        />
        {text}
      </label>
    )
  }
  return (
    <>
      <h3>{l('允许导师参考', 'Tutor access')}</h3>
      <p className={s.hint}>
        {l(
          '导师可参考已授权类别中与提问有关的条目。管理对话全文仅保留在这里。设置即时保存。',
          'Tutors can use relevant details in the selected categories. The management chat stays here. Changes are saved immediately.'
        )}
      </p>
      {toggle('background', l('知识背景与学习足迹', 'Knowledge and learning history'))}
      {toggle('preferences', l('学习偏好与习惯', 'Learning preferences and habits'))}
      {toggle('personal', l('个人信息', 'Personal information'))}
      <hr className="border-[var(--border)]" />
      <h3>{l('日常维护', 'Maintenance')}</h3>
      {toggle('auto', l('空闲时自动整理新增对话', 'Process new conversations when idle'))}
      <p className={s.hint}>
        {l(
          '开启后，整理模型将分批读取此后新增的学习记录，生成待你确认的草案。既有记录可通过「补录对话」另行整理。',
          'When enabled, the model processes new learning conversations in batches and prepares drafts for review. Import earlier conversations separately.'
        )}
      </p>
    </>
  )
}

function Draft({ data, submit }: SectionProps) {
  const l = useForestText()
  const labels = { add: l('新增', 'Add'), edit: l('修订', 'Edit'), delete: l('删除', 'Delete') }
  const types = {
    node: l('知识背景', 'Knowledge'),
    profile: l('个人资料', 'Profile'),
    relation: l('联系', 'Connection'),
    activity: l('学习足迹', 'Learning history'),
  }
  if (!data.draft?.length)
    return (
      <p className={s.hint}>
        {l(
          '暂无待确认的修改。可以继续对话，或从以往学习记录中补录。',
          'No changes to review. Continue the conversation or import past learning records.'
        )}
      </p>
    )
  return (
    <>
      <p className={s.hint}>
        {l(
          '可以在对话中提出修订，或移除单条修改后统一确认。自述的知识背景不计入学习足迹。',
          'Ask for revisions or remove individual changes before saving. Self-reported knowledge has no study date.'
        )}
      </p>
      {data.draft.map((change, index) => (
        <article className={s.box} key={index}>
          <div className={s.row}>
            <div className={s.eyebrow}>
              {labels[change.action]} · {types[change.kind]}
            </div>
            <button
              className={s.quiet}
              style={{ marginLeft: 'auto' }}
              aria-label={l('移除修改', 'Remove change') + ' ' + change.title}
              onClick={() => void submit({ action: 'discard', index })}
            >
              <X size={14} />
            </button>
          </div>
          <h3>{change.title}</h3>
          <p className="whitespace-pre-wrap">{change.detail}</p>
        </article>
      ))}
      <div className={s.row}>
        <button className={s.primary} onClick={() => void submit({ action: 'confirm' })}>
          <Check size={14} />
          {l('确认保存', 'Confirm changes')} · {data.draft.length}
        </button>
        <button
          className={s.danger}
          onClick={() => {
            if (window.confirm(l('放弃全部草案？', 'Discard all changes?')))
              void submit({ action: 'discard' })
          }}
        >
          {l('放弃草案', 'Discard all')}
        </button>
      </div>
    </>
  )
}

function HistoryImport({ data, submit, onDone }: SectionProps & { onDone: () => void }) {
  const l = useForestText()
  const [query, setQuery] = useState('')
  const [since, setSince] = useState('')
  const [until, setUntil] = useState('')
  const [notice, setNotice] = useState('')
  return (
    <form
      className={s.stack}
      onSubmit={async event => {
        event.preventDefault()
        setNotice('')
        const result = await submit({
          action: 'organize',
          query: query.trim() || undefined,
          since: dateBoundary(since),
          until: dateBoundary(until, true),
        })
        if (!result) return
        if (!result.draft?.length)
          setNotice(l('本批次没有待确认的记录。', 'No changes to review in this batch.'))
        onDone()
      }}
    >
      <p className={s.hint}>
        {l(
          '整理模型将分批查阅未归档的普通、精通之路及项目对话，包括相关侧边对话。仅按原对话时间记录足迹，排除草稿和管理对话。',
          'Process active chats, mastery paths, projects and their side conversations in batches. Activities keep their original dates. Unsent drafts and this conversation are excluded.'
        )}
      </p>
      <input
        aria-label={l('补录主题', 'Topic to import')}
        value={query}
        onChange={event => setQuery(event.target.value)}
        placeholder={l('按主题筛选，留空不限', 'Optional topic')}
      />
      <div className={s.row}>
        <label className="min-w-0 flex-1">
          {l('从', 'From')}
          <input
            type="date"
            value={since}
            max={until || undefined}
            onChange={event => setSince(event.target.value)}
          />
        </label>
        <label className="min-w-0 flex-1">
          {l('至', 'Through')}
          <input
            type="date"
            value={until}
            min={since || undefined}
            onChange={event => setUntil(event.target.value)}
          />
        </label>
      </div>
      <button className={s.button} disabled={!!data.draft?.length}>
        {data.has_more ? l('继续整理', 'Continue import') : l('整理一批记录', 'Import one batch')}
      </button>
      {!!data.draft?.length && (
        <small className={s.hint}>
          {l('请先处理待确认的草案。', 'Review the current draft first.')}
        </small>
      )}
      {notice && <small role="status">{notice}</small>}
    </form>
  )
}

export default function BackgroundManager({ onClose }: { onClose: () => void }) {
  const l = useForestText()
  const state = useForest()
  const { data, submit, busy } = state
  const [tab, setTab] = useState<'draft' | 'profile' | 'access'>('draft')
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState('')
  const [history, setHistory] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const messages = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  useEffect(() => {
    if (messages.current) messages.current.scrollTop = messages.current.scrollHeight
  }, [data?.conversation.length, pending])

  async function send() {
    if (!message.trim() || busy) return
    setPending(message)
    setMessage('')
    setTab('draft')
    const result = await submit({ action: 'chat', message: message.trim() })
    if (!result) setMessage(current => [message, current].filter(Boolean).join('\n'))
    setPending('')
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="background-title"
      className={s.surface + ' ' + s.dialog}
      onCancel={event => {
        event.preventDefault()
        onClose()
      }}
    >
      <header className={s.toolbar}>
        <MessagesSquare size={18} className={s.eyebrow} />
        <h2 id="background-title">{l('背景了解', 'Background interview')}</h2>
        <div className={s.hint}>
          {l(
            '管理对话仅保存在此处，不计入学习足迹。',
            'This conversation is kept separate from learning history.'
          )}
        </div>
        <div className={s.row} style={{ marginLeft: 'auto' }}>
          <button
            className={s.quiet}
            disabled={busy}
            aria-label={l('刷新', 'Refresh')}
            onClick={state.reload}
          >
            <RefreshCw size={15} />
          </button>
          <button className={s.quiet} aria-label={l('关闭', 'Close')} onClick={onClose}>
            <X size={18} />
          </button>
        </div>
      </header>
      <Feedback state={state} />
      {data && (
        <div className={s.body}>
          <section className={s.chat}>
            <div
              ref={messages}
              className={s.messages}
              role="log"
              aria-label={l('管理对话', 'Management conversation')}
            >
              {!data.conversation.length && (
                <article>
                  <h3>{l('你想先聊哪一方面？', 'Where would you like to start?')}</h3>
                  <p>
                    {l(
                      '可以从已经学过的内容、习惯的讲解方式或个人情况谈起。先聊你希望导师了解的部分，之后随时可以补充。',
                      'Tell me what you have studied, how you prefer to learn or anything you want your tutor to know. You can add more at any time.'
                    )}
                  </p>
                </article>
              )}
              {data.conversation.map((turn, index) => (
                <article key={index} data-role={turn.role}>
                  {turn.content}
                </article>
              ))}
              {pending && <article data-role="user">{pending}</article>}
            </div>
            <fieldset disabled={busy} className="min-w-0 pb-2">
              <button
                className={s.quiet}
                aria-expanded={history}
                onClick={() => setHistory(value => !value)}
              >
                <History size={14} />
                {l('补录对话', 'Import past conversations')}
              </button>
              <div hidden={!history}>
                <HistoryImport data={data} submit={submit} onDone={() => setTab('draft')} />
              </div>
            </fieldset>
            <div className={s.compose}>
              <textarea
                aria-label={l('补充背景', 'Add background')}
                rows={3}
                value={message}
                onChange={event => setMessage(event.target.value)}
                placeholder={l(
                  '例如，我已学过数学分析，希望证明中保留关键估计。',
                  'For example, I studied analysis and prefer to see key estimates in proofs.'
                )}
                onKeyDown={event => {
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing &&
                    event.keyCode !== 229
                  ) {
                    event.preventDefault()
                    void send()
                  }
                }}
              />
              <div className={s.row} style={{ justifyContent: 'space-between' }}>
                <small className={s.hint}>
                  {l('Shift + Enter 换行', 'Shift + Enter for a new line')}
                </small>
                <button className={s.primary} disabled={!message.trim() || busy} onClick={send}>
                  <ArrowUp size={14} />
                  {l('发送', 'Send')}
                </button>
              </div>
            </div>
          </section>
          <aside className={s.panel}>
            <div className={s.row}>
              {(['draft', 'profile', 'access'] as const).map((key, index) => (
                <button
                  key={key}
                  className={s.quiet}
                  aria-pressed={tab === key}
                  onClick={() => setTab(key)}
                >
                  {
                    [
                      l('修改草案', 'Draft') + ' · ' + (data.draft?.length || 0),
                      l('已存资料', 'Profile'),
                      l('授权与维护', 'Access'),
                    ][index]
                  }
                </button>
              ))}
            </div>
            <fieldset disabled={busy} className={s.stack + ' mt-4'}>
              {tab === 'draft' && <Draft data={data} submit={submit} />}
              {tab === 'profile' && (
                <>
                  {!!data.draft?.length && (
                    <p className={s.hint}>
                      {l(
                        '请先处理草案，再修改已存资料。',
                        'Review pending changes before editing your profile.'
                      )}
                    </p>
                  )}
                  <fieldset disabled={!!data.draft?.length} className={s.stack}>
                    <Profile data={data} submit={submit} />
                  </fieldset>
                </>
              )}
              {tab === 'access' && <Permissions data={data} submit={submit} />}
              {data.can_undo && !data.draft?.length && (
                <button
                  className={s.quiet}
                  onClick={() => {
                    if (window.confirm(l('撤销上一次保存的修改？', 'Undo the last saved change?')))
                      void submit({ action: 'undo' })
                  }}
                >
                  <Undo2 size={14} />
                  {l('撤销上次修改', 'Undo last change')}
                </button>
              )}
            </fieldset>
          </aside>
        </div>
      )}
    </dialog>
  )
}
