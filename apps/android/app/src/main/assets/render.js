// Model output is only ever inserted as text. Never evaluate HTML from a chat.
(() => {
  const doc = document.getElementById("doc");
  const raw = doc.textContent;
  doc.replaceChildren();
  function put(el, tag, value) {
    const n = document.createElement(tag);
    n.textContent = value;
    el.append(n);
  }
  function inline(el, line) {
    const format = /(\*\*[^*\n]+\*\*|\x60[^\x60\n]+\x60)/g;
    for (const s of line.split(format)) {
      if (s.startsWith("**") && s.endsWith("**") && s.length > 4) put(el,"strong",s.slice(2,-2));
      else if (s.startsWith("\x60") && s.endsWith("\x60") && s.length > 2) put(el,"code",s.slice(1,-1));
      else el.append(document.createTextNode(s));
    }
  }
  raw.split(/\x60{3}[^\n]*\n/).forEach((part,i) => {
    if (i%2) { put(doc,"pre",part.replace(/\x60{3}$/,"")); return; }
    const heading = /^(#{1,4}) +(.+)$/gm;
    let start = 0;
    for (const m of part.matchAll(heading)) {
      inline(doc,part.slice(start,m.index));
      put(doc,m[1].length <= 2 ? "h2" : "h3",m[2]);
      start = m.index+m[0].length;
    }
    inline(doc,part.slice(start));
  });
  if (window.renderMathInElement) {
    window.renderMathInElement(doc, {
      delimiters: [
        {left:"$$",right:"$$",display:true},{left:"\\[",right:"\\]",display:true},
        {left:"\\(",right:"\\)",display:false},{left:"$",right:"$",display:false}
      ],
      trust:false,strict:"ignore",throwOnError:false,maxSize:20,maxExpand:500
    });
  }
  const resize = () => { document.title = "dt-" + Math.ceil(doc.getBoundingClientRect().height); };
  new ResizeObserver(resize).observe(doc);
  document.fonts.ready.then(resize);
  resize();
})();
