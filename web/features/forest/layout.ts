import type { Connection, ForestNode, TreeIndex } from './forest'

export type Scope =
  { kind: 'all' } | { kind: 'region'; region: string } | { kind: 'branch'; id: string }

interface Point {
  x: number
  y: number
}
export interface Tile extends Point {
  region: string
  width: number
  height: number
  color: string
  count: number
}

export interface Marker extends Point {
  node: ForestNode
  color: string
  root: boolean
  radius: number
}

interface Branch {
  from: Marker
  to: Marker
}
export interface Arc {
  from: Point
  to: Point
  shared: boolean
  count: number
  relation?: Connection
  first: ForestNode
  second: ForestNode
}
const palette = ['teal', 'blue', 'gold', 'pink', 'green', 'violet']

export function ink(index: TreeIndex, region: string) {
  return 'var(--tree-' + palette[(index.regionIndex.get(region) || 0) % palette.length] + ')'
}

export function shorten(label: string, limit: number) {
  const letters = Array.from(label)
  return letters.length > limit ? letters.slice(0, limit - 1).join('') + '…' : label
}

// One stable frame per tree. Zoom and pointer focus never change node positions.
// The panorama shows one level. Opening a branch reveals every direct child.
export function layoutForest(index: TreeIndex, scope: Scope) {
  const groups = new Map<string, ForestNode[]>()
  if (scope.kind === 'branch') {
    const node = index.byId.get(scope.id)
    if (node) groups.set(index.ancestors(node)[0].region, [node])
  } else {
    for (const [region, roots] of index.roots) {
      if (scope.kind === 'all' || region === scope.region) groups.set(region, roots)
    }
  }
  const focus = scope.kind === 'branch'
  const count = Math.max(1, ...Array.from(groups.values(), trees => trees.length))
  const dense = scope.kind === 'all' && (count > 8 || groups.size > 8)
  const perRow = dense
    ? 1
    : Math.max(1, Math.ceil(Math.sqrt(count * (groups.size === 1 ? 1.2 : 0.45))))
  const rows = dense ? 1 : Math.ceil(count / perRow)
  const leaves = focus ? index.children.get(scope.id)?.length || 0 : 0
  const radius = focus ? Math.max(142, Math.ceil(leaves * 16)) : 99
  const width = radius * 2 + 106
  const height = radius * 2 + 56
  const frameWidth = width * perRow + 6
  const frameHeight = height * rows + 48
  const columns = Math.min(
    groups.size || 1,
    Math.max(1, Math.ceil(Math.sqrt(((groups.size * frameHeight) / frameWidth) * 1.58)))
  )
  const tiles: Tile[] = []
  const markers = new Map<string, Marker>()
  const branches: Branch[] = []
  const overflow = new Map<string, number>()

  let order = 0
  for (const [region, trees] of groups) {
    const color = ink(index, region)
    const x = (order % columns) * frameWidth
    const y = Math.floor(order / columns) * frameHeight
    order++
    const tile = {
      x,
      y,
      width: frameWidth,
      height: frameHeight,
      color,
      region,
      count: trees.length,
    }
    tiles.push(tile)
    if (dense) continue
    const treeRows = Math.ceil(trees.length / perRow)
    trees.forEach((node, i) => {
      const row = Math.floor(i / perRow)
      const rowSize = Math.min(trees.length - row * perRow, perRow)
      const root: Marker = {
        x: x + frameWidth * (((i % perRow) + 0.5) / rowSize),
        y: y + 40 + (frameHeight - 52) * ((row + 0.5) / treeRows),
        node,
        root: true,
        color,
        radius,
      }
      markers.set(node.id, root)
      const children = index.children.get(node.id) ?? []
      const visible = focus ? children : children.slice(0, 7)
      if (children.length > visible.length) overflow.set(node.id, children.length - visible.length)
      visible.forEach((child, j) => {
        const angle = -Math.PI * 0.5 + ((j + 0.5) * 2 * Math.PI) / visible.length
        const marker = {
          node: child,
          color,
          root: false,
          radius: 5,
          x: root.x + radius * Math.cos(angle),
          y: root.y + radius * Math.sin(angle) * 0.9,
        }
        markers.set(child.id, marker)
        branches.push({ from: root, to: marker })
      })
    })
  }
  return {
    tiles,
    markers,
    branches,
    overflow,
    dense,
    width: frameWidth * columns,
    height: frameHeight * Math.max(1, Math.ceil(groups.size / columns)),
  }
}

export type Layout = ReturnType<typeof layoutForest>

