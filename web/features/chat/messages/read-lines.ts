import { projection } from '@/lib/study-marks'
import type { ReadRange } from '@/lib/read-range-api'

type Span = { start: number; end: number }
export type Line = Span & { top: number; bottom: number }
export type Layout = { text: string; lines: Line[] }

// Measure only replies being marked or carrying marks. No DOM rewrites, cloned
// Markdown, or per-character measurement. KaTeX is one unit, as in study notes.
export function readLayout(reply: HTMLElement): Layout {
  const offset = reply.getBoundingClientRect().top
  const range = reply.ownerDocument.createRange()
  const lines: Line[] = []
  let text = ''

  function add(start: number, end: number, box: DOMRect) {
    if (!box.width || !box.height) return
    const top = box.top - offset
    const bottom = box.bottom - offset
    const last = lines.at(-1)
    // Inline equations and raised/lowered spans can differ in height.
    if (
      last &&
      Math.min(bottom, last.bottom) - Math.max(top, last.top) >
        Math.min(box.height, last.bottom - last.top) * 0.45
    ) {
      last.end = end
      last.top = Math.min(last.top, top)
      last.bottom = Math.max(last.bottom, bottom)
    } else {
      lines.push({ start, end, top, bottom })
    }
  }

  // A contiguous text node can wrap over many visual lines. Split only
  // fragments whose first and last glyphs lie on different lines.
  function measure(node: Node, base: number, a: number, b: number) {
    range.setStart(node, a)
    range.setEnd(node, b)
    const boxes = range.getClientRects()
    if (!boxes.length) return
    if (boxes.length > 1 && boxes[0].top !== boxes[boxes.length - 1].top) {
      let mid = (a + b) >>> 1
      if (/[\uDC00-\uDFFF]/.test(text[base + mid])) mid++
      if (mid > a && mid < b) {
        measure(node, base, a, mid)
        measure(node, base, mid, b)
        return
      }
    }
    add(base + a, base + b, boxes[0])
  }

  for (const body of reply.querySelectorAll<HTMLElement>('.dt-markable-reply')) {
    if (body.closest('[data-read-process]')) continue
    const view = projection(body)
    if (text && !text.endsWith('\n')) text += '\n'
    const base = text.length
    text += view.text
    for (const { node, start, end, formula } of view.runs) {
      // Table cells have column-major text but can share several lines.
      // Treat each row as a unit so an interval is contiguous in both orders.
      const row = node.parentElement?.closest('tr')
      if (row || formula) {
        add(base + start, base + end, (row ?? (node as Element)).getBoundingClientRect())
      } else if (view.text.slice(start, end).trim()) {
        measure(node, base + start, 0, end - start)
      }
    }
  }
  return { text, lines }
}

export function nearestLine(lines: Line[], y: number) {
  const distance = (line: Line) => Math.max(0, line.top - y, y - line.bottom)
  return lines.reduce((best, line) => (distance(line) < distance(best) ? line : best))
}

function anchor(text: string, { start, end }: Span): ReadRange {
  while (start < end && /\s/.test(text[start])) start++
  while (end > start && /\s/.test(text[end - 1])) end--
  return {
    start,
    end,
    quote: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - 48), start).replace(/^[\uDC00-\uDFFF]/, ''),
    suffix: text.slice(end, end + 48).replace(/[\uD800-\uDBFF]$/, ''),
  }
}

// Keep offsets in UTF-16, not line numbers or pixels. Adjacent selections
// separated solely by Markdown whitespace form one continuous passage.
export function mergeRanges(text: string, spans: Span[]): ReadRange[] {
  const merged: Span[] = []
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1)
    if (previous && !text.slice(previous.end, start).trim()) {
      previous.end = Math.max(previous.end, end)
    } else {
      merged.push({ start, end })
    }
  }
  return merged.map(span => anchor(text, span)).filter(mark => mark.quote)
}

export function locateRanges(text: string, ranges: ReadRange[]) {
  const result: ReadRange[] = []
  for (const mark of ranges) {
    if (
      mark.quote &&
      text.slice(mark.start, mark.end) === mark.quote &&
      (!mark.prefix || text.slice(0, mark.start).endsWith(mark.prefix)) &&
      (!mark.suffix || text.startsWith(mark.suffix, mark.end))
    ) {
      result.push(mark)
      continue
    }
    // Do not guess which copy of a repeated paragraph was marked after
    // a change in rendering. Let the user clear obsolete anchors instead.
    const start = text.indexOf(mark.quote)
    if (!mark.quote || start < 0 || text.indexOf(mark.quote, start + 1) !== -1) return null
    result.push(anchor(text, { start, end: start + mark.quote.length }))
  }
  return result
}

export function boundsFor(lines: Line[], span: Span) {
  const first = lines.find(line => line.end > span.start && line.start < span.end)
  const last = lines.findLast(line => line.end > span.start && line.start < span.end)
  return first && last ? { top: first.top, height: last.bottom - first.top } : null
}
