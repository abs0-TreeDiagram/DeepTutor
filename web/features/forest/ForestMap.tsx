import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Maximize2, Minus, Plus } from 'lucide-react'
import { useForestText } from './useForest'
import { connections, contour, curve, layoutForest, shorten, type Scope } from './layout'
import type { ForestNode, TreeIndex } from './forest'
import s from './forest.module.css'

interface MapProps {
  index: TreeIndex
  scope: Scope
  selected?: ForestNode
  select: (node: ForestNode) => void
  navigate: (scope: Scope) => void
  visited: Set<string>
  filtered: boolean
}

const emptyView = { zoom: 1, x: 0, y: 0 }
function activate(event: KeyboardEvent, action: () => void) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    action()
  }
}

function zoomAt(view: typeof emptyView, factor: number, x = 0, y = 0) {
  const zoom = Math.max(0.55, Math.min(12, view.zoom * factor))
  return {
    zoom,
    x: x + ((view.x - x) * zoom) / view.zoom,
    y: y + ((view.y - y) * zoom) / view.zoom,
  }
}

export function ForestMap({
  index,
  scope,
  selected,
  select,
  navigate,
  visited,
  filtered,
}: MapProps) {
  const l = useForestText()
  const arrow = useId().replace(/[^a-z0-9]/gi, '')
  const [view, setView] = useState(emptyView)
  const [hover, setHover] = useState('')
  const svg = useRef<SVGSVGElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; tx: number; ty: number } | null>(null)
  const layout = useMemo(() => layoutForest(index, scope), [index, scope])
  const active = hover || (selected && layout.markers.has(selected.id) ? selected.id : '')
  const bundle =
    scope.kind === 'all' &&
    (view.zoom < 0.93 || layout.dense || (layout.markers.size > 60 && view.zoom < 1.4))
  const { arcs, neighbours } = useMemo(
    () => connections(index, layout, active, bundle),
    [index, layout, active, bundle]
  )
  const { width, height } = layout

  useEffect(() => {
    const target = svg.current!
    function wheel(event: WheelEvent) {
      event.preventDefault()
      const rect = target.getBoundingClientRect()
      const ratio = Math.min(rect.width / width, rect.height / height)
      if (ratio > 0) {
        const x = (event.clientX - rect.left - rect.width / 2) / ratio
        const y = (event.clientY - rect.top - rect.height / 2) / ratio
        setView(old => zoomAt(old, event.deltaY < 0 ? 1.15 : 1 / 1.15, x, y))
      }
    }
    target.addEventListener('wheel', wheel, { passive: false })
    return () => target.removeEventListener('wheel', wheel)
  }, [width, height])

  const openRegion = (region: string) => navigate({ kind: 'region', region })
  const muted = 'var(--muted-foreground)'
  const stroke = 'var(--background)'
  return (
    <div className={s.canvas}>
      <svg
        ref={svg}
        role="group"
        aria-label={l('知识森林图谱', 'Knowledge map')}
        className={s.map}
        viewBox={'0 0 ' + width + ' ' + height}
        onPointerDown={event => {
          if (event.button !== 0 || (event.target as Element).closest('[role=button]')) return
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            tx: view.x,
            ty: view.y,
          }
          setHover('')
        }}
        onPointerMove={event => {
          const start = drag.current
          if (start?.id !== event.pointerId) return
          const rect = event.currentTarget.getBoundingClientRect()
          const ratio = Math.min(rect.width / width, rect.height / height)
          if (ratio > 0)
            setView({
              zoom: view.zoom,
              x: start.tx + (event.clientX - start.x) / ratio,
              y: start.ty + (event.clientY - start.y) / ratio,
            })
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
      >
        <defs>
          <marker
            id={arrow}
            viewBox="0 0 9 8"
            refX="8"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
          >
            <path d="M0 0 9 4 0 8 2.5 4Z" fill="var(--tree-blue)" />
          </marker>
        </defs>
        <g
          transform={
            'translate(' +
            (width / 2 + view.x) +
            ' ' +
            (height / 2 + view.y) +
            ') scale(' +
            view.zoom +
            ') translate(' +
            -width / 2 +
            ' ' +
            -height / 2 +
            ')'
          }
        >
          {layout.tiles.map(tile => (
            <g key={tile.region}>
              <path
                d={contour(tile)}
                fill={tile.color}
                fillOpacity=".055"
                stroke={tile.color}
                strokeOpacity=".17"
              />
              <g
                role="button"
                tabIndex={0}
                aria-label={l('查看区域', 'View region') + ' ' + tile.region}
                className={s.hotspot}
                onClick={() => openRegion(tile.region)}
                onKeyDown={e => activate(e, () => openRegion(tile.region))}
                transform={
                  'translate(' +
                  (tile.x + tile.width / 2) +
                  ' ' +
                  (tile.y + (layout.dense ? tile.height / 2 : 21)) +
                  ')'
                }
              >
                {layout.dense && (
                  <>
                    <circle
                      r="79"
                      stroke={tile.color}
                      strokeOpacity=".3"
                      fill={tile.color}
                      fillOpacity=".1"
                    />
                    <circle
                      r="99"
                      stroke={tile.color}
                      strokeOpacity=".3"
                      strokeDasharray="2 4"
                      fill="none"
                    />
                    <text y="23" fill={muted} fontSize="12" textAnchor="middle">
                      {tile.count} {l('棵知识树', 'trees')}
                    </text>
                  </>
                )}
                <text textAnchor="middle" fontWeight="600" fontSize="15" fill={tile.color}>
                  {shorten(tile.region || l('未分区', 'Unassigned'), 14)} ↗
                </text>
                <title>{tile.region}</title>
              </g>
            </g>
          ))}

          {layout.branches.map(({ from, to }) => {
            const matched = !!active && neighbours.has(from.node.id) && neighbours.has(to.node.id)
            return (
              <path
                key={to.node.id}
                d={curve(from, to, 20).d}
                stroke={from.color}
                strokeWidth={matched ? 2 : 1.3}
                opacity={matched ? 0.8 : active ? 0.13 : 0.35}
                fill="none"
              />
            )
          })}

          {arcs.map((arc, i) => {
            const shape = curve(arc.from, arc.to, arc.shared ? 36 : -41, arc.shared ? 0 : 12)
            const label =
              arc.count > 1
                ? String(arc.count)
                : active
                  ? shorten(arc.shared ? l('共享', 'Shared') : arc.relation!.label, 8)
                  : ''
            const size = Math.max(24, Array.from(label).length * 13 + 10)
            const color = arc.shared ? 'var(--accent-forest)' : 'var(--tree-blue)'
            return (
              <g key={i} opacity={active ? 1 : 0.6}>
                <path
                  d={shape.d}
                  stroke={color}
                  fill="none"
                  strokeDasharray={arc.shared ? '4 5' : undefined}
                  strokeWidth={Math.min(4, 1.45 + Math.log2(arc.count) * 0.6)}
                  markerEnd={arc.shared ? undefined : 'url(#' + arrow + ')'}
                >
                  <title>
                    {[
                      arc.first.name,
                      arc.relation?.label || l('同一概念', 'Same topic'),
                      arc.second.name,
                      arc.relation?.detail,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </title>
                </path>
                {label && (
                  <g pointerEvents="none">
                    <rect
                      x={shape.x - size / 2}
                      y={shape.y - 11}
                      width={size}
                      height={20}
                      rx="6"
                      fill={stroke}
                    />
                    <text
                      x={shape.x}
                      y={shape.y + 3}
                      textAnchor="middle"
                      fill={color}
                      fontSize="12"
                    >
                      {label}
                    </text>
                  </g>
                )}
              </g>
            )
          })}

          {[...layout.markers.values()].map(({ x, y, color, node, radius, root }) => {
            const highlighted = active === node.id
            const related = neighbours.has(node.id)
            const shared = (index.positions.get(node.topic_id)?.length || 0) > 1
            const touched = visited.has(node.topic_id)
            const text = shorten(node.name, root ? 10 : 7)
            const r = root ? 9 : 5.5
            const badge = Math.max(30, Array.from(text).length * 14 + 9)
            const dy = root ? 30 : 22
            const opacity = active ? (related ? 1 : 0.47) : filtered && !touched ? 0.46 : 1
            const more = layout.overflow.get(node.id)
            const hasChildren = index.children.has(node.id)
            return (
              <g key={node.id} transform={'translate(' + x + ' ' + y + ')'} opacity={opacity}>
                {root && (
                  <g
                    fill="none"
                    pointerEvents="none"
                    strokeDasharray="2 5"
                    stroke={color}
                    opacity=".2"
                  >
                    <circle r={radius * 0.75} />
                    <circle r={radius * 1.07} />
                  </g>
                )}
                <g
                  role="button"
                  tabIndex={0}
                  aria-label={index.breadcrumb(node)}
                  aria-pressed={selected?.id === node.id}
                  className={s.hotspot}
                  onMouseEnter={() => setHover(node.id)}
                  onMouseLeave={() => setHover('')}
                  onFocus={() => setHover(node.id)}
                  onBlur={() => setHover('')}
                  onClick={() => select(node)}
                  onKeyDown={e => activate(e, () => select(node))}
                  onDoubleClick={() => hasChildren && navigate({ kind: 'branch', id: node.id })}
                >
                  <title>{index.breadcrumb(node)}</title>
                  <rect
                    x={-badge / 2}
                    y="-15"
                    width={badge}
                    height={dy + 24}
                    rx={8}
                    fill="transparent"
                  />
                  {(highlighted || touched) && (
                    <circle
                      r={r + (highlighted ? 11 : 7)}
                      fill={color}
                      opacity={highlighted ? 0.22 : 0.13}
                    />
                  )}
                  {(shared || root) && (
                    <circle
                      r={r + 3.2}
                      fill={stroke}
                      stroke={color}
                      strokeWidth="1.5"
                      opacity={shared ? 1 : 0.57}
                    />
                  )}
                  <circle
                    r={r}
                    fill={shared && !highlighted ? stroke : color}
                    stroke={shared ? color : stroke}
                    strokeWidth={2}
                  />
                  {highlighted && (
                    <rect
                      x={-badge / 2}
                      y={dy - 16}
                      width={badge}
                      height={22}
                      rx={6}
                      fill={color}
                    />
                  )}
                  <text
                    y={dy}
                    textAnchor="middle"
                    fontWeight={root || related ? 600 : 400}
                    fontSize={root ? 14 : 13}
                    fill={highlighted ? stroke : root || related ? color : 'var(--foreground)'}
                    paintOrder="stroke"
                    stroke={highlighted ? 'none' : stroke}
                    strokeWidth="2.5"
                    strokeOpacity=".8"
                  >
                    {text}
                  </text>
                  {more && (
                    <text y="-20" fontSize="12" textAnchor="middle" fill={color}>
                      +{more}
                    </text>
                  )}
                </g>
              </g>
            )
          })}
        </g>
      </svg>
      <div className={s.zoom}>
        <button
          aria-label={l('放大', 'Zoom in')}
          className={s.quiet}
          onClick={() => setView(old => zoomAt(old, 1.3))}
        >
          <Plus size={15} />
        </button>
        <button
          aria-label={l('还原视图', 'Fit view')}
          className={s.quiet}
          onClick={() => setView(emptyView)}
        >
          <Maximize2 size={14} />
        </button>
        <button
          aria-label={l('缩小', 'Zoom out')}
          className={s.quiet}
          onClick={() => setView(old => zoomAt(old, 1 / 1.3))}
        >
          <Minus size={15} />
        </button>
      </div>
    </div>
  )
}