export function connections(index: TreeIndex, layout: Layout, focused: string, bundle: boolean) {
  const arcs = new Map<string, Arc>()
  const neighbours = new Set<string>()
  const regions = new Map(layout.tiles.map(tile => [tile.region, tile]))
  type Anchor = Point & { key: string; region: string }
  const anchors = new Map<string, Anchor>()
  function position(node: ForestNode) {
    const cached = anchors.get(node.id)
    if (cached) return cached
    const path = index.ancestors(node)
    const tile = regions.get(path[0].region)
    if (!tile) return
    const visible = path.reverse().find(n => layout.markers.has(n.id))
    const point = visible && layout.markers.get(visible.id)
    const anchor = layout.dense
      ? {
          x: tile.x + tile.width / 2,
          y: tile.y + tile.height / 2,
          key: tile.region,
          region: tile.region,
        }
      : point
        ? { x: point.x, y: point.y, key: point.node.id, region: tile.region }
        : undefined
    if (anchor) anchors.set(node.id, anchor)
    return anchor
  }
  const selected = index.byId.get(focused)
  if (selected) {
    neighbours.add(selected.id)
    if (selected.parent_id) neighbours.add(selected.parent_id)
    for (const child of index.children.get(selected.id) || []) neighbours.add(child.id)
  }
  function add(first: ForestNode, second: ForestNode, relation?: Connection) {
    if (selected && first.topic_id !== selected.topic_id && second.topic_id !== selected.topic_id)
      return
    const a = position(first)
    const b = position(second)
    if (!a || !b || a.key === b.key) return
    neighbours.add(a.key)
    neighbours.add(b.key)
    let from: Point = a,
      to: Point = b
    const regional = bundle && !selected && a.region !== b.region
    if (regional) {
      const src = regions.get(a.region)!
      const dst = regions.get(b.region)!
      const sign = Math.sign(dst.x - src.x)
      const vertical = Math.sign(dst.y - src.y)
      from = {
        x: src.x + src.width * (0.5 + 0.28 * sign),
        y: src.y + src.height * (0.5 + 0.3 * vertical),
      }
      to = {
        x: dst.x + dst.width * (0.5 - 0.28 * sign),
        y: dst.y + dst.height * (0.5 - 0.3 * vertical),
      }
    }
    const key = JSON.stringify([
      regional ? a.region : a.key,
      regional ? b.region : b.key,
      !!relation,
    ])
    const group = arcs.get(key)
    if (group) group.count++
    else arcs.set(key, { from, to, count: 1, shared: !relation, first, second, relation })
  }
  for (const [id, links] of index.links) {
    for (const link of links) {
      if (link.from_id === id) add(index.byId.get(id)!, index.byId.get(link.to_id)!, link)
    }
  }
  for (const group of index.positions.values()) {
    if (group.length < 2) continue
    // A star rather than a clique avoids quadratic growth for reused topics.
    const center = selected?.topic_id === group[0].topic_id ? selected : group[0]
    for (const other of group) if (other !== center) add(center, other)
  }
  return { arcs: [...arcs.values()], neighbours }
}

export function curve(a: Point, b: Point, bend: number, gap = 0) {
  const dx = b.x - a.x,
    dy = b.y - a.y
  const length = Math.max(1, Math.hypot(dx, dy))
  const x = (a.x + b.x) / 2 - (bend * dy) / length
  const y = (a.y + b.y) / 2 + (bend * dx) / length
  const end = Math.max(1, Math.hypot(b.x - x, b.y - y))
  return {
    d:
      'M' +
      a.x +
      ' ' +
      a.y +
      ' Q' +
      x +
      ' ' +
      y +
      ' ' +
      (b.x - ((b.x - x) * gap) / end) +
      ' ' +
      (b.y - ((b.y - y) * gap) / end),
    x: (a.x + 2 * x + b.x) / 4,
    y: (a.y + 2 * y + b.y) / 4,
  }
}

export function contour({ x, y, width: w, height: h }: Tile) {
  function p(a: number, b: number) {
    return x + w * a + ',' + (y + 32 + (h - 39) * b) + ' '
  }
  return (
    'M' +
    p(0.04, 0.25) +
    ' C' +
    p(-0.02, 0.05) +
    p(0.16, 0) +
    p(0.51, 0) +
    ' S' +
    p(1.04, 0.09) +
    p(0.94, 0.41) +
    ' C' +
    p(0.86, 0.58) +
    p(1.1, 0.8) +
    p(0.87, 0.93) +
    ' S' +
    p(0.02, 1.02) +
    p(0.05, 0.78) +
    ' S' +
    p(0.09, 0.51) +
    p(0.04, 0.25) +
    'Z'
  )
}
