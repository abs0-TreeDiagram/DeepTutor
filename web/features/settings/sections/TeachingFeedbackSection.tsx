'use client'

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SettingsPageHeader } from '@/components/settings/shared'
import { feedbackRequest, type Rating } from '@/lib/teaching-feedback'

interface Sample {
  id: number
  session: string
  message: string
  rating: Rating
  quote: string
  reason: string
  created: number
  report: number | null
}
interface Context {
  question: string
  course: string
  stage: string
  points: string[]
  model: string
  prompt: string
}
interface Detail extends Sample {
  snapshot: Context & { reply: string; prior: { role: string; text: string }[] }
}
interface Overview {
  enabled: boolean
  can_review: boolean
  running: boolean
  pending: number
  total: number
  report_total: number
  records: (Sample & Context)[]
  reports: { id: number; created: number; summary: string; evidence: number[] }[]
  error: string
}

const button =
  'rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-[var(--muted)] disabled:opacity-50'
const muted = 'text-xs leading-5 text-[var(--muted-foreground)]'
const box = 'space-y-3 rounded-xl border border-[var(--border)] bg-[var(--card)] p-4'
const text = 'whitespace-pre-wrap break-words text-sm leading-relaxed'
const date = (seconds: number) => new Date(seconds * 1000).toLocaleString()

function Pager({
  offset,
  size,
  total,
  go,
}: {
  offset: number
  size: number
  total: number
  go: (n: number) => void
}) {
  const { t } = useTranslation()
  if (total <= size && !offset) return null
  return (
    <div className="flex items-center justify-end gap-2">
      <button type="button" className={button} disabled={!offset} onClick={() => go(offset - size)}>
        {t('Previous')}
      </button>
      <span className={muted}>
        {offset / size + 1} / {Math.ceil(total / size)}
      </span>
      <button
        type="button"
        className={button}
        disabled={offset + size >= total}
        onClick={() => go(offset + size)}
      >
        {t('Next')}
      </button>
    </div>
  )
}

