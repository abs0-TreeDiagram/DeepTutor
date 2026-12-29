'use client'

import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  GitFork,
  ListTree,
  Network,
  Plus,
  RefreshCw,
  Search,
  Undo2,
} from 'lucide-react'
import Link from 'next/link'
import { useDeferredValue, useMemo, useRef, useState } from 'react'

import {
  indexForest,
  historyBySeason,
  seasonLabel,
  type Forest,
  type ForestNode,
  type TreeIndex,
} from './forest'
import { ink, type Scope } from './layout'
import { useForest, useForestText, type ForestStore } from './useForest'
import { Feedback } from './Feedback'
import { ForestMap } from './ForestMap'
import { ForestEditor, type Edit } from './ForestEditor'
import { ForestInspector } from './ForestInspector'
import s from './forest.module.css'

const panorama = { kind: 'all' } as const

function Outline({
  index,
  scope,
  open,
  selected,
}: {
  index: TreeIndex
  scope: Scope
  open: (node: ForestNode) => void
  selected?: ForestNode
}) {
  const l = useForestText()
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const initial = new Set(
      Array.from(index.roots.values())
        .flat()
        .map(n => n.id)
    )
    if (selected) index.ancestors(selected).forEach(n => initial.add(n.id))
    return initial
  })
  function row(node: ForestNode, depth: number): React.ReactNode {
    const children = index.children.get(node.id)
    const visible = expanded.has(node.id)
    return (
      <li key={node.id}>
        <div className={s.row} style={{ paddingLeft: Math.min(12, depth) * 19 }}>
          {children ? (
            <button
              className={s.quiet}
              aria-expanded={visible}
              aria-label={(visible ? l('折叠', 'Collapse') : l('展开', 'Expand')) + ' ' + node.name}
              onClick={() => {
                const next = new Set(expanded)
                if (visible) next.delete(node.id)
                else next.add(node.id)
                setExpanded(next)
              }}
            >
              {visible ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
          ) : (
            <span className="w-8 text-center">·</span>
          )}
          <button
            className={s.quiet}
            aria-current={selected?.id === node.id}
            onClick={() => open(node)}
          >
            {node.name}
            {(index.positions.get(node.topic_id)?.length || 0) > 1 && ' ◎'}
            {children && ' · ' + children.length}
          </button>
        </div>
        {visible && children && <ul>{children.map(n => row(n, depth + 1))}</ul>}
      </li>
    )
  }
  const branch = scope.kind === 'branch' && index.byId.get(scope.id)
  return (
    <div className={s.outline}>
      {branch ? (
        <ul>{row(branch, 0)}</ul>
      ) : (
        [...index.roots.entries()].map(([region, nodes]) =>
          scope.kind === 'region' && region !== scope.region ? null : (
            <section key={region} className={s.box}>
              <h3 style={{ color: ink(index, region) }}>{region || l('未分区', 'Unassigned')}</h3>
              <ul>{nodes.map(node => row(node, 0))}</ul>
            </section>
          )
        )
      )}
    </div>
  )
}

function Timeline({
  groups,
  filter,
  change,
}: {
  groups: ReturnType<typeof historyBySeason>
  filter: number | null
  change: (season: number | null) => void
}) {
  const l = useForestText()
  if (!groups.size) return null
  const entries = [...groups].reverse()
  const peak = Math.max(...entries.map(([, list]) => list.length))
  return (
    <section
      className={s.timeline}
      aria-label={l('按季节回看足迹', 'Explore activities by season')}
    >
      <button className={s.quiet} aria-pressed={filter === null} onClick={() => change(null)}>
        {l('全部足迹', 'All activity')}
      </button>
      {entries.map(([key, entries]) => (
        <button
          key={key}
          className={s.season}
          aria-pressed={filter === key}
          title={seasonLabel(key, l) + ' · ' + entries.length}
          onClick={() => change(filter === key ? null : key)}
        >
          <span style={{ height: 3 + Math.sqrt(entries.length / peak) * 14 }} />
          {seasonLabel(key, l)}
        </button>
      ))}
    </section>
  )
}

