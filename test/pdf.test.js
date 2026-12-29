import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import * as pdf from '../src/pdf.js'

const {pdfAdapter} = pdf

// Minimal DOM double covering only what the adapter touches: element tree with the PDF.js / DSH
// markers verified in the installed 0.4.0-rc.1 sources, client rects supplied per node, and a
// window Range model whose geometry is the union of the item rects it covers.
class Node {
  constructor(tag, attrs = {}, rect = null) {
    this.tagName = tag.toUpperCase()
    this.attrs = attrs
    this.children = []
    this.parent = null
    this.text = ''
    this.style = {getPropertyValue: () => ''}
    this.hidden = false
    this.scrollHeight = 0; this.clientHeight = 0; this.scrollLeft = 0; this.scrollTop = 0
    this._rect = rect
  }
  get classList() { return {contains: c => (this.attrs.class ?? '').split(/\s+/).includes(c), add() {}} }
  get className() { return this.attrs.class ?? '' }
  get id() { return this.attrs.id ?? '' }
  get dataset() { const out = {}; for (const k of Object.keys(this.attrs)) if (k.startsWith('data-')) out[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = this.attrs[k]; return out }
  getAttribute(n) { return n in this.attrs ? this.attrs[n] : null }
  hasAttribute(n) { return n in this.attrs }
  setAttribute(n, v) { this.attrs[n] = String(v) }
  append(...nodes) { for (const n of nodes) { n.parent = this; this.children.push(n) } }
  get parentNode() { return this.parent }
  get parentElement() { return this.parent?.nodeType === 1 ? this.parent : null }
  get firstChild() { return this.children[0] ?? null }
  get lastChild() { return this.children[this.children.length - 1] ?? null }
  get textContent() { return this.nodeType === 3 ? this.text : this.text + this.children.map(c => c.textContent).join('') }
  set textContent(v) { this.text = v; this.children = [] }
  get childNodes() { return this.nodeType === 3 ? [] : this.children }
  get nextSibling() { if (!this.parent) return null; const i = this.parent.children.indexOf(this); return this.parent.children[i + 1] ?? null }
  get previousSibling() { if (!this.parent) return null; const i = this.parent.children.indexOf(this); return this.parent.children[i - 1] ?? null }
  get nodeType() { return this._type ?? 1 }
  set nodeType(v) { this._type = v }
  contains(o) { for (let n = o; n; n = n.parent) if (n === this) return true; return false }
  matches(selector) {
    // Strict like the DOM: a descendant combinator inside matches() is a SyntaxError.
    return selector.trim().split(/\s*,\s*/).some(part => { if (/\s+\S/.test(part.trim())) throw new SyntaxError('matches() takes no ancestor context: ' + part); return matchCompound(this, part) })
  }
  closest(selector) { for (let n = this; n; n = n.parent) if (n.matches(selector)) return n; return null }
  removeAttribute(n) { delete this.attrs[n] }
  querySelectorAll(selector) {
    const out = []
    const scoped = selector.startsWith(':scope > ')
    const chain = (scoped ? selector.slice(':scope > '.length) : selector).trim().split(/\s+/)
    // Descendants of `from` matching chain[i..]; with :scope the first segment is a direct child only.
    const descend = (from, i, directOnly) => {
      for (const child of from.children) {
        if (matchCompound(child, chain[i])) { if (i === chain.length - 1) out.push(child); else descend(child, i + 1, false) }
        if (!directOnly) descend(child, i, false)
      }
    }
    if (scoped) descend(this, 0, true)
    else descend(this, 0, false)
    return out
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }

  get ownerDocument() { return this._doc ?? null }
  getBoundingClientRect() { const r = this._rect ?? {left:0, top:0, width:0, height:0}; return {...r, right: r.left + r.width, bottom: r.top + r.height} }
  getClientRects() { const r = this.getBoundingClientRect(); return r.width || r.height ? [r] : [] }
}

// One compound selector: tag?, .class*, [attr], [attr=value]; role=presentation is unquoted in the host CSS.
function matchCompound(node, compound) {
  const m = compound.match(/^([a-z]+)?((?:\.[\w-]+|\[[^\]]+\])*)$/i)
  if (!m) return false
  if (m[1] && node.tagName !== m[1].toUpperCase()) return false
  for (const piece of m[2].match(/(?:\.[\w-]+|\[[^\]]+\])/g) ?? []) {
    if (piece[0] === '.') { if (!node.classList.contains(piece.slice(1))) return false; continue }
    const inner = piece.slice(1, -1).match(/^([\w-]+)(?:="?([^\]]*?)"?)?$/)
    if (!inner) return false
    const v = node.getAttribute(inner[1])
    if (v === null) return false
    if (inner[2] !== undefined && inner[2] !== '' && v !== inner[2]) return false
  }
  return true
}

// Whether a node matches a descendant chain like '.page[data-page-number]' or '.textLayer span[role=presentation]'.
function matchesChain(node, parts) {
  if (!matchCompound(node, parts[parts.length - 1])) return false
  let ancestor = node.parent
  for (let i = parts.length - 2; i >= 0; i--) {
    while (ancestor && !matchCompound(ancestor, parts[i])) ancestor = ancestor.parent
    if (!ancestor) return false
    ancestor = ancestor.parent
  }
  return true
}
// Boundary offset inside a text item for the Range double (same DOM semantics as the adapter's helper).
function offsetIn(point, span) {
  let node = point.node
  if (node.nodeType === 1) {
    if (node !== span && !span.contains(node)) return -1
    const anchor = node.childNodes[point.offset] ?? null
    let count = 0
    for (let child = span.firstChild; child; child = child.nextSibling) { if (child === anchor || (anchor && child.contains(anchor))) break; count += child.textContent.length }
    return count
  }
  if (!span.contains(node)) return -1
  let offset = point.offset
  for (let s = node.previousSibling; s; s = s.previousSibling) offset += s.textContent.length
  return offset
}

