import { useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  ChevronRight,
  FileSearch,
  Loader2,
  Search,
  Sparkles,
} from 'lucide-react'
import type { Article, Result } from '@/lib/english'
import { kindLabels, date, Remove, type Study } from './common'
import { Sources } from './Sources'
import css from './workspace.module.css'

function Byline({ article }: { article: Article }) {
  let host = ''
  try {
    host = new URL(article.url).hostname.replace(/^www\./, '')
  } catch {}
  return (
    <span className={css.sub + ' flex flex-wrap items-center gap-x-2'}>
      {kindLabels[article.kind]}
      {host && ' · ' + host} · {article.word_count.toLocaleString()} 词 · {date(article.created_at)}
    </span>
  )
}

export function Library({
  shelf: { articles, course },
  openArticle,
  run,
  pending,
  show,
}: Study & { show: (result: Result) => void }) {
  const [sources, setSources] = useState(false)
  const [compose, setCompose] = useState(false)
  const [topic, setTopic] = useState('')
  const [filter, setFilter] = useState('')
  const [lead, ...rest] = articles
  const search = filter.toLowerCase().trim()
  const list = search
    ? articles.filter(article =>
        [article.title, article.url, article.note].some(v => v.toLowerCase().includes(search))
      )
    : rest
  const busy = !!pending
  function remove(article: Article) {
    return (
      !course.archived && (
        <Remove
          label={'删除文章「' + article.title + '」'}
          busy={busy}
          description="将删除这篇文章和对应的讨论。此操作无法撤销。"
          onRemove={() => void run({ action: 'remove_article', article_id: article.id })}
        />
      )
    )
  }
  return (
    <div className={css.page}>
      <div className={css.wrap}>
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <h2 className={css.h2}>选一篇感兴趣的文章</h2>
          {!course.archived && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={css.btn}
                disabled={busy}
                aria-expanded={compose}
                onClick={() => setCompose(!compose)}
              >
                <Sparkles size={15} />
                生成新文章
              </button>
              <button
                type="button"
                className={css.primary}
                disabled={busy}
                onClick={() => setSources(true)}
              >
                <FileSearch size={16} />
                找文章或导入
              </button>
            </div>
          )}
        </div>
        {compose && !course.archived && (
          <form
            className={css.panel + ' mb-6'}
            onSubmit={async e => {
              e.preventDefault()
              const result = await run({ action: 'generate', topic: topic.trim() })
              if (result) show(result)
            }}
          >
            <label className="mb-3 block font-medium">
              想读点什么？
              <input
                aria-label="文章主题"
                placeholder="可选，留空时根据学习兴趣选题"
                className={css.field + ' mt-2 font-normal'}
                value={topic}
                maxLength={4000}
                disabled={busy}
                onChange={e => setTopic(e.target.value)}
              />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className={css.sub}>
                导师会创作一篇英文读物。查找真题或期刊原文请用「找文章或导入」。
              </p>
              <button className={css.primary} disabled={busy}>
                {pending === 'generate' ? (
                  <>
                    <Loader2 className="animate-spin" size={14} />
                    正在创作
                  </>
                ) : (
                  '开始创作'
                )}
              </button>
            </div>
          </form>
        )}
        {lead ? (
          <>
            {!search && (
              <div className={css.lead}>
                <div className="mb-5 flex items-center justify-between">
                  <p className={css.ink + ' flex items-center gap-2 text-xs font-semibold'}>
                    <BookOpen size={16} />
                    推荐阅读
                  </p>
                  {remove(lead)}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  className="block w-full text-left"
                  onClick={() => openArticle(lead.id)}
                >
                  <span
                    lang="en"
                    className={
                      css.serif +
                      ' mb-3 block max-w-[38ch] text-[clamp(25px,3.4cqi,37px)] leading-[1.18] tracking-tight'
                    }
                  >
                    {lead.title}
                  </span>
                  <Byline article={lead} />
                  <span
                    className={
                      css.ink + ' mt-6 inline-flex items-center gap-2 text-[13px] font-semibold'
                    }
                  >
                    开始阅读
                    <ArrowRight size={15} />
                  </span>
                </button>
              </div>
            )}
            {(rest.length > 0 || search) && (
              <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
                <h3 className="font-medium">
                  {search ? '搜索结果' : '书架'}
                  <span className={css.sub + ' ml-2'}>
                    {search ? list.length : articles.length} 篇
                  </span>
                </h3>
                <label className="inline-flex max-w-full items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-1.5">
                  <Search size={14} className={css.sub} />
                  <input
                    aria-label="搜索文章"
                    type="search"
                    placeholder="搜索标题或来源"
                    value={filter}
                    onChange={e => setFilter(e.target.value)}
                    className="min-w-0 bg-transparent text-[13px]"
                  />
                </label>
              </div>
            )}
            {list.map(article => (
              <div className={css.row} key={article.id}>
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-3 text-left hover:text-[var(--ink)]"
                  onClick={() => openArticle(article.id)}
                  disabled={busy}
                >
                  <span className="min-w-0 flex-1">
                    <span
                      lang="en"
                      className={css.serif + ' mb-1.5 block text-[21px] leading-snug'}
                    >
                      {article.title}
                    </span>
                    <Byline article={article} />
                  </span>
                  <ChevronRight className={css.sub + ' shrink-0'} size={17} />
                </button>
                {remove(article)}
              </div>
            ))}
            {search && !list.length && <p className={css.sub + ' py-5'}>没有找到相关文章。</p>}
          </>
        ) : (
          <div className={css.lead}>
            <BookOpen size={28} className={css.ink} />
            <p className="mt-4 text-base font-semibold">
              {course.archived ? '这门课没有保存文章。' : '从一篇感兴趣的原文开始。'}
            </p>
            {!course.archived && (
              <p className={css.sub + ' mt-2'}>
                可以在线查找北京、上海的试题，也可以粘贴文章，或让导师按兴趣创作。
              </p>
            )}
          </div>
        )}
        {sources && (
          <Sources
            course={course}
            onImported={result => {
              setSources(false)
              show(result)
            }}
            onClose={() => setSources(false)}
          />
        )}
      </div>
    </div>
  )
}
