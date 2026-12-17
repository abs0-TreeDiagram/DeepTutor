// Marked supplies tokens only. All elements and attributes are chosen locally.
(() => {
  const doc = document.getElementById("doc");
  const raw = doc.textContent;
  const formulas = [];
  let marker = "\uE000";
  while (raw.includes(marker)) marker += marker;

  // Hide TeX from Markdown before table splitting, escaping or emphasis parsing.
  // Skip escapes and code so an unmatched dollar in a program cannot eat prose.
  function protectMath(text) {
    const opener = /^ {0,3}(\x60{3,}(?=[^\x60\n]*$)|~{3,})[^\n]*|\x60+|\\[^\n]|\$\$?/gm;
    const pairs = {"\\(": "\\)", "\\[": "\\]", "$": "$", "$$": "$$"};
    let result = "", cursor = 0, token;
    while ((token = opener.exec(text))) {
      const [left, fence] = token;
      if (fence) {
        const end = new RegExp("^ {0,3}" + fence[0] + "{" + fence.length + ",}[ \\t]*$", "gm");
        end.lastIndex = opener.lastIndex;
        if (!end.exec(text)) break;
        opener.lastIndex = end.lastIndex;
        continue;
      }
      if (left[0] === "\x60") {
        const end = text.indexOf(left, opener.lastIndex);
        if (end !== -1) opener.lastIndex = end + left.length;
        continue;
      }
      const right = pairs[left];
      if (!right) continue;
      const start = opener.lastIndex;
      if (left === "$" && /\s/.test(text[start])) continue;
      let end = text.indexOf(right, start);
      while (end !== -1) {
        let i = end;
        while (text[i - 1] === "\\") i--;
        if ((end - i) % 2 === 0) break;
        end = text.indexOf(right, end + 1);
      }
      if (end <= start) continue;
      let body = text.slice(start, end);
      if (left === "$" && (/[\n\x60]|\s$/.test(body) || text[end + 1] === "$")) continue;
      // A quoted display has a Markdown quote marker on each physical line.
      if (body.includes("\n")) {
        const line = text.slice(text.lastIndexOf("\n", token.index - 1) + 1, token.index);
        const quoted = /^ {0,3}((?:>[ \t]?)+)/.exec(line);
        if (quoted) {
          const depth = quoted[1].replace(/[^>]/g, "").length;
          body = body.replace(new RegExp("\\n {0,3}(?:>[ \\t]?){" + depth + "}", "g"), "\n");
        }
      }
      opener.lastIndex = end + right.length;
      result += text.slice(cursor, token.index) + marker + formulas.length + "\uE001";
      cursor = opener.lastIndex;
      formulas.push({body, display: left === "$$" || left === "\\[", source: text.slice(token.index, cursor)});
    }
    return result + text.slice(cursor);
  }

  function add(parent, name) {
    const child = document.createElement(name);
    parent.append(child);
    return child;
  }

  function appendText(parent, text, literal = false) {
    const placeholders = new RegExp(marker + "(\\d+)\uE001", "g");
    let cursor = 0, match;
    while ((match = placeholders.exec(text))) {
      const {source, body, display} = formulas[Number(match[1])];
      parent.append(text.slice(cursor, match.index));
      if (literal || !window.katex) parent.append(source);
      else {
        const box = add(parent, "span");
        try {
          katex.render(body, box, {
            displayMode:display, trust:false, strict:"ignore", throwOnError:false,
            maxSize:20, maxExpand:500
          });
        } catch {
          box.textContent = source;
        }
      }
      cursor = placeholders.lastIndex;
    }
    parent.append(text.slice(cursor));
  }

  function renderTable(parent, token) {
    const wrap = add(parent, "div");
    wrap.className = "table-scroll";
    const table = add(wrap, "table");
    function row(container, cells, tag) {
      const tr = add(container, "tr");
      for (const cell of cells) {
        const td = add(tr, tag);
        if (cell.align) td.style.textAlign = cell.align;
        render(td, cell.tokens);
      }
    }
    row(add(table, "thead"), token.header, "th");
    const body = add(table, "tbody");
    for (const cells of token.rows) row(body, cells, "td");
  }

  function render(parent, tokens) {
    for (const t of tokens) {
      switch (t.type) {
        case "space": case "def": break;
        case "br": case "hr": add(parent, t.type); break;
        case "heading": render(add(parent, "h" + t.depth), t.tokens); break;
        case "paragraph": render(add(parent, "p"), t.tokens); break;
        case "blockquote": case "strong": case "em": case "del":
          render(add(parent, t.type), t.tokens);
          break;
        case "list": {
          const list = add(parent, t.ordered ? "ol" : "ul");
          if (t.ordered) list.start = t.start;
          for (const item of t.items) {
            const li = add(list, "li");
            if (item.task) li.append(item.checked ? "☑ " : "☐ ");
            render(li, item.tokens);
          }
          break;
        }
        case "table": renderTable(parent, t); break;
        case "code": appendText(add(add(parent, "pre"), "code"), t.text, true); break;
        case "codespan": appendText(add(parent, "code"), t.text, true); break;
        case "text": case "link": case "image":
          if (t.tokens) render(parent, t.tokens);
          else appendText(parent, t.text);
          break;
        default: appendText(parent, t.text || t.raw, true);
      }
    }
  }

  try {
    const parser = new marked.Marked({
      gfm:true, breaks:true,
      tokenizer: {
        html() {}, tag() {},
        emStrong(src) {
          // Chinese text often has no spaces around bold labels like **定义：**.
          const m = /^(\*{1,2})(?=\S)((?:\\.|[^*\\\n])+?)\1(?!\*)/.exec(src);
          if (!m || /\s$/.test(m[2]) || !/^\p{P}|\p{P}$/u.test(m[2])) return false;
          return {type:m[1].length === 2 ? "strong" : "em",
            raw:m[0], text:m[2], tokens:this.lexer.inlineTokens(m[2])};
        }
      }
    });
    const fragment = document.createDocumentFragment();
    render(fragment, parser.lexer(protectMath(raw)));
    doc.replaceChildren(fragment);
  } catch {
    // Keep the original message readable even if a library fails to load.
    doc.style.whiteSpace = "pre-wrap";
  }

  const resize = () => { document.title = "dt-" + Math.ceil(doc.getBoundingClientRect().height); };
  // Some tablet keyboards replace WebView's selection menu. Signal a second
  // action in the app bar without putting any selected text into the title.
  let pending, selectionChange = 0;
  document.addEventListener("selectionchange", () => {
    clearTimeout(pending);
    if (!window.studySelectionEnabled) return;
    pending = setTimeout(() => {
      document.title = "dt-selection-" + (++selectionChange);
    }, document.getSelection()?.isCollapsed ? 350 : 130);
  });
  if (window.ResizeObserver) new ResizeObserver(resize).observe(doc);
  else window.addEventListener("resize", resize);
  if (document.fonts) document.fonts.ready.then(resize);
  resize();
})();