// A window with a Range class; a range over text spans cuts them by DOM containment.
function makeWindow() {
  class Range {
    constructor() { this.startContainer = null; this.startOffset = 0; this.endContainer = null; this.endOffset = 0; this._detached = false }
    get collapsed() { return this.startContainer === this.endContainer && this.startOffset === this.endOffset }
    get commonAncestorContainer() {
      // Like the DOM: the nearest ancestor ELEMENT containing both ends (a text node's own parent when it is the same node).
      for (let a = this.startContainer?.parent ?? null; a; a = a.parent) if (a.contains(this.startContainer) && a.contains(this.endContainer)) return a
      return null
    }
    setStart(n, o) { this.startContainer = n; this.startOffset = o }
    setEnd(n, o) { this.endContainer = n; this.endOffset = o }
    selectNodeContents(n) { this.startContainer = n; this.startOffset = 0; this.endContainer = n; this.endOffset = n.childNodes.length }
    intersectsNode(n) { const a = this.commonAncestorContainer; return !!a && a.contains(n) }
    compareBoundaryPoints(type, other) {
      // DOM Range compares this.end to other.start for START_TO_END (1).
      const mine = this._pos(type === 0 || type === 3 ? this.startContainer : this.endContainer, type === 0 || type === 3 ? this.startOffset : this.endOffset)
      const theirs = this._pos(type <= 1 ? other.startContainer : other.endContainer, type <= 1 ? other.startOffset : other.endOffset)
      return mine === theirs ? 0 : mine < theirs ? -1 : 1
    }
    detach() { this._detached = true }
    // Geometry/text of a cut range: split each covered text node's parent rect by character share.
    // [lo, hi) character bounds of this range inside each text node under its common ancestor.
    // Per text node under the common ancestor: the node and this range's LOCAL [lo, hi) character bounds.
    _covered() {
      const out = []
      const root = this.commonAncestorContainer
      if (!root) return out
      const all = []
      const walk = n => { if (n.nodeType === 3) all.push(n); else n.children.forEach(walk) }
      walk(root)
      const start = this._pos(this.startContainer, this.startOffset), end = this._pos(this.endContainer, this.endOffset)
      const lo0 = Math.min(start, end), hi0 = Math.max(start, end)
      for (const tn of all) {
        const a = this._pos(tn, 0), b = a + tn.textContent.length
        const lo = Math.max(a, lo0) - a, hi = Math.min(b, hi0) - a
        if (hi > lo) out.push({tn, lo, hi})
      }
      return out
    }
    // Flat text offset of a boundary point in document order (shared by compareBoundaryPoints).
    _pos(container, offset) {
      const flat = n => { let before = 0; let r = n.nodeType === 3 ? n.parent : n; while (r.parent) r = r.parent; const root = r;
        const w = x => { if (x === n) return true; if (x.nodeType === 3) { before += x.textContent.length; return false } for (const c of x.children) if (w(c)) return true; return false };
        w(root); return before }
      if (container.nodeType === 3) return flat(container) + offset
      const child = container.childNodes[offset]
      if (child) return flat(child)
      const last = container.lastChild
      return last ? flat(last) + last.textContent.length : flat(container)
    }
    toString() { return this._covered().map(c => c.tn.textContent.slice(c.lo, c.hi)).join('') }
    getClientRects() {
      return this._covered().map(({tn, lo, hi}) => { const r = tn.parent.getBoundingClientRect(); const n = tn.textContent.length; const x = r.left + r.width * lo / n; return {left:x, top:r.top, width:r.width * (hi - lo) / n, height:r.height, right:x + r.width * (hi - lo) / n, bottom:r.bottom} })
    }
  }
  const win = {Range}
  return win
}

