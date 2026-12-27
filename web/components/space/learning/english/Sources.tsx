import { useRef, useState } from 'react'
import { Loader2, Search } from 'lucide-react'
import { act, englishRequest, type Course, type Scope, type Result } from '@/lib/english'
import { Modal, SourceLink } from './common'
import css from './workspace.module.css'

type Hit = { title: string; snippet: string; url: string }
type Source = {
  title: string
  text: string
  url: string
  proof_id: string
  paper: string
  note: string
}
type Proof = {
  excerpt: string
  corrected: string
  proof_id: string
  note: string
  edits: { before: string; after: string; reason: string }[]
}
const scopes: Record<Scope, string> = {
  beijing: '北京高考与模拟题',
  shanghai: '上海高考与模拟题',
  culture: '中国文化',
  science: '科学与期刊',
  general: '综合阅读',
}
const blank: Source = { title: '', text: '', url: '', proof_id: '', paper: '', note: '' }
// These are links, not bundled papers. Recheck the fetched page even for these examples.
const examples: Partial<Record<Scope, Hit[]>> = {
  beijing: [
    {
      title: '2025 北京高考英语',
      snippet: '网络整理版，请核对试卷',
      url: 'https://www.woaigaokao.com/yingyu/894.html',
    },
    {
      title: '2025 北京海淀高三一模英语',
      snippet: '试题及答案 · PDF',
      url: 'https://cdn.xschu.com/zixunzhan/17442671544972025北京海淀高三一模英语答案.pdf',
    },
  ],
  shanghai: [
    {
      title: '2025 上海高考英语',
      snippet: '网络整理版，请核对试卷',
      url: 'https://www.woaigaokao.com/yingyu/8026.html',
    },
  ],
  culture: [
    {
      title: 'Chinese traditional architectural craftsmanship for timber-framed structures',
      snippet: 'UNESCO · 中国传统木结构建筑营造技艺',
      url: 'https://ich.unesco.org/en/RL/chinese-traditional-architectural-craftsmanship-for-timber-framed-structures-00223',
    },
  ],
}

