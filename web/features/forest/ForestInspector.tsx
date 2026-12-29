import {
  ArrowUpRight,
  BookOpenText,
  ChevronRight,
  GitBranch,
  Link2,
  Pencil,
  Plus,
  X,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { requestJson } from '@/shared/api/client'
import {
  season,
  seasonLabel,
  type Activity,
  type Forest,
  type ForestNode,
  type Submit,
  type TreeIndex,
} from './forest'
import { ink, type Scope } from './layout'
import { useForestText } from './useForest'
import type { Edit } from './ForestEditor'
import s from './forest.module.css'

export function Evidence({ id }: { id: string }) {
  const l = useForestText()
  const [messages, setMessages] = useState<Forest['conversation']>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void requestJson<{ messages: Forest['conversation'] }>(
      '/api/memory/forest/source/' + encodeURIComponent(id),
      {
        signal: controller.signal,
        cache: 'no-store',
      }
    )
      .then(data => {
        if (!controller.signal.aborted) setMessages(data.messages)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => controller.abort()
  }, [id])
  if (failed || !messages?.length)
    return (
      <small className={s.hint}>
        {failed || messages
          ? l('原文暂不可用。', 'Source unavailable.')
          : l('正在读取…', 'Loading…')}
      </small>
    )
  return (
    <div className={s.excerpt}>
      {messages.map((message, i) => (
        <article key={i}>
          <strong className={s.eyebrow}>
            {message.role === 'user' ? l('我', 'You') : l('导师', 'Tutor')}
          </strong>
          <p className="whitespace-pre-wrap">{message.content}</p>
        </article>
      ))}
    </div>
  )
}

function RecordCard({
  entry,
  submit,
  topic,
  open,
  readOnly,
}: {
  entry: Activity
  submit: Submit
  topic?: ForestNode
  open: (node: ForestNode) => void
  readOnly: boolean
}) {
  const l = useForestText()
  const [preview, setPreview] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const date = new Date(entry.at * 1000)
  return (
    <article className={s.box}>
      <div className={s.row}>
        <time className={s.hint} dateTime={date.toISOString()} title={date.toLocaleString()}>
          {seasonLabel(season(entry.at), l)} · {date.toLocaleDateString()}
        </time>
        <button
          disabled={readOnly}
          className={s.quiet}
          aria-label={l('更正足迹', 'Correct record')}
          style={{ marginLeft: 'auto' }}
          onClick={() => setNote(note === null ? entry.note : null)}
        >
          <Pencil size={12} />
        </button>
      </div>
      {topic && (
        <button className={s.eyebrow} onClick={() => open(topic)}>
          {topic.name} ↗
        </button>
      )}
      {note === null || readOnly ? (
        <p className="whitespace-pre-wrap">{entry.note}</p>
      ) : (
        <>
          <textarea
            rows={3}
            aria-label={l('足迹内容', 'Learning note')}
            value={note}
            onChange={event => setNote(event.target.value)}
          />
          <div className={s.row}>
            <button
              className={s.primary}
              disabled={!note.trim()}
              onClick={async () => {
                if (await submit({ action: 'update_activity', id: entry.id, note: note.trim() }))
                  setNote(null)
              }}
            >
              {l('保存', 'Save')}
            </button>
            <button className={s.quiet} onClick={() => setNote(null)}>
              {l('取消', 'Cancel')}
            </button>
            <button
              className={s.danger}
              onClick={() => {
                if (
                  window.confirm(
                    l(
                      '删除这条学习足迹？原对话将保留。',
                      'Remove this record while keeping the source conversation?'
                    )
                  )
                )
                  void submit({ action: 'delete_activity', id: entry.id })
              }}
            >
              {l('删除', 'Remove')}
            </button>
          </div>
        </>
      )}
      <div className={s.hint + ' mt-2'}>{entry.source}</div>
      {entry.stale && (
        <p className={s.hint}>
          {l(
            '上次核对时来源已变化。可在「背景了解」的「授权与维护」中重新核对。',
            'Source changed at the last check. Recheck in Background interview → Access.'
          )}
        </p>
      )}
      {entry.message_id != null && entry.message_id !== '' && (
        <button className={s.quiet} aria-expanded={preview} onClick={() => setPreview(!preview)}>
          <BookOpenText size={13} />
          {preview ? l('收起原文', 'Hide original') : l('查看原文', 'Show original')}
        </button>
      )}
      {preview && <Evidence id={entry.id} />}
    </article>
  )
}

interface InspectorProps {
  index: TreeIndex
  readOnly: boolean
  selected?: ForestNode
  activities: Activity[]
  submit: Submit
  edit: (editor: Edit) => void
  open: (node: ForestNode) => void
  navigate: (scope: Scope) => void
  clear: () => void
}

function Topic({
  index,
  selected: node,
  readOnly,
  submit,
  edit,
  open,
  navigate,
  clear,
}: InspectorProps & { selected: ForestNode }) {
  const l = useForestText()
  const path = index.ancestors(node)
  const children = index.children.get(node.id) || []
  const peers = index.positions.get(node.topic_id) || []
  const relations = [...new Set(peers.flatMap(n => index.links.get(n.id) || []))]
  const color = ink(index, path[0].region)
  return (
    <>
      <header>
        <div className={s.row}>
          <h2 style={{ color }}>{node.name}</h2>
          <button
            className={s.quiet}
            aria-label={l('取消选择', 'Clear selection')}
            style={{ marginLeft: 'auto' }}
            onClick={clear}
          >
            <X size={14} />
          </button>
        </div>
        <p className={s.hint}>{index.breadcrumb(node)}</p>
      </header>
      <div className={s.row}>
        {children.length > 0 && (
          <button className={s.button} onClick={() => navigate({ kind: 'branch', id: node.id })}>
            <GitBranch size={13} />
            {l('展开分支', 'Explore')} · {children.length}
          </button>
        )}
        <button
          disabled={readOnly}
          className={s.button}
          onClick={() => edit({ mode: 'new', parent: node })}
        >
          <Plus size={13} />
          {l('新增分支', 'Add branch')}
        </button>
        <button
          disabled={readOnly}
          className={s.button}
          onClick={() => edit({ mode: 'edit', node })}
        >
          <Pencil size={13} />
          {l('编辑', 'Edit')}
        </button>
      </div>
      {node.self_report && (
        <section className={s.box}>
          <h3 className={s.eyebrow}>{l('本人自述', 'Self-reported background')}</h3>
          <p className="whitespace-pre-wrap">{node.self_report}</p>
        </section>
      )}
      {node.summary && <p>{node.summary}</p>}
      {peers.length > 1 && (
        <section>
          <h3>{l('同一主题的其他位置', 'Also appears in')}</h3>
          {peers
            .filter(p => p.id !== node.id)
            .map(p => (
              <button key={p.id} className={s.quiet} onClick={() => open(p)}>
                {index.breadcrumb(p)} <ArrowUpRight size={13} />
              </button>
            ))}
        </section>
      )}
      {relations.length > 0 && (
        <section className={s.stack}>
          <h3>{l('知识联系', 'Connections')}</h3>
          {relations.map(link => {
            const from = index.byId.get(link.from_id)!
            const to = index.byId.get(link.to_id)!
            const other = from.topic_id === node.topic_id ? to : from
            return (
              <article key={link.id} className={s.box}>
                <div className={s.row}>
                  <strong>{link.label}</strong>
                  <button
                    disabled={readOnly}
                    aria-label={l('取消联系', 'Remove connection')}
                    className={s.quiet}
                    style={{ marginLeft: 'auto' }}
                    onClick={() => {
                      if (window.confirm(l('移除这条联系？', 'Remove this connection?')))
                        void submit({ action: 'unlink', id: link.id })
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
                <button className={s.eyebrow} onClick={() => open(other)}>
                  {from.name} → {to.name} ↗
                </button>
                <p className={s.hint}>{index.breadcrumb(other)}</p>
                {link.detail && <p className="mt-1 whitespace-pre-wrap">{link.detail}</p>}
              </article>
            )
          })}
        </section>
      )}
      {!readOnly && (
        <div className={s.row}>
          {index.positions.size > 1 && (
            <>
              <button className={s.quiet} onClick={() => edit({ mode: 'link', node })}>
                <Link2 size={13} />
                {l('添加联系', 'Connect')}
              </button>
              <button className={s.quiet} onClick={() => edit({ mode: 'merge', node })}>
                {l('合并主题', 'Merge')}
              </button>
            </>
          )}
          {peers.length > 1 && (
            <button
              className={s.quiet}
              onClick={() => {
                if (
                  window.confirm(
                    l(
                      '将当前位置拆为独立主题？已有自述和学习足迹保留在原主题中。',
                      'Make this position independent? Existing background and activities stay with the original topic.'
                    )
                  )
                )
                  void submit({ action: 'split', id: node.id })
              }}
            >
              {l('拆分主题', 'Split')}
            </button>
          )}
          <button
            className={s.danger}
            onClick={async () => {
              const warning =
                l(
                  '移除此位置及其联系？下级分支将上移一级。',
                  'Remove this position and its connections? Children will move up one level.'
                ) +
                (peers.length === 1
                  ? l(
                      '该主题仅有这一个位置，自述和足迹也会删除。',
                      ' This is the last position, so its background and activities will also be removed.'
                    )
                  : '')
              if (window.confirm(warning) && (await submit({ action: 'delete_node', id: node.id })))
                clear()
            }}
          >
            {l('删除', 'Delete')}
          </button>
        </div>
      )}
    </>
  )
}

export function ForestInspector(props: InspectorProps) {
  const { selected, index, activities, submit, open, navigate } = props
  const l = useForestText()
  const [limit, setLimit] = useState(12)
  const events = selected ? activities.filter(a => a.topic_id === selected.topic_id) : activities
  return (
    <div className={s.stack}>
      {selected ? (
        <Topic {...props} selected={selected} />
      ) : (
        <>
          <h2>{l('探索区域', 'Explore regions')}</h2>
          {[...index.roots.entries()].map(([region, trees]) => (
            <button
              className={s.button}
              key={region}
              style={{ justifyContent: 'space-between', color: ink(index, region) }}
              onClick={() => navigate({ kind: 'region', region })}
            >
              <span>{region || l('未分区', 'Unassigned')}</span>
              <span className={s.row}>
                {trees.length} {l('棵知识树', 'trees')} <ChevronRight size={14} />
              </span>
            </button>
          ))}
          <p className={s.hint}>
            {l(
              '选择主题查看背景与联系。双击展开分支，拖动画布或滚轮缩放。',
              'Select a topic for background and connections. Double-click to explore, drag to pan or scroll to zoom.'
            )}
          </p>
        </>
      )}
      <h3>
        {l('学习足迹', 'Learning history')} · {events.length}
      </h3>
      {!events.length && (
        <p className={s.hint}>
          {l(
            '当前范围内没有学习记录。本人自述只在知识背景中显示。',
            'No activities in this view. Self-reported knowledge appears only in the background.'
          )}
        </p>
      )}
      {events.slice(0, limit).map(entry => (
        <RecordCard
          key={entry.id}
          readOnly={props.readOnly}
          entry={entry}
          submit={submit}
          topic={selected ? undefined : index.positions.get(entry.topic_id)?.[0]}
          open={open}
        />
      ))}
      {events.length > limit && (
        <button className={s.button} onClick={() => setLimit(n => n + 20)}>
          {l('显示更多', 'Show more')}
        </button>
      )}
    </div>
  )
}