// Build a DSH PDF preview tree: root > section[data-document-zoom-frame] > div[data-document-zoom-scrollport]
//   > div[data-pdf-preview] > div.page[data-page-number][data-loaded] > .canvasWrapper > canvas, .textLayer > span
function build({pages = 2, port = {left:100, top:50, width:400, height:300}, pageWidth = 400, pageHeight = 500, gap = 12, withText = true, rotation = 0, ext = 'pdf', renderer = 'pdf', scrollTop = 0} = {}) {
  const win = makeWindow()
  const doc = new Node('document')
  const root = new Node('div', {'data-textpreview-body': ''})
  doc.append(root)
  // ownerDocument.defaultView is the Range/Selection source the adapter reads.
  const attachDoc = node => { node._doc = doc; node.children.forEach(attachDoc) }
  doc.defaultView = win
  doc.createRange = () => new win.Range()
  const frame = new Node('section', {'data-document-zoom-frame': '', 'data-document-zoom-mode': 'fixed'})
  const scrollport = new Node('div', {'data-document-zoom-scrollport': ''}, port)
  scrollport.scrollTop = scrollTop
  const preview = new Node('div', {'data-pdf-preview': '', class: 'body'})
  root.append(frame); frame.append(scrollport); scrollport.append(preview)
  const pageNodes = []
  for (let i = 1; i <= pages; i++) {
    // The page div carries a 12px transparent border-inline in the host; the wrapper is the real page box.
    const top = port.top + i * 20 - scrollTop + (i - 1) * (pageHeight + gap)
    const pageRect = {left:port.left - 12, top:top - 0, width:pageWidth + 24, height:pageHeight}
    const page = new Node('div', {'data-page-number': String(i), 'data-loaded': '', role: 'region', class: 'page'}, {...pageRect, right: pageRect.left + pageRect.width, bottom: pageRect.top + pageRect.height})
    const wrapperRect = {left:port.left, top, width:pageWidth, height:pageHeight, right: port.left + pageWidth, bottom: top + pageHeight}
    const wrapper = new Node('div', {class: 'canvasWrapper'}, wrapperRect)
    const canvas = new Node('canvas', {}, wrapperRect)
    canvas.getContext = () => null
    // Like a real PDF.js bitmap the canvas carries a pixel size (device pixels, here 1x).
    canvas.width = pageWidth; canvas.height = pageHeight
    wrapper.append(canvas)
    page.append(wrapper)
    const spans = []
    if (withText) {
      const layer = new Node('div', {class: 'textLayer', 'data-main-rotation': String(rotation)}, wrapperRect)
      // Three text items in two lines; item rects are already in client coordinates (PDF.js transforms on screen).
      const items = [
        {x: 10, y: 30, w: 150, h: 14, t: 'First line '},
        {x: 165, y: 30, w: 120, h: 14, t: 'continues'},
        {x: 10, y: 60, w: 200, h: 14, t: 'Second line'},
      ]
      for (const it of items) {
        const r = {left: wrapperRect.left + it.x, top: wrapperRect.top + it.y, width: it.w, height: it.h, right: wrapperRect.left + it.x + it.w, bottom: wrapperRect.top + it.y + it.h}
        const span = new Node('span', {role: 'presentation'}, r)
        { const tn = new Node('#text', {}, r); tn.nodeType = 3; tn.textContent = it.t; span.append(tn) }
        layer.append(span)
        spans.push(span)
      }
      page.append(layer)
    }
    preview.append(page)
    pageNodes.push({page, wrapper, canvas, spans, rect: wrapperRect})
  }
  attachDoc(root)
  return {win, doc, root, frame, scrollport, preview, pages: pageNodes,
    target: {root, renderer, ext, name: 'x.' + ext, path: '/x/x.' + ext}}
}

function rangeFrom(win, startSpan, startOffset, endSpan, endOffset) {
  // A real drag selection starts and ends inside text nodes; PDF.js text items hold one text node each.
  const r = new win.Range()
  r.setStart(startSpan.firstChild, startOffset)
  r.setEnd(endSpan.firstChild, endOffset)
  return r
}

test('the adapter is a plain ES module export with the shared shape and no DOM access on import', () => {
  assert.deepEqual(Object.keys(pdf), ['pdfAdapter'])
  assert.equal(pdfAdapter.id, 'pdf')
  for (const name of ['match', 'modes', 'select', 'hint', 'canCapture', 'stamp', 'surface']) assert.equal(typeof pdfAdapter[name], 'function', name)
  // Loading under Node with no window at all must not throw, and every entry degrades to a warning.
  assert.equal(pdfAdapter.match({renderer: 'pdf', ext: 'pdf'}), false)
  assert.deepEqual(pdfAdapter.modes({}), ['region', 'element'])
  assert.equal(pdfAdapter.surface({}), undefined)
  assert.equal(pdfAdapter.canCapture({}), false)
  assert.equal(pdfAdapter.stamp({}), 'none')
  assert.match(pdfAdapter.hint({}), /PDF/)
  for (const kind of ['region', 'element', 'text', 'cell']) assert.match(pdfAdapter.select({}, {kind}).warning, /尚未就绪/)
})

