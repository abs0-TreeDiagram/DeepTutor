'use client'

import { ArrowUp, Check, History, MessagesSquare, Plus, RefreshCw, Undo2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import ModelSelector from '@/components/chat/home/ModelSelector'
import { useSubmitDraft } from '@/components/common/DraftTextarea'
import { useLLMOptions } from '@/hooks/useLLMOptions'
import { sameLLMSelection } from '@/lib/llm-options'
import { dateBoundary, type Entry, type Forest, type ForestSettings, type Submit } from './forest'
import { useForest, useForestText } from './useForest'
import { Feedback } from './Feedback'
import { Maintenance } from './Maintenance'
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
          '开启后，学习对话结束并空闲 90 秒时，模型会整理此后新增的记录，每次最多 36 轮。足迹经你确认才供导师参考。可通过「补录对话」整理更早的记录。',
          'After 90 seconds of inactivity, process up to 36 new exchanges. Tutors only see confirmed activities. Import older records separately.'
        )}
      </p>
      <Maintenance data={data} submit={submit} />
    </>
  )
}

function Draft({ data, submit }: SectionProps) {
  const l = useForestText()
  const [editing, setEditing] = useState<{ index: number; text: string; revision: number } | null>(
    null
  )
  const edit = editing?.revision === data.revision ? editing : null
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
  const history = data.draft.filter(change => change.kind === 'activity')
  const mixed = history.length > 0 && history.length < data.draft.length
  return (
    <>
      <p className={s.hint}>
        {l(
          '可直接编辑或移除条目。自述不计入学习足迹，移除的足迹草案将跳过整理。',
          'Edit or remove individual entries. Self-reports have no study date. Removed activities are skipped during processing.'
        )}
      </p>
      {data.draft.map((change, index) => (
        <article className={s.box} key={index}>
          <div className={s.row}>
            <div className={s.eyebrow}>
              {labels[change.action]} · {types[change.kind]}
            </div>
            {change.action !== 'delete' && (
              <button
                className={s.quiet}
                style={{ marginLeft: 'auto' }}
                disabled={!!edit}
                onClick={() =>
                  setEditing({
                    index,
                    text: change.value ?? change.detail,
                    revision: data.revision,
                  })
                }
              >
                {l('编辑', 'Edit')}
              </button>
            )}
            <button
              className={s.quiet}
              disabled={!!edit}
              aria-label={l('移除修改', 'Remove change') + ' ' + change.title}
              onClick={() => void submit({ action: 'discard', index })}
            >
              <X size={14} />
            </button>
          </div>
          <h3>{change.title}</h3>
          {change.stale && (
            <p className={s.hint}>
              {l(
                '来源已变化，请移除后重新整理。',
                'Source changed. Remove and reimport this entry.'
              )}
            </p>
          )}
          {edit?.index === index ? (
            <>
              <textarea
                rows={3}
                aria-label={l('修改草案内容', 'Edit draft text')}
                value={edit.text}
                onChange={event => setEditing({ ...edit, text: event.target.value })}
              />
              <div className={s.row}>
                <button
                  className={s.button}
                  disabled={!edit.text.trim()}
                  onClick={async () => {
                    if (await submit({ action: 'edit_draft', index, text: edit.text.trim() }))
                      setEditing(null)
                  }}
                >
                  {l('更新草案', 'Update draft')}
                </button>
                <button className={s.quiet} onClick={() => setEditing(null)}>
                  {l('取消', 'Cancel')}
                </button>
              </div>
            </>
          ) : (
            <p className="whitespace-pre-wrap">{change.detail}</p>
          )}
        </article>
      ))}
      <fieldset className={s.row} disabled={!!edit}>
        <button className={s.primary} onClick={() => void submit({ action: 'confirm' })}>
          <Check size={14} />
          {l('确认保存', 'Confirm changes')} · {data.draft.length}
        </button>
        {mixed && (
          <>
            <button
              className={s.button}
              onClick={() => void submit({ action: 'confirm', scope: 'interview' })}
            >
              {l('仅保存背景', 'Save background only')}
            </button>
            <button
              className={s.button}
              onClick={() => void submit({ action: 'confirm', scope: 'history' })}
            >
              {l('仅保存足迹', 'Save activities only')}
            </button>
          </>
        )}
        <button
          className={s.danger}
          onClick={() => {
            if (window.confirm(l('放弃全部草案？', 'Discard all changes?')))
              void submit({ action: 'discard' })
          }}
        >
          {l('放弃草案', 'Discard all')}
        </button>
      </fieldset>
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
        if (!result.maintenance?.proposed && !result.draft?.length)
          setNotice(l('本批次没有待确认的记录。', 'No changes to review in this batch.'))
        onDone()
      }}
    >
      <p className={s.hint}>
        {l(
          '每批最多 12 轮。模型可读取未归档的普通对话、持久主线、已合并话题、精通之路和课程项目及相关侧边对话，保留原学习时间。排除草稿、定时任务和管理对话。',
          'Import up to 12 exchanges at a time from active chats, the main timeline, merged topics, mastery paths, course projects and related side chats. Exclude drafts, scheduled tasks and management conversations.'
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
      <button className={s.button} disabled={(data.maintenance?.queued ?? 0) >= 120}>
        {data.has_more ? l('继续整理', 'Continue import') : l('整理一批记录', 'Import one batch')}
      </button>
      {(data.maintenance?.queued ?? 0) >= 120 && (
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
  const models = useLLMOptions()
  const selected = data?.interview_model ?? null
  const unavailable =
    selected !== null &&
    !models.loading &&
    !models.error &&
    !models.options.some(option => sameLLMSelection(option, selected))
  const [tab, setTab] = useState<'draft' | 'profile' | 'access'>('draft')
  const draft = useSubmitDraft()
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

  async function send(choice?: string) {
    const message = draft.getValue()
    const text = (choice ?? message).trim()
    if (!text || busy || unavailable) return
    setPending(text)
    if (!choice) draft.setValue('')
    setTab('draft')
    const result = await submit({ action: 'chat', message: text })
    if (!result && !choice) draft.setValue([message, draft.getValue()].filter(Boolean).join('\n'))
    setPending('')
  }

  const choices =
    data?.follow_up === 'offer'
      ? [
          l('愿意细分', 'Explore details'),
          l('只记学过', 'Just record prior study'),
          l('整个领域都熟悉', 'Familiar throughout'),
        ]
      : [
          l('可直接使用', 'Use directly'),
          l('稍作提醒', 'Brief reminder'),
          l('需要讲解', 'Explain first'),
          l('跳过这项', 'Skip this'),
        ]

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
                      '可以从学过的内容、习惯的讲解方式或个人情况谈起。你可以直接说明熟悉哪些领域，也可以通过几个使用场景细分范围，随时跳过或结束。',
                      'Share what you have studied, how you learn or anything you want your tutor to know. State what you are familiar with or explore examples. Skip or stop anytime.'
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
            {data.follow_up && !pending && (
              <fieldset className={s.row + ' pb-2'} disabled={busy}>
                {choices.map(choice => (
                  <button
                    key={choice}
                    disabled={unavailable}
                    className={s.button}
                    onClick={() => void send(choice)}
                  >
                    {choice}
                  </button>
                ))}
                <button className={s.quiet} onClick={() => void submit({ action: 'finish_scope' })}>
                  {l('先到这里', 'Stop here')}
                </button>
              </fieldset>
            )}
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
                {...draft.field}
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
              {unavailable && (
                <p role="alert" className={s.warning}>
                  {l(
                    '原模型已不可用，请重新选择。',
                    'The previous model is unavailable. Choose another model.'
                  )}
                </p>
              )}
              <div className={s.row}>
                <fieldset
                  className={s.model}
                  disabled={busy}
                  aria-label={l('背景了解模型', 'Interview model')}
                >
                  <ModelSelector
                    options={models.options}
                    activeDefault={models.activeDefault}
                    loading={models.loading}
                    error={models.error}
                    onRefresh={() => void models.refresh({ force: true })}
                    value={selected}
                    onChange={selection => {
                      if (!sameLLMSelection(selection, selected))
                        void submit({ action: 'set_interview_model', llm_selection: selection })
                    }}
                    helperText={l('仅用于背景了解对话', 'Only for this background interview')}
                    allowSystemDefault
                    placement="dialog"
                    pinned
                    compact
                  />
                </fieldset>
                <small className={s.hint}>
                  {l('Shift + Enter 换行', 'Shift + Enter for a new line')}
                </small>
                <button
                  className={s.primary}
                  disabled={!draft.hasText || busy || unavailable}
                  onClick={() => void send()}
                >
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
