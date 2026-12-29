'use client'

import { RefreshCw } from 'lucide-react'
import type { Forest, Submit } from './forest'
import { useForestText } from './useForest'
import s from './forest.module.css'

function dateTime(at: number) {
  return new Date(at * 1000).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

export function Maintenance({ data, submit }: { data: Forest; submit: Submit }) {
  const l = useForestText()
  const stats = data.maintenance
  if (!stats) return null
  const stale = data.activities.filter(entry => entry.stale)
  const staleDrafts = data.draft?.filter(item => item.stale).length ?? 0
  return (
    <section className={s.stack} aria-label={l('整理进度', 'Processing progress')}>
      <article className={s.box}>
        <div className={s.eyebrow}>{l('整理进度', 'Processing progress')}</div>
        <p>
          {l(
            '已处理 ' + stats.processed + ' 轮，待核对 ' + stats.queued + ' 轮。',
            stats.processed + ' turns processed, ' + stats.queued + ' awaiting review.'
          )}
        </p>
        {stats.at && (
          <p className={s.hint}>
            {dateTime(stats.at)}
            {!stats.error && (
              <span>
                {' · '}
                {l(
                  '本批查看 ' + stats.checked + ' 轮，提出 ' + stats.proposed + ' 条足迹。',
                  stats.checked + ' checked, ' + stats.proposed + ' activities proposed.'
                )}
              </span>
            )}
          </p>
        )}
        {stats.error && <p role="alert">{stats.error}</p>}
        {data.has_more && (
          <small className={s.hint}>
            {l('尚有记录待整理，可在「补录对话」继续。', 'More records are available for import.')}
          </small>
        )}
      </article>
      <h3>{l('核对足迹来源', 'Check sources')}</h3>
      <p className={s.hint}>
        {l(
          '在本机核对足迹和当前选中的回复。原文、阅读标记或可见范围变化后，导师将暂停引用相关足迹。',
          'Check selected replies locally. Tutors skip records when the source, reading marks or visibility changes.'
        )}
      </p>
      <div className={s.row}>
        <button className={s.button} onClick={() => void submit({ action: 'verify' })}>
          <RefreshCw size={14} />
          {l('核对来源', 'Check sources')}
        </button>
        {stats.verified_at && <small className={s.hint}>{dateTime(stats.verified_at)}</small>}
      </div>
      {stats.verified_at && !stale.length && !staleDrafts && (
        <p className={s.hint}>{l('上次核对未发现变化。', 'No changes at the last check.')}</p>
      )}
      {!!staleDrafts && (
        <p className={s.hint}>
          {l('请在「修改草案」移除来源已变化的条目。', 'Remove outdated entries from Draft.')}
        </p>
      )}
      {stale.map(entry => (
        <article key={entry.id} className={s.box}>
          <div className={s.eyebrow}>{entry.source}</div>
          <small>{dateTime(entry.at)}</small>
          <p>{entry.note}</p>
          <button
            className={s.quiet}
            disabled={!!data.draft?.length}
            onClick={() => {
              if (
                window.confirm(
                  l(
                    '移除旧足迹？若原对话仍可访问，可通过「补录对话」整理当前版本。',
                    'Remove this activity? You can import the current version if the source is available.'
                  )
                )
              )
                void submit({ action: 'reopen_activity', id: entry.id })
            }}
          >
            {l('移除旧足迹并允许补录', 'Remove and allow reimport')}
          </button>
        </article>
      ))}
      {!!stale.length && !!data.draft?.length && (
        <p className={s.hint}>
          {l(
            '请先处理修改草案，再移除旧足迹。',
            'Review the drafts before removing old activities.'
          )}
        </p>
      )}
    </section>
  )
}