export default function TeachingFeedbackSection() {
  const { t, i18n } = useTranslation()
  const l = (zh: string, en: string) => (i18n.language.startsWith('zh') ? zh : en)
  const [data, setData] = useState<Overview>()
  const [sample, setSample] = useState<Detail>()
  const [offset, setOffset] = useState(0)
  const [reportOffset, setReportOffset] = useState(0)
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const editor = useRef<HTMLFormElement>(null)
  const reload = () => setRefresh(n => n + 1)
  useEffect(() => {
    let active = true
    let timer: number | undefined
    async function read() {
      try {
        const next = await feedbackRequest<Overview>(
          '?offset=' + offset + '&report_offset=' + reportOffset
        )
        if (!active) return
        if (offset && !next.records.length) setOffset(0)
        if (reportOffset && !next.reports.length) setReportOffset(0)
        setData(next)
        setFailed(false)
        if (next.running) timer = window.setTimeout(read, 2500)
      } catch {
        if (active) setFailed(true)
      }
    }
    void read()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [offset, reportOffset, refresh])

  useEffect(() => {
    editor.current?.scrollIntoView?.({ block: 'nearest' })
  }, [sample])

  async function act(suffix: string, method: string, body?: object) {
    setBusy(true)
    try {
      if (method === 'GET') {
        setSample(await feedbackRequest<Detail>(suffix))
      } else {
        await feedbackRequest(suffix, method, body)
        if (method === 'DELETE' || method === 'PATCH') setSample(undefined)
        if (method === 'POST') setReportOffset(0)
        reload()
      }
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const open = (id: number) => void act('/' + id, 'GET')
  const label = (rating: Rating) => (rating === 'good' ? t('feedback.good') : t('feedback.bad'))
  return (
    <div className="min-w-0 space-y-5">
      <SettingsPageHeader
        title={t('Teaching feedback')}
        description={l(
          '在导师回复中拖选文字后，选择「讲得好」或「不喜欢」。反馈会单独保存选段和当时的对话内容，删除原会话后仍可在这里查看或撤销。',
          'Select a passage in a tutor reply and choose Well explained or Dislike. Feedback keeps its own copy of the passage and context until withdrawn here.'
        )}
      />
      {failed && (
        <div role="alert" className="flex items-center gap-3">
          {l('操作未完成，请重试。', 'Could not complete this action.')}
          <button type="button" className={button} onClick={reload}>
            {t('Refresh')}
          </button>
        </div>
      )}
      {!data && !failed && <p>{t('Loading...')}</p>}
      {data && (
        <fieldset disabled={busy} className="min-w-0 space-y-6">
          {data.can_review && (
            <section className={box}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={data.enabled}
                    onChange={event =>
                      void act('/schedule', 'PUT', { enabled: event.target.checked })
                    }
                  />
                  {l('每晚 23:30 分析新反馈', 'Review new feedback nightly at 23:30')}
                </label>
                <button
                  type="button"
                  className={button}
                  disabled={!data.pending || data.running}
                  onClick={() => void act('/review', 'POST')}
                >
                  {data.running ? l('分析中…', 'Analyzing…') : l('立即分析', 'Review now')} ·{' '}
                  {data.pending}
                </button>
              </div>
              <p className={muted}>
                {l(
                  '分析时，本机 Codex 会将待分析的选段、理由、相关上下文及少量过往样本交给模型，仅生成建议，不修改提示词。每批最多处理 12 条新反馈。按服务器当地时间运行，停服错过时会补做。',
                  'Local Codex sends up to 12 new excerpts, reasons, nearby messages and a few earlier examples per batch to the model. It only suggests changes. Missed nightly reviews resume when the server restarts, using server time.'
                )}
              </p>
              {data.error && (
                <p role="alert" className="text-sm text-[var(--destructive)]">
                  {data.error}
                </p>
              )}
            </section>
          )}
          {sample && (
            <form
              key={sample.id}
              ref={editor}
              className={box}
              onSubmit={event => {
                event.preventDefault()
                const fields = new FormData(event.currentTarget)
                void act('/' + sample.id, 'PATCH', {
                  rating: fields.get('rating'),
                  reason: fields.get('reason'),
                })
              }}
            >
              <div className="flex items-center justify-between">
                <h2 className="font-medium">
                  {t('Teaching feedback')} #{sample.id}
                </h2>
                <button type="button" className={button} onClick={() => setSample(undefined)}>
                  {t('Close')}
                </button>
              </div>
              <p className={text}>{sample.quote}</p>
              <details className={muted}>
                <summary className="cursor-pointer">
                  {l('查看原文及上下文', 'View original context')}
                </summary>
                <p className="break-all">
                  {sample.session} / {sample.message} · {sample.snapshot.model}{' '}
                  {sample.snapshot.prompt}
                </p>
                {[
                  ...sample.snapshot.prior,
                  { role: 'user', text: sample.snapshot.question },
                  { role: 'assistant', text: sample.snapshot.reply },
                ].map((m, i) => (
                  <p key={i} className={text + ' mt-3'}>
                    <b>{m.role === 'user' ? l('提问', 'Question') : l('导师', 'Tutor')}</b>
                    {'\n'}
                    {m.text}
                  </p>
                ))}
              </details>
              <div className="flex gap-4 text-sm">
                {(['good', 'bad'] as const).map(v => (
                  <label key={v} className="inline-flex items-center gap-1">
                    <input
                      type="radio"
                      name="rating"
                      value={v}
                      defaultChecked={sample.rating === v}
                    />
                    {label(v)}
                  </label>
                ))}
              </div>
              <textarea
                name="reason"
                maxLength={2000}
                aria-label={t('feedback.reason')}
                placeholder={t('feedback.reason')}
                defaultValue={sample.reason}
                rows={3}
                className="w-full rounded-lg border bg-[var(--background)] p-2 text-sm"
              />
              <p className={muted}>
                {l(
                  '修改或撤销后，依赖这条反馈的报告将失效，相关样本会重新分析。',
                  'Changes invalidate dependent reports and queue the remaining samples for review.'
                )}
              </p>
              <div className="flex justify-between">
                <button
                  type="button"
                  className={button + ' text-[var(--destructive)]'}
                  onClick={() => {
                    if (
                      window.confirm(
                        l(
                          '撤销这条反馈并删除已存的选段及上下文？',
                          'Withdraw this feedback and delete its saved context?'
                        )
                      )
                    )
                      void act('/' + sample.id, 'DELETE')
                  }}
                >
                  {l('撤销反馈', 'Withdraw feedback')}
                </button>
                <button type="submit" className={button}>
                  {t('Save')}
                </button>
              </div>
            </form>
          )}
          {data.report_total > 0 && (
            <section className="space-y-3">
              <h2 className="font-medium">
                {l('分析报告', 'Review reports')} · {data.report_total}
              </h2>
              {data.reports.map(report => (
                <details key={report.id} className={box}>
                  <summary className="cursor-pointer text-sm">
                    #{report.id} · {date(report.created)}
                  </summary>
                  <p className={text}>{report.summary}</p>
                  <div className="flex flex-wrap items-center gap-1">
                    <span className={muted}>{l('参考反馈', 'Evidence')}</span>
                    {report.evidence.map(id => (
                      <button type="button" key={id} className={button} onClick={() => open(id)}>
                        #{id}
                      </button>
                    ))}
                  </div>
                </details>
              ))}
              <Pager
                offset={reportOffset}
                size={5}
                total={data.report_total}
                go={setReportOffset}
              />
            </section>
          )}
          <section className="space-y-3">
            <h2 className="font-medium">
              {l('反馈记录', 'Saved feedback')} · {data.total}
            </h2>
            {!data.total && <p className={muted}>{l('暂无反馈。', 'No feedback yet.')}</p>}
            {data.records.map(row => (
              <article key={row.id} className={box}>
                <div className="flex flex-wrap items-center gap-2">
                  <b className="text-sm">
                    #{row.id} · {label(row.rating)}
                  </b>
                  <span className={muted}>
                    {date(row.created)} ·{' '}
                    {row.report ? l('报告', 'Report') + ' #' + row.report : l('待分析', 'Pending')}
                  </span>
                  <button
                    type="button"
                    className={button + ' ml-auto'}
                    onClick={() => open(row.id)}
                  >
                    {l('查看与编辑', 'View and edit')}
                  </button>
                </div>
                <p className={muted + ' line-clamp-2 break-words'}>{row.question}</p>
                <blockquote className={text + ' line-clamp-5 border-l-2 pl-3'}>
                  {row.quote}
                </blockquote>
                {row.reason && <p className={text}>{row.reason}</p>}
                <p className={muted + ' break-words'}>
                  {[row.course, ...row.points, row.stage, row.model, row.prompt]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </article>
            ))}
            <Pager offset={offset} size={20} total={data.total} go={setOffset} />
          </section>
        </fieldset>
      )}
    </div>
  )
}