test('match accepts the PDF renderer and the Office PDF fallback, and nothing else', () => {
  const built = build()
  const {target} = built
  assert.equal(pdfAdapter.match(target), true)
  for (const ext of ['doc', 'docx', 'ppt', 'pptx']) {
    assert.equal(pdfAdapter.match({...target, renderer: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', ext}), true, ext)
  }
  assert.equal(pdfAdapter.match({...target, renderer: 'excel'}), false)
  assert.equal(pdfAdapter.match({...target, renderer: undefined}), false)
  assert.equal(pdfAdapter.match({renderer: 'pdf'}), false)
  // A PDF body without any page yet is not ready to be selected.
  const empty = build()
  empty.preview.children = []
  assert.equal(pdfAdapter.match(empty.target), false)
})

test('modes, hint and surface follow the real host markers', () => {
  const built = build()
  assert.deepEqual(pdfAdapter.modes(built.target), ['region', 'element', 'text'])
  assert.equal(pdfAdapter.surface(built.target), built.scrollport)
  assert.match(pdfAdapter.hint(built.target), /^PDF（共 2 页）/)
  const scanned = build({withText: false})
  assert.deepEqual(pdfAdapter.modes(scanned.target), ['region', 'element'])
  assert.match(pdfAdapter.hint(scanned.target), /尚无可用文字层/)
  assert.match(pdfAdapter.hint({...built.target, ext: 'pptx'}), /^PowerPoint/)
})

test('region selection is clipped to the scrollport picture and normalized against the canvas box, not the bordered .page', () => {
  const built = build()
  // A drag that starts inside page 1 and runs past the right edge of the scrollport.
  const selection = pdfAdapter.select(built.target, {kind: 'region', rect: {x: 110, y: 80, width: 450, height: 100}})
  assert.equal(selection.kind, 'region')
  assert.equal(selection.space, 'client')
  // Right edge clamps to the scrollport (100 + 400 = 500).
  assert.deepEqual(selection.rect, {x: 110, y: 80, width: 390, height: 100})
  assert.equal(selection.page, 1)
  const box = built.pages[0].rect
  assert.deepEqual(selection.position, {x: 10, y: 80 - box.top, width: 390, height: 100})
  assert.deepEqual(selection.normalized, {x: 10 / box.width, y: (80 - box.top) / box.height, width: 390 / box.width, height: 100 / box.height})
  assert.deepEqual(selection.details, [{页: 1, 位置: selection.position, 归一化: selection.normalized}])
  assert.equal(selection.sources.length, 1)
  assert.equal(selection.sources[0].node, built.pages[0].canvas)
  assert.deepEqual(selection.sources[0].rect, {x: 110, y: 80, width: 390, height: 100})
  assert.deepEqual(selection.sources[0].bounds, {x: box.left, y: box.top, width: box.width, height: box.height})
  assert.equal(selection.warning, undefined)
})

test('a region spanning two pages clips each page to its own part instead of normalizing the whole box on both', () => {
  const built = build({pageHeight: 200, gap: 12, port: {left: 100, top: 50, width: 400, height: 600}})
  const first = built.pages[0].rect, second = built.pages[1].rect
  // Box starts 50px above the end of page 1 and ends 60px into page 2.
  const y0 = first.top + first.height - 50
  const box = {x: 120, y: y0, width: 200, height: 50 + (second.top - (first.top + first.height)) + 60}
  const selection = pdfAdapter.select(built.target, {kind: 'region', rect: box})
  assert.equal(selection.page, 1)
  assert.equal(selection.details.length, 2, 'both pages are listed')
  assert.equal(selection.details[0].页, 1)
  assert.equal(selection.details[1].页, 2)
  // Page 1 keeps only its bottom 50px; page 2 keeps only its top 60px.
  assert.equal(selection.details[0].位置.height, 50)
  assert.equal(selection.details[0].位置.y, first.height - 50)
  assert.equal(selection.details[1].位置.height, 60)
  assert.equal(selection.details[1].位置.y, 0)
  assert.equal(selection.details[1].归一化.y, 0)
  assert.ok(Math.abs(selection.details[1].归一化.height - 60 / second.height) < 1e-9)
  assert.equal(selection.sources.length, 2)
  assert.deepEqual(selection.sources.map(s => s.node), [built.pages[0].canvas, built.pages[1].canvas])
  assert.equal(selection.sources[0].rect.height, 50)
  assert.equal(selection.sources[1].rect.height, 60)
  // The page gap between them is not part of any page and must not be captured.
  assert.equal(selection.sources[0].rect.y + selection.sources[0].rect.height <= selection.sources[1].rect.y, true)
  assert.match(selection.warning, /跨越 2 页/)
  // The top-level rect is the union the user drew, clipped to the picture.
  assert.equal(selection.rect.height, box.height)
  built.pages[1].canvas.getContext=undefined
  const incomplete=pdfAdapter.select(built.target,{kind:'region',rect:box})
  assert.equal(incomplete.sources.length,0,'never attach only one of two requested pages')
  assert.equal(incomplete.details.length,2)
})

test('text selection within one page reports exact item rects, the selected text and disjoint crops', () => {
  const built = build()
  const s = built.pages[0].spans
  // Select from the middle of the first item to the end of the second item on the same line.
  const range = rangeFrom(built.win, s[0], 6, s[1], 9)
  const selection = pdfAdapter.select(built.target, {kind: 'text', range})
  assert.equal(selection.kind, 'text')
  assert.equal(selection.page, 1)
  assert.equal(selection.text, 'line continues')
  const box = built.pages[0].rect
  // "line " is the right 5/11 of the first item (x 110 + 150*6/11 = 191.8); "continues" is the whole second item (265..385).
  const partX = box.left + 10 + 150 * 6 / 11
  assert.equal(selection.rect.x, Math.round(partX))
  assert.equal(selection.rect.y, box.top + 30)
  assert.equal(selection.rect.width, Math.round(box.left + 165 + 120 - partX))
  assert.equal(selection.rect.height, 14)
  assert.equal(selection.details.length, 1)
  assert.equal(selection.details[0].页, 1)
  assert.deepEqual(selection.normalized, {x:(partX - box.left) / box.width, y: 30 / box.height, width:(box.left + 285 - partX) / box.width, height: 14 / box.height})
  assert.equal(selection.sources.length, 2)
  assert.equal(selection.sources[0].node, built.pages[0].canvas)
  assert.ok(selection.sources[0].rect.x+selection.sources[0].rect.width < selection.sources[1].rect.x)
  assert.equal(selection.warning, undefined)
})

test('a text range across pages lists each page with its own part and one canvas source per page', () => {
  const built = build({pageHeight: 150, port: {left: 100, top: 50, width: 400, height: 800}})
  const a = built.pages[0].spans, b = built.pages[1].spans
  const range = rangeFrom(built.win, a[2], 0, b[0], 5)
  const selection = pdfAdapter.select(built.target, {kind: 'text', range})
  // One page's text per line: the host never merges pages into a single run.
  assert.equal(selection.text, 'Second line\nFirst')
  assert.equal(selection.details.length, 2)
  assert.deepEqual(selection.details.map(d => d.页), [1, 2])
  assert.equal(selection.sources.length, 2)
  assert.deepEqual(selection.sources.map(s => s.node), [built.pages[0].canvas, built.pages[1].canvas])
  // Each source is cropped to that page's own text part, never to the whole union box.
  assert.equal(selection.sources[0].rect.height, 14)
  assert.equal(selection.sources[1].rect.height, 14)
  assert.notEqual(selection.sources[0].rect.y, selection.sources[1].rect.y)
  assert.match(selection.warning, /跨越 2 页/)
})

test('text outside the visible scrollport is refused, and a partially visible selection is clipped and flagged', () => {
  const built = build({port: {left: 100, top: 50, width: 400, height: 120}})
  const s = built.pages[0].spans
  // Page 2 is far below the 120px tall scrollport.
  const hidden = pdfAdapter.select(built.target, {kind: 'text', range: rangeFrom(built.win, built.pages[1].spans[0], 0, built.pages[1].spans[1], 4)})
  assert.match(hidden.warning, /不在可见范围内/)
  // Page 1 spans y = top+30..44 and top+60..74; the scrollport ends at top + 120 so both lines fit; shrink it.
  // Picture 50..108: line 1 spans 100..114, so its bottom 6px are cut off and flagged; line 2 is entirely outside.
  const partial = build({port: {left: 100, top: 50, width: 400, height: 58}})
  const sel = pdfAdapter.select(partial.target, {kind: 'text', range: rangeFrom(partial.win, partial.pages[0].spans[0], 0, partial.pages[0].spans[2], 11)})
  assert.equal(sel.details.length, 1)
  assert.equal(sel.rect.y + sel.rect.height, 108, 'clipped to the scrollport bottom')
  assert.equal(sel.sources[0].rect.y + sel.sources[0].rect.height, 108)
  assert.match(sel.warning, /可见范围外/)
})

test('extractText=false keeps geometry but never reads the selected text', () => {
  const built = build()
  const s = built.pages[0].spans
  const range = rangeFrom(built.win, s[0], 0, s[1], 9)
  const off = pdfAdapter.select(built.target, {kind: 'text', range}, {extractText: false})
  assert.equal(off.text, undefined)
  assert.equal(off.page, 1)
  assert.equal(off.details.length, 1)
  assert.equal(off.sources.length, 2)
  assert.match(off.warning, /已关闭文字提取/)
  const on = pdfAdapter.select(built.target, {kind: 'text', range}, {extractText: true})
  assert.equal(typeof on.text, 'string')
  assert.equal(on.warning, undefined)
  // An element click on a text item honours the same switch.
  const el = pdfAdapter.select(built.target, {kind: 'element', element: s[0]}, {extractText: false})
  assert.equal(el.text, undefined)
})

test('element selection: a text item, the whole page, and non-content nodes', () => {
  const built = build()
  const item = pdfAdapter.select(built.target, {kind: 'element', element: built.pages[0].spans[1]})
  assert.equal(item.text, 'continues')
  assert.deepEqual(item.rect, {x: built.pages[0].rect.left + 165, y: built.pages[0].rect.top + 30, width: 120, height: 14})
  assert.equal(item.sources[0].node, built.pages[0].canvas)
  const whole = pdfAdapter.select(built.target, {kind: 'element', element: built.pages[0].canvas})
  const box = built.pages[0].rect
  // The page is taller than the 300px scrollport picture (y 50..350): the whole page clips to its visible 280px.
  const visibleHeight = 350 - box.top
  assert.deepEqual(whole.rect, {x: box.left, y: box.top, width: box.width, height: visibleHeight})
  assert.deepEqual(whole.normalized, {x: 0, y: 0, width: 1, height: visibleHeight / box.height})
  assert.deepEqual(whole.details, [{页: 1, 位置: {x: 0, y: 0, width: box.width, height: visibleHeight}, 归一化: {x: 0, y: 0, width: 1, height: visibleHeight / box.height}}])
  // The root itself, the scrollport and annotation nodes are not addressable content.
  assert.match(pdfAdapter.select(built.target, {kind: 'element', element: built.root}).warning, /请点选/)
  const annotation = new Node('a', {class: 'annotationLayer'}, built.pages[0].rect)
  built.pages[0].page.append(annotation)
  assert.match(pdfAdapter.select(built.target, {kind: 'element', element: annotation}).warning, /请点选/)
})

test('rotation only annotates: normalized coordinates stay in the rotated page box as seen on screen', () => {
  // A 90° page: PDF.js swaps the wrapper's width/height and rotates the text layer with CSS; client
  // rects are final, so a selection normalizes against the wrapper exactly like an upright page.
  const built = build({pageWidth: 300, pageHeight: 200, rotation: 90})
  const sel = pdfAdapter.select(built.target, {kind: 'element', element: built.pages[0].spans[0]})
  assert.equal(sel.details.length, 2)
  assert.equal(sel.details[0].页, 1)
  assert.equal(sel.details[1].旋转, 90)
  assert.deepEqual(sel.normalized, {x: 10 / 300, y: 30 / 200, width: 150 / 300, height: 14 / 200})
  assert.equal(sel.sources.length, 1)
})

test('Word and PowerPoint fallbacks name their source and map slides to pages', () => {
  const word = build({ext: 'docx', renderer: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office'})
  const w = pdfAdapter.select(word.target, {kind: 'element', element: word.pages[0].canvas})
  assert.equal(w.slide, undefined)
  assert.equal(w.details.at(-1).来源, '由 Word 转换的 PDF 预览')
  const ppt = build({ext: 'pptx', renderer: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', port: {left: 100, top: 50, width: 400, height: 1200}})
  const p = pdfAdapter.select(ppt.target, {kind: 'element', element: ppt.pages[1].canvas})
  assert.equal(p.page, 2)
  assert.equal(p.slide, 2)
  assert.equal(p.details.at(-1).来源, '由 PowerPoint 转换的 PDF 预览')
})

test('cell mode is refused with a Chinese explanation and unknown gestures degrade', () => {
  const built = build()
  assert.match(pdfAdapter.select(built.target, {kind: 'cell'}).warning, /无单元格/)
  assert.match(pdfAdapter.select(built.target, {kind: 'region'}).warning, /未识别/)
  assert.match(pdfAdapter.select(built.target, {kind: 'region', rect: {x: 10, y: 10, width: 1, height: 1}}).warning, /过小|超出/)
  assert.match(pdfAdapter.select(built.target, {kind: 'page', rect: {x: 110, y: 80, width: 40, height: 40}}).warning, /不支持/)
})

test('stamp follows zoom, scroll and nearby page layout, and ignores far pages that lazy-load later', () => {
  const built = build({pages: 6, port: {left: 100, top: 50, width: 400, height: 300}})
  const before = pdfAdapter.stamp(built.target)
  assert.equal(typeof before, 'string')
  // Same state, same stamp.
  assert.equal(pdfAdapter.stamp(built.target), before)
  // A far page (page 6, far below the viewport) finishing its lazy load must not change the stamp.
  built.pages[5].page.removeAttribute('data-loaded')
  const lazy = pdfAdapter.stamp(built.target)
  built.pages[5].page.setAttribute('data-loaded', '')
  assert.equal(pdfAdapter.stamp(built.target), lazy)
  assert.equal(before, lazy)
  // A visible page failing changes it.
  built.pages[0].page.setAttribute('data-pdf-page-failed', '')
  const failed = pdfAdapter.stamp(built.target)
  assert.notEqual(failed, before)
  built.pages[0].page.removeAttribute('data-pdf-page-failed')
  // Scrolling changes it.
  built.scrollport.scrollTop = 40
  const scrolled = pdfAdapter.stamp(built.target)
  assert.notEqual(scrolled, before)
  // Zoom: the frame's --document-zoom variable and mode are part of the stamp.
  built.frame.style.getPropertyValue = name => name === '--document-zoom' ? '1.25' : ''
  assert.notEqual(pdfAdapter.stamp(built.target), scrolled)
})

test('canCapture requires a painted canvas somewhere on a loaded page', () => {
  const built = build()
  assert.equal(pdfAdapter.canCapture(built.target), true)
  built.pages[0].wrapper.children = []
  built.pages[1].wrapper.children = []
  assert.equal(pdfAdapter.canCapture(built.target), false)
})

// During a PDF.js redraw the previous canvas stays in .canvasWrapper until the new one is first
// shown (PDFPageView.#showCanvas: prevCanvas.replaceWith(canvas)); the old bitmap is zeroed only
// on replacement. The adapter must attach the live bitmap, never the stale one.
function withStaleCanvas(page) {
  const stale = new Node('canvas', {}, page.rect)
  stale.width = 0; stale.height = 0
  page.wrapper.children = [stale, page.canvas]
  return stale
}

test('a stale zero-sized canvas kept during redraw is never the capture source', () => {
  const built = build()
  const stale = withStaleCanvas(built.pages[0])
  const el = pdfAdapter.select(built.target, {kind: 'element', element: built.pages[0].spans[0]})
  assert.equal(el.sources.length, 1)
  assert.equal(el.sources[0].node, built.pages[0].canvas)
  const region = pdfAdapter.select(built.target, {kind: 'region', rect: {x: 110, y: 80, width: 100, height: 100}})
  assert.equal(region.sources.length, 1)
  assert.equal(region.sources[0].node, built.pages[0].canvas)
  assert.equal(pdfAdapter.canCapture(built.target), true)
  // A page whose only canvas has no pixels cannot be captured, even though the element exists.
  built.pages[0].wrapper.children = [stale]
  built.pages[1].wrapper.children = []
  assert.equal(pdfAdapter.canCapture(built.target), false)
  const none = pdfAdapter.select(built.target, {kind: 'element', element: built.pages[0].spans[0]})
  // No picture is attached when the page has no painted bitmap: an empty source list makes the
  // capture layer produce nothing, and the selection never falls back to another page's bitmap.
  assert.deepEqual(none.sources, [], 'no picture is attached when the page has no painted bitmap')
  assert.equal(none.text, 'First line ', 'the text itself is still reported')
  assert.equal(none.warning, undefined)
})

test('stamp changes when a page rotates or its bitmap is replaced, so an old capture is not reused', () => {
  const built = build()
  const before = pdfAdapter.stamp(built.target)
  // PDF.js sets data-main-rotation on the text layer only when the page is rotated (setLayerDimensions).
  built.pages[0].page.querySelector(':scope > .textLayer').setAttribute('data-main-rotation', '90')
  const rotated = pdfAdapter.stamp(built.target)
  assert.notEqual(rotated, before)
  built.pages[0].page.querySelector(':scope > .textLayer').setAttribute('data-main-rotation', '180')
  assert.notEqual(pdfAdapter.stamp(built.target), rotated)
  // A far page rotating does not matter.
  const far = build({pages: 6, port: {left: 100, top: 50, width: 400, height: 300}})
  const farBefore = pdfAdapter.stamp(far.target)
  far.pages[5].page.querySelector(':scope > .textLayer').setAttribute('data-main-rotation', '90')
  assert.equal(pdfAdapter.stamp(far.target), farBefore)
})

test('text mode is offered only while some loaded page shows its text layer', () => {
  const built = build()
  // TextLayerBuilder.hide() sets hidden on the layer while a zoom re-layout is in progress.
  const layers = built.pages.map(p => p.page.querySelector(':scope > .textLayer'))
  layers[1].hidden = true
  assert.deepEqual(pdfAdapter.modes(built.target), ['region', 'element', 'text'])
  layers[0].hidden = true
  assert.deepEqual(pdfAdapter.modes(built.target), ['region', 'element'])
  assert.match(pdfAdapter.hint(built.target), /尚无可用文字层/)
  layers[0].hidden = false
  assert.deepEqual(pdfAdapter.modes(built.target), ['region', 'element', 'text'])
})

test('a page whose text layer is hidden during re-layout is reported as not visible, never dropped silently', () => {
  const built = build({pageHeight: 150, port: {left: 100, top: 50, width: 400, height: 800}})
  const a = built.pages[0].spans, b = built.pages[1].spans
  const range = rangeFrom(built.win, a[2], 0, b[0], 5)
  const whole = pdfAdapter.select(built.target, {kind: 'text', range})
  assert.equal(whole.text, 'Second line\nFirst')
  assert.equal(whole.details.length, 2)
  // Page 2 is on screen but PDF.js has hidden its text layer: the user's selection still reaches
  // it, so the page counts as part of the selection, only without a locatable text run there.
  built.pages[1].page.querySelector(':scope > .textLayer').hidden = true
  const s = pdfAdapter.select(built.target, {kind: 'text', range})
  assert.equal(s.text, 'Second line')
  assert.deepEqual(s.details.map(d => d.页), [1])
  assert.equal(s.sources.length, 1)
  assert.match(s.warning, /第 2 页.*文字层|文字层.*第 2 页/)
  assert.doesNotMatch(s.warning, /跨越 2 页/)
})

test('high-DPI and zoomed canvases stay in CSS client coordinates; device pixels are the capture layer\'s job', () => {
  // A 2x canvas shows 800x1000 device pixels in a 400x500 CSS box; the adapter must not
  // normalise against device pixels or leak the ratio into sources.
  const built = build({pageWidth: 400, pageHeight: 500})
  for (const p of built.pages) { p.canvas.width = 800; p.canvas.height = 1000 }
  const s = pdfAdapter.select(built.target, {kind: 'element', element: built.pages[0].spans[1]})
  const box = built.pages[0].rect
  assert.deepEqual(s.normalized, {x: 165 / box.width, y: 30 / box.height, width: 120 / box.width, height: 14 / box.height})
  assert.deepEqual(s.sources[0].bounds, {x: box.left, y: box.top, width: box.width, height: box.height})
  assert.deepEqual(s.sources[0].rect, {x: box.left + 165, y: box.top + 30, width: 120, height: 14})
  // Zoom: PDF.js re-lays the text items in client coordinates; a 2x zoomed page is just bigger.
  const zoomed = build({pageWidth: 800, pageHeight: 1000, port: {left: 100, top: 50, width: 900, height: 1200}})
  const z = pdfAdapter.select(zoomed.target, {kind: 'element', element: zoomed.pages[0].spans[0]})
  assert.deepEqual(z.normalized, {x: 10 / 800, y: 30 / 1000, width: 150 / 800, height: 14 / 1000})
  // The frame's zoom variable does not alter geometry: client rects are already final.
  zoomed.frame.style.getPropertyValue = name => name === '--document-zoom' ? '2' : ''
  assert.deepEqual(pdfAdapter.select(zoomed.target, {kind: 'element', element: zoomed.pages[0].spans[0]}).normalized, z.normalized)
})

test('multi-line and multi-paragraph selections cut every text run separately and keep the paragraph breaks', () => {
  const built = build()
  const s = built.pages[0].spans
  // Two lines of one paragraph plus an empty line: PDF.js emits one item per line.
  const gap = new Node('br', {}, {left: 110, top: 84, width: 0, height: 14, right: 110, bottom: 98})
  built.pages[0].page.querySelector(':scope > .textLayer').append(gap)
  const third = new Node('span', {role: 'presentation'}, {left: 110, top: 90, width: 200, height: 14, right: 310, bottom: 104})
  { const tn = new Node('#text', {}, {}); tn.nodeType = 3; tn.textContent = 'Third line'; third.append(tn) }
  built.pages[0].page.querySelector(':scope > .textLayer').append(third)
  const sel = pdfAdapter.select(built.target, {kind: 'text', range: rangeFrom(built.win, s[0], 0, third, 10)})
  assert.equal(sel.text, 'First line continuesSecond lineThird line')
  // One crop per text run: three lines, the first line split in two items.
  assert.equal(sel.sources.length, 4)
  assert.deepEqual(sel.sources.map(x => x.rect.height), [14, 14, 14, 14])
  assert.deepEqual(sel.sources.map(x => x.rect.y), [s[0].getBoundingClientRect().top, s[1].getBoundingClientRect().top, s[2].getBoundingClientRect().top, 104 - 14])
  // Every crop lies inside the page box and inside the overall selection rect.
  const box = built.pages[0].rect
  for (const src of sel.sources) {
    assert.ok(src.rect.x >= box.left && src.rect.y >= box.top && src.rect.x + src.rect.width <= box.left + box.width && src.rect.y + src.rect.height <= box.top + box.height)
    assert.ok(src.rect.x >= sel.rect.x && src.rect.y >= sel.rect.y && src.rect.x + src.rect.width <= sel.rect.x + sel.rect.width + 1 && src.rect.y + src.rect.height <= sel.rect.y + sel.rect.height + 1)
  }
  assert.equal(sel.warning, undefined)
})

test('scanned pages: no text layer means region mode only, and a text gesture falls back to a clear warning', () => {
  const scanned = build({withText: false})
  assert.deepEqual(pdfAdapter.modes(scanned.target), ['region', 'element'])
  // A text gesture over a scanned page cannot be honoured: no text, no picture.
  const r = new scanned.win.Range(); r.setStart(scanned.pages[0].canvas, 0); r.setEnd(scanned.pages[0].canvas, 0)
  assert.match(pdfAdapter.select(scanned.target, {kind: 'text', range: r}).warning, /请先在 PDF 中选中文字/)
  // Region still works and attaches the page bitmap.
  const region = pdfAdapter.select(scanned.target, {kind: 'region', rect: {x: 110, y: 80, width: 100, height: 100}})
  assert.equal(region.sources[0].node, scanned.pages[0].canvas)
  // Mixed: page 1 has text, page 2 is scanned; a drag from page 1 text into page 2's empty area
  // ends on the page div and yields only page 1's text, without inventing page 2 content.
  const mixed = build({pageHeight: 150, port: {left: 100, top: 50, width: 400, height: 800}})
  mixed.pages[1].page.children = mixed.pages[1].page.children.filter(c => c.className !== 'textLayer')
  const r2 = new mixed.win.Range(); r2.setStart(mixed.pages[0].spans[2].firstChild, 0); r2.setEnd(mixed.pages[1].page, 1)
  const m = pdfAdapter.select(mixed.target, {kind: 'text', range: r2})
  assert.equal(m.text, 'Second line')
  assert.deepEqual(m.details.map(d => d.页), [1])
})

test('adapter source has no code loading, network, storage, PDF bytes or form value access', () => {
  const source = readFileSync(new URL('../src/pdf.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /\b(?:eval|Function|import|require|fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage)\b/u)
  assert.doesNotMatch(source, /\.(?:value|defaultValue|checked|cookie|innerHTML|outerHTML|toDataURL|getImageData)\b/u)
  assert.doesNotMatch(source, /pdfjsLib|PDFDocumentProxy|getDocument|getTextContent/u)
  // Build contract: single-line imports only, no default export, top-level names prefixed pdf/PDF.
  assert.doesNotMatch(source, /^export default/m)
  assert.doesNotMatch(source, /^import\s+\{/m)
  for (const m of source.matchAll(/^(?:const|let|function|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    assert.match(m[1], /^(?:pdf[A-Z]\w*|PDF_[A-Z_]+|[a-z]+(?:[A-Z]\w*)?)$/u, 'top-level name ' + m[1] + ' should be module-prefixed or camelCase helper')
  }
})

test('PDF and Word fallback: optional adjacent runs are bounded and rotation travels with text',()=>{
  const b=build({ext:'docx',rotation:90}), item=b.pages[0].spans[1]
  const range=rangeFrom(b.win,item,0,item,item.textContent.length)
  const pick=extractText=>pdfAdapter.select(b.target,{kind:'text',range},{extractText,includeContext:true,contextLength:40})
  const s=pick(true);assert.match(s.context,/First line/);assert.ok(s.context.length<=40)
  assert.equal(s.details[0].旋转,90);assert.equal(pick(false).context,undefined)
})
test('a canvas with even one zero dimension cannot be used for capture',()=>{
  const b=build({pages:1});b.pages[0].wrapper.children[0].width=0;assert.equal(pdfAdapter.canCapture(b.target),false)
})

test('a partially visible PDF range cannot quote a hidden line as visible text or context',()=>{
  const b=build({port:{left:100,top:50,width:400,height:68}}), s=b.pages[0].spans
  const range=rangeFrom(b.win,s[0],0,s[2],11)
  const sel=pdfAdapter.select(b.target,{kind:'text',range},{includeContext:true})
  assert.equal(sel.text,'First line continues');assert.equal(sel.context,undefined)
  assert.equal(sel.rect.height,14);assert.equal(sel.sources.length,2);assert.match(sel.warning,/可见范围外/)
})
test('a clipped glyph run cannot supply the rest of the line as original text',()=>{
  const b=build({port:{left:100,top:50,width:99,height:180}}), item=b.pages[0].spans[0]
  for(const g of [{kind:'element',element:item},{kind:'text',range:rangeFrom(b.win,item,0,item,11)}]) {
    const s=pdfAdapter.select(b.target,g,{includeContext:true})
    assert.equal(s.rect.width,89);assert.equal(s.text,undefined);assert.equal(s.context,undefined);assert.match(s.warning,/可见范围外/)
  }
})
test('point selection and adjacent context exclude hidden PDF text while zooming',()=>{
  const b=build(),[a,item]=b.pages[0].spans
  a.hidden=true
  const sel=()=>pdfAdapter.select(b.target,{kind:'element',element:item},{includeContext:true})
  assert.equal(sel().context,'Second line')
  item.parent.hidden=true;assert.equal(sel().rect,undefined);assert.equal(sel().text,undefined)
})
test('a region cannot silently omit a loading or failed page from a multi-page crop',()=>{
  for (const state of ['loading','failed']) {
    const b=build({pageHeight:120}), page=b.pages[1].page
    if(state==='loading') page.removeAttribute('data-loaded');else page.setAttribute('data-pdf-page-failed','')
    const select=height=>pdfAdapter.select(b.target,{kind:'region',rect:{x:140,y:150,width:80,height}})
    assert.equal(select(20).sources.length,1)
    const invalid=select(110);assert.equal(invalid.rect,undefined);assert.match(invalid.warning,/渲染/)
  }
})
