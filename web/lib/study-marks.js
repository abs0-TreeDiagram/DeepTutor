// Also packaged unchanged in the Android reader. Offsets are UTF-16, never pixels.
// The projection visits each formula once, ignoring KaTeX's duplicate MathML/HTML.
;(function () {
  const block = /^(P|H[1-6]|LI|TR|PRE|BLOCKQUOTE|BR|ARTICLE|SECTION|DIV)$/
  function projection(root) {
    let text = ''
    const runs = []
    function add(node, value, formula) {
      if (!value) return
      const start = text.length
      text += value
      runs.push({ node, start, end: text.length, formula })
    }
    function line() {
      if (text && !text.endsWith('\n')) text += '\n'
    }
    function visit(node) {
      if (node.nodeType === 3) {
        add(node, node.nodeValue, false)
        return
      }
      if (
        node.nodeType !== 1 ||
        node.matches('button,script,style,svg,textarea,select,[hidden],[data-skip-note]')
      )
        return
      if (node.matches('.katex-display,.katex')) {
        const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent
        const delimiter = node.matches('.katex-display') ? '$$' : '$'
        if (tex) {
          add(node, delimiter + tex + delimiter, true)
          return
        }
      }
      if (block.test(node.tagName)) line()
      for (const child of node.childNodes) visit(child)
      if (block.test(node.tagName)) line()
      if (node.matches('td,th')) text += '\t'
    }
    // On desktop exclude controls, tool traces and hidden reasoning from the transcript.
    const bodies = root.querySelectorAll('.dt-markable-reply')
    for (const el of bodies.length ? bodies : [root]) visit(el)
    return { runs, text }
  }

  function excerpt(view, start, end) {
    let markdown = '',
      last = start
    for (const run of view.runs) {
      if (run.end <= start || run.start >= end) continue
      const from = Math.max(start, run.start),
        to = Math.min(end, run.end)
      markdown += view.text.slice(last, from)
      let part = view.text.slice(from, to)
      if (!run.formula) {
        const parent = run.node.parentElement
        if (parent.closest('pre')) part = '```\n' + part + '\n```'
        else if (parent.closest('code')) part = '`' + part + '`'
        else if (parent.closest('strong,b')) part = '**' + part + '**'
        else if (parent.closest('em,i')) part = '*' + part + '*'
      }
      markdown += part
      last = to
    }
    const quote = view.text.slice(start, end)
    // Avoid bisecting a surrogate pair at the context window boundaries.
    const prefix = view.text.slice(Math.max(0, start - 48), start).replace(/^[\uDC00-\uDFFF]/, '')
    const suffix = view.text.slice(end, end + 48).replace(/[\uD800-\uDBFF]$/, '')
    return { quote, markdown, start, prefix, suffix }
  }

  function capture(root, selection) {
    const selected = selection || root.ownerDocument.getSelection()
    if (!selected?.rangeCount || selected.isCollapsed) return null
    const range = selected.getRangeAt(0)
    if (!root.contains(range.commonAncestorContainer)) return null
    const view = projection(root)
    const hits = view.runs.filter(run => range.intersectsNode(run.node))
    if (!hits.length) return null
    const first = hits[0],
      last = hits[hits.length - 1]
    let start =
      first.start + (range.startContainer === first.node && !first.formula ? range.startOffset : 0)
    let end =
      last.node === range.endContainer && !last.formula ? last.start + range.endOffset : last.end
    while (start < end && /\s/.test(view.text[start])) start++
    while (end > start && /\s/.test(view.text[end - 1])) end--
    return start < end ? excerpt(view, start, end) : null
  }

  function locate(view, mark) {
    const { quote, prefix, suffix } = mark
    if (!quote) return null
    let start = mark.start
    const fits = i =>
      view.text.startsWith(quote, i) &&
      (!prefix || view.text.slice(0, i).endsWith(prefix)) &&
      (!suffix || view.text.startsWith(suffix, i + quote.length))
    if (!fits(start)) {
      // Reattach only if unambiguous. Never pick the first of several matches.
      const positions = []
      for (let i = view.text.indexOf(quote); i >= 0; i = view.text.indexOf(quote, i + 1))
        positions.push(i)
      const match = positions.length === 1 ? positions : positions.filter(fits)
      if (match.length !== 1) return null
      start = match[0]
    }
    const end = start + quote.length
    const first = view.runs.find(run => run.end > start)
    const last = view.runs.find(run => run.end >= end)
    if (!first || !last || first.start > start || last.start >= end) return null
    const result = first.node.ownerDocument.createRange()
    if (first.formula) result.setStartBefore(first.node)
    else result.setStart(first.node, start - first.start)
    if (last.formula) result.setEndAfter(last.node)
    else result.setEnd(last.node, end - last.start)
    return result
  }

  // Paint without mutating the message DOM, including across Markdown elements.
  function paint(groups, focus) {
    const ranges = { yellow: [], green: [], blue: [], underline: [], focus: [] }
    let target = null
    for (const [root, marks] of groups) {
      const view = projection(root)
      for (const mark of marks) {
        const range = locate(view, mark)
        if (!range) continue
        if (Object.hasOwn(ranges, mark.style)) ranges[mark.style].push(range)
        if (mark.id === focus) {
          ranges.focus.push(range)
          target = range
        }
      }
    }
    if (globalThis.CSS?.highlights && globalThis.Highlight) {
      for (const [key, values] of Object.entries(ranges)) {
        if (values.length) CSS.highlights.set('dt-study-' + key, new Highlight(...values))
        else CSS.highlights.delete('dt-study-' + key)
      }
    }
    return target
  }

  const api = { capture, locate, projection, paint }
  if (typeof module !== 'undefined') module.exports = api
  else globalThis.StudyMarks = api
})()
