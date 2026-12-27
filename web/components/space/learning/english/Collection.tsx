import { useState } from 'react'
import { ArrowUpRight, ChevronDown, Pause, Play, Search } from 'lucide-react'
import type { Entry } from '@/lib/english'
import { date, Remove, Reply, type Study } from './common'
import css from './workspace.module.css'

const events = {
  lookup: '阅读查阅',
  remembered: '想起来了',
  unsure: '还陌生',
  used: '写作使用',
  help: '写作求助',
}

export function Recall({
  entry,
  articleId,
  pending,
  run,
  shelf,
}: Pick<Study, 'pending' | 'run' | 'shelf'> & { entry: Entry; articleId?: string }) {
  const [event, setEvent] = useState<'remembered' | 'unsure'>()
  if (shelf.course.archived || entry.paused) return null
  async function mark(action: 'remembered' | 'unsure') {
    if (await run({ action, article_id: articleId, entry_id: entry.id })) setEvent(action)
  }
  if (event)
    return (
      <p role="status" className={css.sub}>
        {event === 'remembered' ? '已记下这次回想。' : '下次会早点安排。'}
      </p>
    )
  return (
    <div className="flex gap-2">
      <button
        type="button"
        className={css.soft}
        disabled={!!pending}
        onClick={() => void mark('remembered')}
      >
        想起来了
      </button>
      <button
        type="button"
        className={css.btn}
        disabled={!!pending}
        onClick={() => void mark('unsure')}
      >
        还陌生
      </button>
    </div>
  )
}

export function EntryHistory({
  entry,
  shelf,
  openArticle,
  pending,
}: Pick<Study, 'shelf' | 'openArticle' | 'pending'> & { entry: Entry }) {
  const history = entry.history.slice().sort((a, b) => a.at - b.at)
  return (
    <ol className="ml-1 space-y-4 border-l border-[var(--border)] pl-5">
      {history.map((event, i) => {
        const available = shelf.articles.some(article => article.id === event.article_id)
        return (
          <li key={i} className="relative">
            <span className="absolute -left-[24px] top-[7px] size-[7px] rounded-full bg-[var(--ink)]" />
            <p className={css.sub}>
              {i === 0 ? '初遇 · ' : ''}
              {events[event.event]} · {date(event.at, true)}
            </p>
            {available ? (
              <button
                type="button"
                className={css.ink + ' mt-1 text-left text-[13px] hover:underline'}
                disabled={!!pending}
                onClick={() => openArticle(event.article_id)}
              >
                {event.title}
                <ArrowUpRight className="ml-1 inline" size={13} />
              </button>
            ) : (
              <p className="mt-1 text-[13px]">{event.title}</p>
            )}
            {event.sentence && (
              <p className={css.serif + ' mt-1.5 whitespace-pre-line text-[16px] leading-relaxed'}>
                {event.sentence}
              </p>
            )}
          </li>
        )
      })}
    </ol>
  )
}

export function Collection(study: Study) {
  const {
    shelf: { entries, course },
    pending,
    run,
  } = study
  const [filter, setFilter] = useState('')
  const [status, setStatus] = useState<'all' | 'active' | 'paused'>('all')
  const [current, setCurrent] = useState('')
  const search = filter.toLowerCase().trim()
  const filtered = entries.filter(
    entry =>
      (status === 'all' || entry.paused === (status === 'paused')) &&
      (!search ||
        [entry.phrase, entry.meaning].some(s => s.toLowerCase().includes(search)) ||
        entry.history.some(h => [h.sentence, h.title].some(s => s.toLowerCase().includes(search))))
  )
  return (
    <div className={css.page}>
      <div className={css.wrap}>
        <div className="mb-3 flex items-center gap-3">
          <h2 className={css.h2}>我的积累</h2>
          <span className={css.sub}>{entries.length} 条</span>
        </div>
        <p className={css.sub}>记录你在阅读和写作时查过的表达。展开一条可回看当时的上下文。</p>
        <div className="mt-6 flex items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-[var(--border)] px-3 py-2">
            <Search size={16} className={css.sub + ' shrink-0'} />
            <input
              type="search"
              className="min-w-0 flex-1 bg-transparent"
              aria-label="搜索积累"
              placeholder="搜索表达、释义、原句或标题"
              value={filter}
              onChange={e => setFilter(e.target.value)}
            />
          </div>
          <select
            className={css.btn}
            aria-label="筛选积累"
            value={status}
            onChange={e => setStatus(e.target.value as typeof status)}
          >
            <option value="all">全部</option>
            <option value="active">学习中</option>
            <option value="paused">已暂停</option>
          </select>
        </div>
        {!filtered.length && (
          <p className={css.sub + ' mt-10 text-center'}>
            {!entries.length
              ? '暂时没有积累。阅读时划选英文，再点「查阅」即可保存。'
              : '没有找到符合条件的表达。'}
          </p>
        )}
        {filtered.map(entry => {
          const expanded = current === entry.id
          return (
            <section className="border-b border-[var(--border)]" key={entry.id}>
              <button
                type="button"
                className="flex w-full items-center gap-3 py-4 text-left"
                aria-expanded={expanded}
                onClick={() => setCurrent(expanded ? '' : entry.id)}
              >
                <span className="min-w-0 flex-1">
                  <span lang="en" className={css.serif + ' block text-[21px] leading-snug'}>
                    {entry.phrase}
                  </span>
                  {!expanded && (
                    <span className={css.sub + ' mt-1 line-clamp-2'}>{entry.meaning}</span>
                  )}
                </span>
                {entry.paused && <span className={css.sub}>已暂停</span>}
                <ChevronDown size={16} className={'shrink-0 ' + (expanded ? 'rotate-180' : '')} />
              </button>
              {expanded && (
                <div className="space-y-4 pb-5">
                  <Reply>{entry.meaning}</Reply>
                  <EntryHistory {...study} entry={entry} />
                  <div className="flex flex-wrap items-center gap-2">
                    {!entry.paused && entry.next_at > 0 && (
                      <p className={css.sub + ' mr-auto'}>下次优先选材约在 {date(entry.next_at)}</p>
                    )}
                    {!course.archived && (
                      <>
                        <Recall {...study} entry={entry} />
                        <button
                          type="button"
                          disabled={!!pending}
                          className={css.btn}
                          onClick={() =>
                            void run({
                              action: entry.paused ? 'resume' : 'pause',
                              entry_id: entry.id,
                            })
                          }
                        >
                          {entry.paused ? (
                            <>
                              <Play size={14} />
                              恢复安排
                            </>
                          ) : (
                            <>
                              <Pause size={14} />
                              暂停安排
                            </>
                          )}
                        </button>
                        <Remove
                          label={'删除积累「' + entry.phrase + '」'}
                          busy={!!pending}
                          description="将移除这个表达的释义与相遇记录，保留原文和写作版本。"
                          onRemove={() => void run({ action: 'remove_term', entry_id: entry.id })}
                        />
                      </>
                    )}
                  </div>
                </div>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}