function ForestWorkspace({
  data,
  state,
  initialNodeId,
}: {
  data: Forest
  state: ForestStore
  initialNodeId?: string
}) {
  const l = useForestText()
  const index = useMemo(
    () => indexForest({ nodes: data.nodes, relations: data.relations }),
    [data.nodes, data.relations]
  )
  const groups = useMemo(() => historyBySeason(data.activities), [data.activities])
  const [period, setPeriod] = useState<number | null>(null)
  const filter = period !== null && groups.has(period) ? period : null
  const activities = useMemo(
    () => (filter === null ? [...groups.values()].flat() : groups.get(filter)!),
    [filter, groups]
  )
  const visited = useMemo(() => new Set(activities.map(entry => entry.topic_id)), [activities])
  const [selectedId, setSelected] = useState(initialNodeId ?? '')
  const [current, setScope] = useState<Scope>(() => {
    const node = initialNodeId && index.byId.get(initialNodeId)
    if (!node) return panorama
    return node.parent_id
      ? { kind: 'branch', id: node.parent_id }
      : { kind: 'region', region: node.region }
  })
  const [outline, setOutline] = useState(false)
  const [edit, setEdit] = useState<Edit | null>(null)
  const [query, setQuery] = useState('')
  const keyword = useDeferredValue(query.trim().toLocaleLowerCase())
  const matches = useMemo(
    () =>
      keyword
        ? data.nodes.filter(node =>
            [node.name, node.self_report, node.summary, node.region].some(value =>
              value?.toLocaleLowerCase().includes(keyword)
            )
          )
        : [],
    [data.nodes, keyword]
  )
  const panel = useRef<HTMLElement>(null)
  const selected = index.byId.get(selectedId)
  const readOnly = !!data.draft?.length
  const scope =
    (current.kind === 'branch' && !index.byId.has(current.id)) ||
    (current.kind === 'region' && !index.roots.has(current.region))
      ? panorama
      : current
  const path = scope.kind === 'branch' ? index.ancestors(index.byId.get(scope.id)!) : []
  const region = scope.kind === 'region' ? scope.region : path[0]?.region
  const treeCount = [...index.roots.values()].reduce((total, roots) => total + roots.length, 0)

  function resetPanel() {
    if (panel.current) panel.current.scrollTop = 0
    setEdit(null)
    setQuery('')
  }
  function select(node?: ForestNode) {
    resetPanel()
    setSelected(node?.id || '')
  }
  function navigate(next: Scope) {
    setScope(next)
    select(next.kind === 'branch' ? index.byId.get(next.id) : undefined)
  }
  function open(node: ForestNode) {
    select(node)
    if (node.parent_id) setScope({ kind: 'branch', id: node.parent_id })
    else setScope({ kind: 'region', region: node.region })
  }
  function editNode(next: Edit) {
    resetPanel()
    setEdit(next)
  }
  const scopeKey = JSON.stringify(scope)
  return (
    <>
      <header className={s.toolbar}>
        <Link href="/memory" className={s.quiet}>
          <ArrowLeft size={15} />
          {l('记忆', 'Memory')}
        </Link>
        <GitFork size={20} className={s.eyebrow} />
        <h2>{l('知识森林', 'Knowledge forest')}</h2>
        <span className={s.hint}>
          {index.roots.size} {l('个区域', 'regions')} · {treeCount} {l('棵知识树', 'trees')} ·{' '}
          {index.positions.size} {l('个主题', 'topics')}
        </span>
        <div className={s.row} style={{ marginLeft: 'auto' }}>
          <button
            className={s.button}
            disabled={state.busy || !!edit || readOnly}
            onClick={() => editNode({ mode: 'new', region })}
          >
            <Plus size={14} />
            {l('新建知识树', 'New tree')}
          </button>
          {data.can_undo && !readOnly && (
            <button
              className={s.quiet}
              disabled={state.busy || !!edit}
              onClick={async () => {
                if (
                  window.confirm(
                    l(
                      '撤销最近一次保存的背景或森林修改？',
                      'Undo the last saved background or forest change?'
                    )
                  ) &&
                  (await state.submit({ action: 'undo' }))
                )
                  navigate(panorama)
              }}
            >
              <Undo2 size={14} />
              {l('撤销', 'Undo')}
            </button>
          )}
          <button
            className={s.quiet}
            aria-label={l('刷新', 'Refresh')}
            disabled={state.busy}
            onClick={async () => {
              resetPanel()
              await state.reload()
            }}
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </header>
      {readOnly && (
        <p className={s.hint + ' px-4 py-2'} role="status">
          {l(
            '有草案待确认。请在设置的记忆页处理草案，再编辑知识森林。',
            'A draft is pending. Review it in Memory settings before editing the forest.'
          )}
        </p>
      )}
      <div className={s.workspace}>
        <section className={s.explorer}>
          <div className={s.toolbar}>
            <button
              className={s.quiet}
              aria-current={scope.kind === 'all'}
              onClick={() => navigate(panorama)}
            >
              {l('全景', 'Overview')}
            </button>
            {region !== undefined && (
              <>
                <ChevronRight size={12} />
                <button
                  className={s.quiet}
                  aria-current={scope.kind === 'region'}
                  onClick={() => navigate({ kind: 'region', region })}
                >
                  {region || l('未分区', 'Unassigned')}
                </button>
              </>
            )}
            {path.map(node => (
              <button
                className={s.quiet}
                key={node.id}
                onClick={() => navigate({ kind: 'branch', id: node.id })}
              >
                <ChevronRight size={12} />
                {node.name}
              </button>
            ))}
            <div className={s.search}>
              <Search size={14} className={s.hint} />
              <input
                type="search"
                placeholder={l('查找主题', 'Find topics')}
                aria-label={l('查找主题', 'Find topics')}
                value={query}
                onChange={event => setQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Escape') setQuery('')
                }}
              />
              {keyword && (
                <div className={s.results}>
                  {matches.slice(0, 40).map(n => (
                    <button className={s.quiet} key={n.id} onClick={() => open(n)}>
                      {index.breadcrumb(n)}
                    </button>
                  ))}
                  {!matches.length && (
                    <div className={s.hint}>{l('未找到相关主题。', 'No matching topics.')}</div>
                  )}
                  {matches.length > 40 && (
                    <div className={s.hint}>
                      {l(
                        '仅显示前 40 项，请缩小搜索范围。',
                        'Showing the first 40 results. Refine your search.'
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
            <button className={s.button} onClick={() => setOutline(value => !value)}>
              {outline ? <Network size={14} /> : <ListTree size={14} />}
              {outline ? l('图谱', 'Map') : l('大纲', 'Outline')}
            </button>
          </div>
          {!data.nodes.length ? (
            <div className={s.blank}>
              <GitFork size={41} className={s.eyebrow} strokeWidth={1.2} />
              <h2>{l('从一棵知识树开始', 'Start your first tree')}</h2>
              <p className={s.hint}>
                {l(
                  '可以先按学科新建知识树，再添加学习过的主题。也可在设置的记忆页中整理已有背景。',
                  'Create a tree for a subject and add topics you know. You can also organize your background in Memory settings.'
                )}
              </p>
              {!edit && !readOnly && (
                <button className={s.primary} onClick={() => editNode({ mode: 'new' })}>
                  <Plus size={14} />
                  {l('创建第一棵树', 'Create your first tree')}
                </button>
              )}
            </div>
          ) : outline ? (
            <Outline key={scopeKey} index={index} scope={scope} open={select} selected={selected} />
          ) : (
            <ForestMap
              key={scopeKey}
              scope={scope}
              index={index}
              selected={selected}
              select={select}
              navigate={navigate}
              visited={visited}
              filtered={filter !== null}
            />
          )}
          {!outline && !!data.nodes.length && (
            <div className={s.legend}>
              <span>╭─ {l('树内分支', 'Branch')}</span>
              <span style={{ color: 'var(--accent-forest)' }}>
                ┄◎┄ {l('同一主题', 'Shared topic')}
              </span>
              <span style={{ color: 'var(--tree-blue)' }}>⟶ {l('知识联系', 'Connection')}</span>
              <span>◉ {l('有学习足迹', 'Studied')}</span>
            </div>
          )}
          <Timeline groups={groups} filter={filter} change={setPeriod} />
        </section>
        <aside ref={panel} className={s.panel}>
          <fieldset className="min-w-0" disabled={state.busy}>
            {edit && !readOnly ? (
              <ForestEditor
                edit={edit}
                index={index}
                submit={state.submit}
                close={resetPanel}
                saved={open}
              />
            ) : (
              <ForestInspector
                key={selectedId + '-' + filter}
                selected={selected}
                readOnly={readOnly}
                index={index}
                activities={activities}
                submit={state.submit}
                edit={editNode}
                open={open}
                navigate={navigate}
                clear={() => select()}
              />
            )}
          </fieldset>
        </aside>
      </div>
    </>
  )
}

export default function KnowledgeForest({ initialNodeId }: { initialNodeId?: string } = {}) {
  const state = useForest()
  return (
    <div className={s.surface + ' ' + s.page}>
      <Feedback state={state} />
      {state.data && (
        <ForestWorkspace
          data={state.data}
          state={state}
          key={initialNodeId}
          initialNodeId={initialNodeId}
        />
      )}
    </div>
  )
}