export function Sources({
  course,
  onImported,
  onClose,
}: {
  course: Course
  onImported: (result: Result) => void
  onClose: () => void
}) {
  const [tab, setTab] = useState('在线选文')
  const [scope, setScope] = useState<Scope>('beijing')
  const [query, setQuery] = useState('')
  const [url, setUrl] = useState('')
  const [hits, setHits] = useState<Hit[]>()
  const [original, setOriginal] = useState<Source>()
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [target, setTarget] = useState('')
  const [proof, setProof] = useState<Proof>()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const area = useRef<HTMLTextAreaElement>(null)
  const path = '/' + course.id
  async function perform(label: string, fn: () => Promise<void>) {
    setError('')
    setBusy(label)
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作未完成，请重试。')
    } finally {
      setBusy('')
    }
  }
  function load(src: Source) {
    setOriginal(src)
    setTitle(src.title)
    setText(src.text)
    setTarget('')
    setProof(undefined)
    setError('')
  }
  function fetchPage(link: string, hit?: Hit) {
    return perform('正在提取正文', async () => {
      const result = await englishRequest<Source>(path + '/fetch', {
        scope: hit ? scope : 'general',
        title: hit?.title,
        url: link,
      })
      const example = examples[scope]?.some(item => item.url === link)
      load({ ...result, title: (example && hit?.title) || result.title || hit?.title || '' })
    })
  }
  function chooseSelected() {
    const el = area.current
    if (!el || el.selectionStart === el.selectionEnd) {
      setError('请先在正文中选中一段文字。')
      return
    }
    const selected = text.slice(el.selectionStart, el.selectionEnd)
    if (!original?.text && original) setOriginal({ ...original, text })
    setText(selected)
    setProof(undefined)
    setError('')
  }
  return (
    <Modal
      title={original ? '确认阅读正文' : '找文章或导入'}
      close={onClose}
      busy={busy === '正在加入书架'}
    >
      <fieldset className="flex min-w-0 flex-col gap-3" disabled={!!busy}>
        {!original ? (
          <>
            <div className={css.tabs}>
              {['在线选文', '输入网址', '粘贴正文'].map(label => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={tab === label}
                  className="flex-1"
                  onClick={() => {
                    setError('')
                    if (label === '粘贴正文') load(blank)
                    else setTab(label)
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {tab === '在线选文' ? (
              <>
                <form
                  className="grid gap-3"
                  onSubmit={e => {
                    e.preventDefault()
                    void perform('正在搜索', async () =>
                      setHits(await englishRequest<Hit[]>(path + '/search', { scope, query }))
                    )
                  }}
                >
                  <select
                    className={css.field}
                    aria-label="选文范围"
                    value={scope}
                    onChange={e => {
                      setHits(undefined)
                      setScope(e.target.value as Scope)
                    }}
                  >
                    {Object.entries(scopes).map(([key, name]) => (
                      <option key={key} value={key}>
                        {name}
                      </option>
                    ))}
                  </select>
                  {(scope === 'beijing' || scope === 'shanghai') && (
                    <p className={css.sub}>
                      只筛选 2024 年 7 月起的试卷。请结合来源核对卷别和时间。
                    </p>
                  )}
                  <div className="flex gap-2">
                    <input
                      className={css.field}
                      placeholder="关键词（可选）"
                      aria-label="关键词"
                      maxLength={200}
                      value={query}
                      onChange={e => setQuery(e.target.value)}
                    />
                    <button className={css.primary}>
                      <Search size={15} />
                      搜索
                    </button>
                  </div>
                </form>
                {hits?.length === 0 && (
                  <p className={css.sub}>
                    没有合适的结果。可以更换关键词，或通过网址和粘贴正文导入。
                  </p>
                )}
                {(!hits?.length || error) && examples[scope] && (
                  <div className="grid gap-2">
                    <p className={css.sub}>也可以直接从以下来源提取正文</p>
                    {examples[scope]?.map(hit => (
                      <div
                        key={hit.url}
                        className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] p-3"
                      >
                        <button
                          type="button"
                          className="text-left"
                          onClick={() => void fetchPage(hit.url, hit)}
                        >
                          <span className={css.ink + ' font-medium'}>{hit.title}</span>
                          <span className={css.sub + ' block'}>{hit.snippet}</span>
                        </button>
                        <div className="shrink-0 text-xs">
                          <SourceLink url={hit.url} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {hits?.map(hit => (
                  <div key={hit.url} className={css.panel}>
                    <h3 className="font-semibold">{hit.title}</h3>
                    <p className={css.sub + ' my-2 line-clamp-3'}>{hit.snippet}</p>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <SourceLink url={hit.url} />
                      <button
                        type="button"
                        className={css.soft}
                        onClick={() => void fetchPage(hit.url, hit)}
                      >
                        提取正文
                      </button>
                    </div>
                  </div>
                ))}
              </>
            ) : (
              <form
                className="grid gap-3"
                onSubmit={e => {
                  e.preventDefault()
                  void fetchPage(url.trim())
                }}
              >
                <p className={css.sub}>
                  支持公开网页和文字版 PDF。若页面需要登录或只有扫描图片，请自行获取正文后粘贴。
                </p>
                <input
                  type="url"
                  required
                  className={css.field}
                  maxLength={4096}
                  value={url}
                  aria-label="原文网址"
                  placeholder="https://…"
                  onChange={e => setUrl(e.target.value)}
                />
                <button className={css.primary}>提取正文</button>
              </form>
            )}
          </>
        ) : (
          <>
            <div className={css.sub + ' flex justify-between gap-3'}>
              <button
                type="button"
                onClick={() => {
                  setError('')
                  setOriginal(undefined)
                }}
              >
                ← 返回选文
              </button>
              <SourceLink url={original.url} />
            </div>
            {(original.paper || original.note) && (
              <p className={css.sub}>
                {original.paper} {original.note}
              </p>
            )}
            <input
              className={css.field}
              aria-label="文章标题"
              placeholder="文章标题"
              value={title}
              maxLength={180}
              onChange={e => setTitle(e.target.value)}
            />
            <textarea
              ref={area}
              className={css.field}
              rows={10}
              value={text}
              aria-label="文章正文"
              placeholder="粘贴英文正文或试卷（最多 5 万字符）"
              maxLength={50000}
              onChange={e => {
                setText(e.target.value)
                setProof(undefined)
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={css.soft} onClick={chooseSelected}>
                只保留选中内容
              </button>
              {original.text && text !== original.text && (
                <button
                  type="button"
                  className={css.btn}
                  onClick={() => {
                    setText(original.text)
                    setProof(undefined)
                  }}
                >
                  恢复原文
                </button>
              )}
            </div>
            <div className="flex gap-2">
              <input
                className={css.field}
                value={target}
                placeholder="可指定范围，如阅读理解 B 篇"
                aria-label="选文要求"
                maxLength={160}
                onChange={e => setTarget(e.target.value)}
              />
              <button
                type="button"
                className={css.btn}
                disabled={!text.trim()}
                onClick={() =>
                  void perform('导师正在校对', async () => {
                    const result = await englishRequest<Proof>(path + '/proof', {
                      title,
                      text,
                      target,
                      proof_id: original.proof_id,
                    })
                    if (!original.text) setOriginal({ ...original, text })
                    setProof(result)
                  })
                }
              >
                提取并校对
              </button>
            </div>
            {proof ? (
              <div className={css.panel + ' grid gap-3'}>
                <p>{proof.note}</p>
                <details>
                  <summary className="cursor-pointer">预览截取的原文</summary>
                  <p className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap">{proof.excerpt}</p>
                </details>
                {proof.edits.map((edit, i) => (
                  <div key={i}>
                    <del>{edit.before}</del> → <ins>{edit.after}</ins>
                    <p className={css.sub}>{edit.reason}</p>
                  </div>
                ))}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={css.btn}
                    disabled={proof.excerpt === text}
                    onClick={() => setText(proof.excerpt)}
                  >
                    采用截取的原文
                  </button>
                  {proof.edits.length > 0 && (
                    <button
                      type="button"
                      className={css.soft}
                      disabled={proof.corrected === text}
                      onClick={() => setText(proof.corrected)}
                    >
                      采用校订稿
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <p className={css.sub}>校对会将正文交给本课导师。你也可以直接编辑后保存。</p>
            )}
            <button
              type="button"
              className={css.primary}
              disabled={!title.trim() || !text.trim()}
              onClick={() =>
                void perform('正在加入书架', async () => {
                  onImported(
                    await act(course, {
                      action: 'import',
                      title,
                      text,
                      url: original.url,
                      proof_id: proof?.proof_id || original.proof_id,
                    })
                  )
                })
              }
            >
              保存当前正文并阅读
            </button>
          </>
        )}
      </fieldset>
      {busy && (
        <div role="status" className={css.soft + ' sticky bottom-0 mt-3 w-full bg-[var(--card)]'}>
          <Loader2 className="animate-spin" size={16} />
          {busy}
        </div>
      )}
      {error && (
        <p
          className="sticky bottom-0 mt-3 bg-[var(--card)] py-2 text-sm text-[var(--destructive)]"
          role="alert"
        >
          {error}
        </p>
      )}
    </Modal>
  )
}
