'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, ArrowUp, Files, FlaskConical, Loader2, RefreshCw, X } from 'lucide-react'
import ModelSelector from '@/components/chat/home/ModelSelector'
import { CourseCompanionSelect } from '@/components/chat/home/CompanionChoices'
import MarkdownRenderer from '@/components/common/MarkdownRenderer'
import type { LLMSelection } from '@/features/chat/model/protocol'
import { useLLMOptions } from '@/hooks/useLLMOptions'
import { masteryTopicRoute } from '@/lib/learning-routes'
import {
  courseProject,
  type ProjectAction,
  type ProjectState,
  type ProjectVersion,
} from '@/lib/mastery-projects'
import { ProjectFiles } from './ProjectFiles'
import { ProjectHistory } from './ProjectHistory'

type Attachment = { id: string; grade: boolean }

export function ProjectWorkspace({
  pathId,
  kpId,
  selection = null,
}: {
  pathId: string
  kpId: string
  selection?: LLMSelection | null
}) {
  const { i18n } = useTranslation()
  const zh = !!i18n?.language?.startsWith('zh')
  const tr = (cn: string, en: string) => (zh ? cn : en)
  const client = useMemo(() => courseProject(pathId, kpId), [pathId, kpId])
  const [state, setState] = useState<ProjectState>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [panel, setPanel] = useState<'files' | 'history'>('files')
  const [drawer, setDrawer] = useState(false)
  const [attachment, setAttachment] = useState<Attachment>()
  const [mainIds, setMainIds] = useState<string[]>([])
  const [text, setText] = useState('')
  const [pending, setPending] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const conversation = useRef<HTMLDivElement>(null)
  const [llm, setLlm] = useState(selection)
  const { options, activeDefault, loading, error: modelError, refresh } = useLLMOptions()

  const apply = useCallback((next: ProjectState) => {
    setState(next)
    setAttachment(prev => {
      const item = next.versions.find(v => v.id === prev?.id)
      return item && (!prev?.grade || item.score == null) ? prev : undefined
    })
  }, [])

  const reload = useCallback(
    async (signal?: AbortSignal) => {
      setError('')
      setBusy(true)
      try {
        const next = await client.get(signal)
        if (!signal?.aborted) apply(next)
      } catch (reason) {
        if (!signal?.aborted) setError(String(reason))
      } finally {
        if (!signal?.aborted) setBusy(false)
      }
    },
    [client, apply]
  )

  useEffect(() => {
    const controller = new AbortController()
    void reload(controller.signal)
    return () => controller.abort()
  }, [reload])

  useEffect(() => {
    const node = conversation.current
    if (node) node.scrollTop = node.scrollHeight
  }, [state?.messages.length, pending])

  const readOnly = state?.removed || state?.archived
  const attached = state?.versions.find(v => v.id === attachment?.id)
  const grade = !!attachment?.grade && !!attached

  async function transact(operation: () => Promise<ProjectState>) {
    if (busy || readOnly) return false
    setBusy(true)
    setError('')
    try {
      apply(await operation())
      return true
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function send() {
    if (!state || state.closed || readOnly || busy || (!grade && !text.trim())) return
    const request: ProjectAction = {
      action: grade ? 'grade' : 'chat',
      message: text.trim(),
      version_id: attached?.id,
      main_ids: mainIds,
      llm_selection: llm ?? undefined,
    }
    setPending(text.trim() || tr('请评阅此版本。', 'Please grade this version.'))
    setText('')
    const done = await transact(() => client.update(state.revision, request))
    setPending('')
    if (done) {
      setAttachment(undefined)
      setMainIds([])
    } else {
      setText(text)
    }
    requestAnimationFrame(() => input.current?.focus())
  }

  function attach(version: ProjectVersion, grade: boolean) {
    setAttachment({ id: version.id, grade })
    setDrawer(false)
    input.current?.focus()
  }

  const back = (
    <a
      className="inline-flex shrink-0 items-center gap-1 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
      href={masteryTopicRoute(pathId)}
    >
      <ArrowLeft className="size-4" />
      {tr('课程总览', 'Course')}
    </a>
  )
  const retry = (
    <button
      type="button"
      disabled={busy}
      onClick={() => void reload()}
      className="inline-flex shrink-0 items-center gap-1 rounded-lg p-1.5 text-xs hover:bg-[var(--accent)]"
      aria-label={tr('刷新项目', 'Refresh project')}
    >
      <RefreshCw className="size-3.5" />
    </button>
  )
  const alert = error && (
    <div
      role="alert"
      className="flex items-center justify-between gap-2 border-b border-red-500/20 bg-red-500/5 px-4 py-2 text-sm text-red-600 dark:text-red-300"
    >
      <span className="break-words">{error}</span>
      <button
        type="button"
        disabled={busy}
        className="shrink-0 underline"
        onClick={() => void reload()}
      >
        {tr('刷新项目', 'Reload')}
      </button>
    </div>
  )
  if (!state)
    return (
      <div className="flex h-full w-full flex-col gap-4 p-6">
        {back}
        {alert || <Loader2 className="m-auto size-5 animate-spin" />}
      </div>
    )

  return (
    <div className="relative flex h-full min-h-0 w-full min-w-0 flex-col bg-[var(--background)] text-[var(--foreground)]">
      <header className="flex shrink-0 items-center gap-3 border-b border-[var(--border)] px-4 py-3 sm:px-6">
        {back}
        <div className="min-w-0 flex-1 border-l border-[var(--border)] pl-3">
          <h1 className="truncate text-sm font-semibold" title={state.name}>
            {state.name}
          </h1>
          <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
            {tr('选做项目', 'Optional project')} ·{' '}
            {state.reviewable ? tr('可安排复习', 'Review available') : tr('无需复习', 'No review')}
            {state.closed && tr(' · 已收尾', ' · Closed')}
          </p>
        </div>
        {busy ? <Loader2 className="size-4 animate-spin" /> : retry}
        {!readOnly && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void transact(() =>
                client.update(state.revision, { action: state.closed ? 'reopen' : 'close' })
              )
            }
            className="shrink-0 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs hover:bg-[var(--accent)]"
          >
            {state.closed ? tr('重开项目', 'Reopen project') : tr('收尾', 'Close project')}
          </button>
        )}
        <button
          type="button"
          aria-label={tr('打开项目资料', 'Open project materials')}
          onClick={() => setDrawer(true)}
          className="p-1 lg:hidden"
        >
          <Files className="size-4" />
        </button>
      </header>
      {alert}
      <div className="relative flex min-h-0 flex-1">
        <section className="flex min-w-0 flex-1 flex-col">
          <div ref={conversation} className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto max-w-3xl space-y-6 px-5 py-6">
              <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--muted)]/40 p-4">
                <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--primary)]">
                  <FlaskConical className="size-4" />
                  {tr('研究问题', 'Research question')}
                </h2>
                <MarkdownRenderer
                  content={state.question || state.name}
                  allowHtml={false}
                  enableImages={false}
                  enableMermaid={false}
                />
                {!state.messages.length && (
                  <p className="text-xs leading-5 text-[var(--muted-foreground)]">
                    {tr(
                      '可以从一个想法或疑问开始。项目对话单独保存，不会打断主线学习。',
                      'Start with an idea or question. This conversation is separate from your main lesson.'
                    )}
                  </p>
                )}
                {state.summary && (
                  <details>
                    <summary className="cursor-pointer text-xs font-medium text-[var(--primary)]">
                      {tr(
                        '与主线共享的结论与未决问题',
                        'Conclusions and open questions shared with the main chat'
                      )}
                    </summary>
                    <MarkdownRenderer
                      content={state.summary}
                      allowHtml={false}
                      enableImages={false}
                      enableMermaid={false}
                      variant="compact"
                    />
                  </details>
                )}
              </div>
              {state.messages.map((post, i) => (
                <article
                  key={i}
                  className={
                    post.role === 'user'
                      ? 'ml-auto w-fit max-w-[90%] rounded-2xl bg-[var(--muted)] px-4 py-2.5'
                      : 'min-w-0'
                  }
                >
                  {(post.version_id || post.action === 'grade') && (
                    <p className="mb-1.5 break-words text-xs font-medium text-[var(--primary)]">
                      {post.action === 'grade'
                        ? tr('提交评分', 'Grading')
                        : tr('讨论', 'Discussion')}
                      {post.version_id &&
                        ' · ' +
                          (state.versions.find(v => v.id === post.version_id)?.name ??
                            tr('版本已删除', 'Version deleted'))}
                    </p>
                  )}
                  <MarkdownRenderer
                    content={post.content}
                    allowHtml={false}
                    enableImages={false}
                    enableMermaid={false}
                  />
                </article>
              ))}
              {pending && (
                <>
                  <p className="ml-auto w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-2xl bg-[var(--muted)] px-4 py-2.5">
                    {pending}
                  </p>
                  <p
                    role="status"
                    className="flex items-center gap-2 text-sm text-[var(--muted-foreground)]"
                  >
                    <Loader2 className="size-4 animate-spin" />
                    {grade ? tr('导师正在评阅', 'Grading…') : tr('导师正在回复', 'Replying…')}
                  </p>
                </>
              )}
            </div>
          </div>
          {readOnly || state.closed ? (
            <p className="px-5 py-4 text-center text-sm text-[var(--muted-foreground)]">
              {state.removed
                ? tr(
                    '项目已移出大纲，仍可查看对话和下载成果。',
                    'Removed from the outline. Messages and files are still available.'
                  )
                : state.archived
                  ? tr('课程已归档，仅供查阅。', 'Archived course. Read only.')
                  : tr(
                      '项目已收尾，复习设置保持不变。重开后可继续讨论。',
                      'Project closed. Review settings are unchanged. Reopen to continue.'
                    )}
            </p>
          ) : (
            <div className="mx-auto w-full max-w-3xl p-3 sm:px-5 sm:pb-5">
              <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-3 shadow-sm focus-within:border-[var(--ring)]">
                {(attached || mainIds.length > 0) && (
                  <div className="mb-2 flex flex-wrap gap-2 text-xs">
                    {attached && (
                      <button
                        type="button"
                        className="inline-flex max-w-full items-center gap-2 rounded-lg bg-[var(--primary)]/10 px-2 py-1 text-[var(--primary)]"
                        disabled={busy}
                        onClick={() => setAttachment(undefined)}
                      >
                        <span className="truncate">
                          {grade ? tr('提交评分', 'Grade') : tr('仅讨论', 'Discussion only')} ·{' '}
                          {attached.name}
                        </span>
                        <X className="size-3.5 shrink-0" />
                      </button>
                    )}
                    {mainIds.length > 0 && (
                      <button
                        type="button"
                        className="inline-flex items-center gap-2 rounded-lg bg-[var(--muted)] px-2 py-1"
                        disabled={busy}
                        onClick={() => setMainIds([])}
                      >
                        {tr('主对话', 'Main chat')} · {mainIds.length}
                        <X className="size-3.5" />
                      </button>
                    )}
                  </div>
                )}
                <textarea
                  ref={input}
                  rows={3}
                  maxLength={16000}
                  value={text}
                  readOnly={busy}
                  aria-label={tr('项目消息', 'Project message')}
                  placeholder={
                    grade
                      ? tr('可说明希望导师重点评阅的部分。', 'Optional grading instructions')
                      : tr(
                          '与导师讨论，按 Shift + Enter 换行',
                          'Discuss with the tutor. Shift + Enter adds a line.'
                        )
                  }
                  onChange={event => setText(event.target.value)}
                  onKeyDown={event => {
                    if (
                      event.key === 'Enter' &&
                      !event.shiftKey &&
                      !grade &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault()
                      void send()
                    }
                  }}
                  className="block min-h-16 w-full resize-none bg-transparent px-1 text-sm leading-6 outline-none"
                />
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <ModelSelector
                    options={options}
                    activeDefault={activeDefault}
                    value={llm}
                    loading={loading}
                    error={modelError}
                    onChange={setLlm}
                    onRefresh={() => void refresh({ force: true })}
                    allowSystemDefault
                    pinned
                    placement="dialog"
                  />
                  <CourseCompanionSelect
                    disabled={busy}
                    value={state.companion ?? ''}
                    onChange={companion => void transact(() =>
                      client.update(state.revision, { action: 'companion', companion })
                    )}
                  />
                  <button
                    type="button"
                    disabled={busy || (!grade && !text.trim())}
                    onClick={() => void send()}
                    className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-xl bg-[var(--primary)] px-3 py-2 text-xs font-medium text-[var(--primary-foreground)] disabled:opacity-45"
                  >
                    {grade ? tr('确认提交评分', 'Submit for grading') : tr('发送', 'Send')}
                    <ArrowUp className="size-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
        {drawer && (
          <button
            type="button"
            aria-label={tr('关闭项目资料', 'Close materials')}
            onClick={() => setDrawer(false)}
            className="absolute inset-0 z-10 bg-[var(--overlay)] lg:hidden"
          />
        )}
        <aside
          className={
            (drawer ? 'absolute inset-y-0 right-0 z-20 flex' : 'hidden') +
            ' w-[340px] max-w-[90%] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--card)] lg:static lg:flex'
          }
        >
          <div className="flex shrink-0 gap-2 border-b border-[var(--border)] px-4 py-3">
            {(['files', 'history'] as const).map(item => (
              <button
                type="button"
                key={item}
                aria-pressed={panel === item}
                onClick={() => setPanel(item)}
                className="rounded-lg px-2.5 py-1.5 text-sm text-[var(--muted-foreground)] aria-pressed:bg-[var(--primary)]/10 aria-pressed:text-[var(--primary)]"
              >
                {item === 'files'
                  ? tr('成果', 'Versions') + ' · ' + state.versions.length
                  : tr('主对话原文', 'Main chat')}
              </button>
            ))}
            <button
              type="button"
              aria-label={tr('收起', 'Collapse')}
              className="ml-auto p-1 lg:hidden"
              onClick={() => setDrawer(false)}
            >
              <X className="size-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4" hidden={panel !== 'files'}>
            <ProjectFiles
              state={state}
              busy={busy}
              onAttach={attach}
              onUpdate={action => void transact(() => client.update(state.revision, action))}
              onUpload={(name, files) => transact(() => client.upload(state.revision, name, files))}
              onDownload={(version, i) =>
                void client.download(version, i).catch(e => setError(String(e)))
              }
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4" hidden={panel !== 'history'}>
            <ProjectHistory
              client={client}
              open={panel === 'history'}
              selected={mainIds}
              onSelect={setMainIds}
              disabled={busy || !!readOnly || state.closed}
            />
          </div>
        </aside>
      </div>
    </div>
  )
}
