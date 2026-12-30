import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {textAdapter} from '../src/text.js'

// Minimal DOM double mirroring the installed 0.4.0-rc.1 structure:
// [data-textpreview-body] > [data-textpreview-plain] > pre[data-textpreview-page] > div[data-textpreview-line]
// [data-textpreview-body] > [data-code-viewer] > .cm-editor > .cm-scroller > (.cm-gutters, .cm-content > .cm-line)
// [data-textpreview-body] > [data-document-markdown] > div.markdown > (p, .md-code-block > [data-code-block-content] > pre > code > span.line)
class TextElement {
  constructor(tag, attrs = {}, rect = {}) {
    this.nodeType = 1
    this.localName = tag
    this.tagName = tag.toUpperCase()
    this.attrs = attrs
    this.children = []
    this.parentElement = null
    this.ownerDocument = null
    this.rect = {left:0, top:0, width:0, height:0, ...rect}
    this.classList = {contains: c => (this.attrs.class || '').split(/\s+/).includes(c)}
  }
  get className() { return this.attrs.class || '' }
  get nextElementSibling() {
    const nodes=this.parentElement?.children || []
    return nodes[nodes.indexOf(this)+1] || null
  }
  get id() { return this.attrs.id || '' }
  getAttribute(name) { return name in this.attrs ? String(this.attrs[name]) : null }
  hasAttribute(name) { return name in this.attrs }
  setAttribute(name, value) { this.attrs[name] = value }
  get textContent() {
    if (this.nodeType === 3) return this.data
    return this.children.map(c => c.textContent).join('')
  }
  append(...nodes) { for (const n of nodes) { n.parentElement = this; this.ownerDocument && (n.ownerDocument = this.ownerDocument); this.children.push(n) } }
  getBoundingClientRect() {
    const {left, top, width, height} = this.rect
    return {left, top, width, height, right:left + width, bottom:top + height}
  }
  getClientRects() { return [this.getBoundingClientRect()] }
  matches(selector) { return matchSelector(this, selector) }
  closest(selector) {
    let el = this
    while (el) { if (el.nodeType === 1 && matchSelector(el, selector)) return el; el = el.parentElement }
    return null
  }
  contains(node) {
    for (let el = node; el; el = el.parentElement) if (el === this) return true
    return false
  }
 querySelectorAll(selector) {
   const out = []
    const walk = el => { for (const c of el.children) { if (c.nodeType !== 1) continue; if (matchSelector(c, selector)) out.push(c); walk(c) } }
    walk(this)
    return out
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  checkVisibility() { return true }
}

class TextNode {
  constructor(data) { this.nodeType = 3; this.data = data; this.parentElement = null; this.ownerDocument = null }
  get textContent() { return this.data }
  getClientRects() { return this.parentElement ? this.parentElement.getClientRects() : [] }
}

// Supports the selector subset the adapter and the host structures use: tag, .class, [attr], [attr=v], a>b :not(.x) is not needed here.
function matchSelector(el, selector) {
  return selector.split(',').some(part => matchPart(el, part.trim()))
}
function matchPart(el, part) {
  const compound = part.match(/^[a-z][a-z0-9-]*(?![\w-])/i) ? part.match(/^[a-z][a-z0-9-]*/i)[0].toLowerCase() : null
  if (compound && el.localName !== compound) return false
  const rest = compound ? part.slice(compound.length) : part
  const re = /\.([a-z0-9_-]+)|\[([^\]=]+)(?:="([^"]*)"|=(\w+))?\]/gi
  let m
  while ((m = re.exec(rest))) {
    if (m.index !== 0 && !/^[\s>+~]$/.test(rest[m.index - 1])) return false
    if (m[1]) { if (!el.classList.contains(m[1])) return false }
    else {
      const name = m[2], value = m[3] === undefined ? m[4] : m[3]
      if (value === undefined) { if (!el.hasAttribute(name)) return false }
      else if (el.getAttribute(name) !== value) return false
    }
  }
  // Every character of the part must be consumed; unparsable residue means no match.
  const consumed = rest.replace(/\.([a-z0-9_-]+)|\[([^\]=]+)(?:="([^"]*)"|=(\w+))?\]/gi, '')
  if (consumed.trim() !== '') return false
  return true
}

function makeDoc() {
  const doc = {
    defaultView:{getComputedStyle:() => ({display:'block', visibility:'visible'})},
    createElement(tag) { const el = new TextElement(tag); el.ownerDocument = doc; return el },
    createTextNode(data) { const n = new TextNode(data); n.ownerDocument = doc; return n },
    createTreeWalker(root, what, filter) {
      const nodes = []
      const walk = el => {
        for (const c of el.children) {
          if (c.nodeType === 3 && (what & 4)) { if (!filter || filter.acceptNode(c) !== 2) nodes.push(c) }
          else if (c.nodeType === 1) walk(c)
        }
      }
      walk(root)
      let i = -1
      return {nextNode() { return nodes[++i] || null }}
    }
  }
  return doc
}

function el(doc, tag, attrs, rect, ...children) {
  const e = doc.createElement(tag)
  e.attrs = {...attrs}
  e.rect = {left:0, top:0, width:0, height:0, ...rect}
  for (const c of children) {
    if (typeof c === 'string') e.append(doc.createTextNode(c))
    else e.append(c)
  }
  return e
}

// Build the plain-text body: three rows, 1-based source lines 10..12 (page offset 10).
function plainBody(doc) {
  const body = el(doc, 'div', {'data-textpreview-body':'', 'data-textpreview-wrap':''}, {left:100, top:50, width:400, height:300})
  const plain = el(doc, 'div', {'data-textpreview-plain':''}, {left:100, top:50, width:400, height:300})
  const pre = el(doc, 'pre', {'data-textpreview-page':'10'}, {left:100, top:50, width:400, height:300})
  const rows = [
    el(doc, 'div', {'data-textpreview-line':'10'}, {left:100, top:60, width:380, height:20}, 'alpha beta', '\n'),
    el(doc, 'div', {'data-textpreview-line':'11'}, {left:100, top:80, width:380, height:20}, 'gamma delta', '\n'),
    el(doc, 'div', {'data-textpreview-line':'12'}, {left:100, top:100, width:380, height:20}, 'epsilon', '\n')
  ]
  pre.append(...rows)
  plain.append(pre)
  // Chrome that must never be selected or read.
  const more = el(doc, 'button', {'data-textpreview-more':''}, {left:100, top:280, width:60, height:20}, 'load more')
  body.append(plain, more)
  return {body, plain, pre, rows}
}

// Build the CodeMirror body the way code-viewer.tsx mounts it: the toolbar and an
// editor mount div are siblings, and CodeMirror appends .cm-editor INSIDE the mount div.
// .cm-gutters carries aria-hidden="true" (CodeMirror 6 GutterView) and the line-number
// cells inside it stay clickable.
function codeBody(doc) {
  const body = el(doc, 'div', {'data-textpreview-body':''}, {left:0, top:0, width:500, height:400})
  const viewer = el(doc, 'div', {'data-code-viewer':''}, {left:0, top:0, width:500, height:400})
  const toolbar = el(doc, 'div', {class:'toolbar'}, {left:0, top:0, width:500, height:30},
    el(doc, 'button', {'aria-label':'copy'}, {left:400, top:5, width:20, height:20}, 'copy'))
  const mount = el(doc, 'div', {class:'editor'}, {left:0, top:30, width:500, height:370})
  const editor = el(doc, 'div', {class:'cm-editor'}, {left:0, top:30, width:500, height:370})
  const scroller = el(doc, 'div', {class:'cm-scroller'}, {left:0, top:30, width:500, height:370})
  const announced = el(doc, 'div', {class:'cm-announced', 'aria-live':'polite'}, {left:0, top:0, width:0, height:0}, 'announced text')
  const gutters = el(doc, 'div', {class:'cm-gutters cm-gutters-before', 'aria-hidden':'true'}, {left:0, top:30, width:40, height:370})
  const numbers = el(doc, 'div', {class:'cm-lineNumbers'}, {left:0, top:30, width:40, height:370},
    el(doc, 'div', {class:'cm-gutterElement'}, {left:0, top:60, width:40, height:20}, '41'),
    el(doc, 'div', {class:'cm-gutterElement'}, {left:0, top:80, width:40, height:20}, '42'),
    el(doc, 'div', {class:'cm-gutterElement'}, {left:0, top:100, width:40, height:20}, '43'))
  gutters.append(numbers)
  const content = el(doc, 'div', {class:'cm-content', role:'textbox', 'aria-readonly':'true'}, {left:40, top:30, width:460, height:370})
  const lines = [
    // Syntax highlighting splits a line into spans; text nodes stay real.
    el(doc, 'div', {class:'cm-line'}, {left:40, top:60, width:460, height:20}, el(doc, 'span', {class:'tok-keyword'}, {left:40, top:60, width:50, height:20}, 'const '), el(doc, 'span', {class:'tok-variableName'}, {left:90, top:60, width:20, height:20}, 'a'), ' = 1'),
    el(doc, 'div', {class:'cm-line'}, {left:40, top:80, width:460, height:20}, 'const bb = 2'),
    el(doc, 'div', {class:'cm-line'}, {left:40, top:100, width:460, height:20}, 'return a + bb')
  ]
  content.append(...lines)
  scroller.append(gutters, content)
  editor.append(announced, scroller)
  mount.append(editor)
  viewer.append(toolbar, mount)
  body.append(viewer)
  return {body, viewer, mount, editor, scroller, gutters, content, lines, numbers}
}

// Build the Markdown body: a paragraph, a fenced code block with a copy banner and two span.line rows, and a hidden KaTeX fallback.
function markdownBody(doc) {
  const body = el(doc, 'div', {'data-textpreview-body':''}, {left:0, top:0, width:400, height:400})
  const md = el(doc, 'div', {'data-document-markdown':''}, {left:0, top:0, width:400, height:400})
  const root = el(doc, 'div', {class:'markdown'}, {left:0, top:0, width:400, height:400})
  const p = el(doc, 'p', {}, {left:0, top:0, width:400, height:20}, 'Hello ', el(doc, 'strong', {}, {left:60, top:0, width:40, height:20}, 'world'), ' end')
  const block = el(doc, 'div', {class:'md-code-block'}, {left:0, top:40, width:400, height:100})
  const banner = el(doc, 'div', {'data-code-block-banner':''}, {left:0, top:40, width:400, height:20}, el(doc, 'button', {}, {left:360, top:42, width:30, height:16}, 'copy'))
  const content = el(doc, 'div', {'data-code-block-content':''}, {left:0, top:60, width:400, height:80})
  const pre = el(doc, 'pre', {class:'shiki'}, {left:0, top:60, width:400, height:80})
  const code = el(doc, 'code', {}, {left:0, top:60, width:400, height:80},
    el(doc, 'span', {class:'line'}, {left:0, top:60, width:400, height:20}, 'let x = 1'), '\n',
    el(doc, 'span', {class:'line'}, {left:0, top:80, width:400, height:20}, 'let y = 2'))
  pre.append(code)
  content.append(pre)
  block.append(banner, content)
  const hidden = el(doc, 'span', {class:'katex-mathml', 'aria-hidden':'true'}, {left:0, top:140, width:400, height:20}, 'hidden math')
  root.append(p, block, hidden)
  md.append(root)
  body.append(md)
  return {body, md, root, p, block, content, code}
}

function range(startContainer, startOffset, endContainer, endOffset) {
  return {
    startContainer, startOffset, endContainer, endOffset,
    get collapsed() { return startContainer === endContainer && startOffset === endOffset },
    getClientRects() {
      const a = startContainer.parentElement.getBoundingClientRect(), b = endContainer.parentElement.getBoundingClientRect()
      return [{left:a.left, top:a.top, width:b.right - a.left, height:b.bottom - a.top, right:b.right, bottom:b.bottom}]
    },
    cloneContents() {
      // Returns the rows touched by the range, clipped to the range offsets like a browser.
      const doc = startContainer.ownerDocument
      const holder = doc.createElement('div')
      const rows = []
      for (const c of [startContainer, endContainer]) {
        const row = c.parentElement
        if (!rows.includes(row)) rows.push(row)
      }
      for (const row of rows) {
        const text = row.textContent
        const from = row === startContainer.parentElement ? startOffset : 0
        const to = row === endContainer.parentElement ? endOffset : text.length
        const copy = doc.createElement(row.localName)
        copy.attrs = {...row.attrs}
        copy.append(doc.createTextNode(text.slice(from, to)))
        holder.append(copy)
      }
      return holder
    }
  }
}

test('textAdapter matches only bodies that hold a plain, code or markdown surface', () => {
  const doc = makeDoc()
  assert.equal(textAdapter.id, 'text')
  assert.deepEqual(textAdapter.modes(), ['element', 'region', 'text'])
  assert.equal(textAdapter.match({root:plainBody(doc).body}), true)
  assert.equal(textAdapter.match({root:codeBody(doc).body}), true)
  assert.equal(textAdapter.match({root:markdownBody(doc).body}), true)
  assert.equal(textAdapter.match({root:doc.createElement('div')}), false)
  assert.equal(textAdapter.match({}), false)
  assert.equal(textAdapter.match(null), false)
})

test('surface returns the selectable container and never the toolbar', () => {
  const doc = makeDoc()
  const code = codeBody(doc)
  assert.equal(textAdapter.surface({root:code.body}), code.scroller)
  assert.equal(textAdapter.surface({root:code.body}).contains(code.numbers), true, 'the surface keeps the line-number gutter clickable')
  const plain = plainBody(doc)
  assert.equal(textAdapter.surface({root:plain.body}), plain.plain)
  const md = markdownBody(doc)
  assert.equal(textAdapter.surface({root:md.body}), md.md)
  assert.equal(textAdapter.surface({root:doc.createElement('div')}), null)
  assert.equal(textAdapter.surface({}), null)
})

test('hint names each renderer in Chinese and canCapture is false', () => {
  const doc = makeDoc()
  assert.match(textAdapter.hint({root:plainBody(doc).body}), /文本/)
  assert.match(textAdapter.hint({root:codeBody(doc).body}), /代码/)
  assert.match(textAdapter.hint({root:markdownBody(doc).body}), /Markdown/)
  assert.equal(textAdapter.canCapture({root:plainBody(doc).body}), false)
  assert.equal(textAdapter.canCapture(), false)
})

test('stamp is built from the dock content id, renderer id and state', () => {
  const doc = makeDoc()
  const {body} = plainBody(doc)
  const dock = el(doc, 'div', {'data-dockkit-content':'tab-1'}, {}, body)
  body.attrs['data-document-preview'] = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/text'
  body.attrs['data-textpreview-state'] = 'text'
  assert.equal(textAdapter.stamp({root:body}), 'tab-1|@deepseek-ai/dsh-client-ui-sidebar-documentpreview/text|text')
  assert.equal(textAdapter.stamp({root:doc.createElement('div')}), null)
})

test('plain text element mode reports the true source line, total lines, text and context', () => {
  const doc = makeDoc()
  const {body, rows} = plainBody(doc)
  const selection = textAdapter.select({root:body}, {kind:'element', element:rows[1], rect:{x:100, y:80, width:380, height:20}},
    {extractText:true, includeContext:true, contextLength:400})
  assert.equal(selection.kind, 'element')
  assert.equal(selection.space, 'client')
  assert.deepEqual(selection.rect, {x:100, y:80, width:380, height:20})
  assert.deepEqual(selection.position, {x:0, y:30, width:380, height:20})
  assert.deepEqual(selection.details, {行:11, 渲染:'text'})
  assert.equal(selection.text, 'gamma delta\n')
  assert.equal(selection.context, 'alpha beta\ngamma delta\nepsilon')
  assert.equal(selection.warning, undefined)
})

test('plain text element mode honours extractText=false and includeContext=false', () => {
  const doc = makeDoc()
  const {body, rows} = plainBody(doc)
  const selection = textAdapter.select({root:body}, {kind:'element', element:rows[0], rect:{}}, {extractText:false, includeContext:false})
  assert.equal(selection.text, undefined)
  assert.equal(selection.context, undefined)
  assert.equal(selection.details.行, 10)
})

test('plain text text mode gives start/end lines and 1-based columns', () => {
  const doc = makeDoc()
  const {body, rows} = plainBody(doc)
  const first = rows[1].children[0], second = rows[2].children[0]
  const r = range(first, 6, second, 7)
  const selection = textAdapter.select({root:body}, {kind:'text', range:r, rect:{}}, {extractText:true})
  assert.equal(selection.kind, 'text')
  assert.equal(selection.details.行, 11)
  assert.equal(selection.details.列, 7, 'column is the 1-based offset of the first selected character')
  assert.equal(selection.details.结束行, 12)
  assert.equal(selection.details.结束列, 8)
  assert.equal(selection.text, 'delta\nepsilon', 'text starts at the range offset, not at the row start')
})

test('region mode lists the first and last real lines it touches and clamps to the root', () => {
  const doc = makeDoc()
  const {body} = plainBody(doc)
  const selection = textAdapter.select({root:body}, {kind:'region', rect:{x:90, y:70, width:500, height:35}}, {})
  assert.equal(selection.kind, 'region')
  assert.equal(selection.rect.x, 100)
  assert.equal(selection.rect.width, 400)
  assert.deepEqual(selection.details, {行:10, 结束行:12, 渲染:'text'})
  // The region (y 70..105) overlaps rows 10 (60..80), 11 (80..100) and 12 (100..120).
  assert.equal(selection.text, 'gamma delta\n', 'only the fully enclosed row is quoted')
  const empty = textAdapter.select({root:body}, {kind:'region', rect:{x:100, y:250, width:100, height:10}}, {})
  assert.deepEqual(empty.details, {渲染:'text'}, 'a region without rows degrades to position only')
  assert.match(empty.warning, /没有可定位的文本行/)
  assert.equal(empty.text, undefined)
})

test('chrome elements are rejected and never contribute text', () => {
  const doc = makeDoc()
  const {body} = plainBody(doc)
  const more = body.querySelector('[data-textpreview-more]')
  assert.equal(textAdapter.select({root:body}, {kind:'element', element:more, rect:{}}, {}), null)
  const outside = el(doc, 'div', {}, {}, 'outside')
  assert.equal(textAdapter.select({root:body}, {kind:'element', element:outside, rect:{}}, {}), null)
})

test('the shared viewer quotes complete rows with newlines, including blank lines',()=>{
  const {body,lines}=codeBody(makeDoc())
  const select=()=>textAdapter.select({root:body},{kind:'region',rect:{x:40,y:60,width:460,height:60}},{})
  assert.equal(select().text,'const a = 1\nconst bb = 2\nreturn a + bb')
  lines[1].children=[]
  assert.equal(select().text,'const a = 1\n\nreturn a + bb')
  assert.match(textAdapter.hint({root:body,type:'文本'}),/文本/)
})
test('drag selection across an empty viewer row preserves the blank line',()=>{
  const {body,lines}=codeBody(makeDoc());lines[1].children=[]
  const r=range(lines[0].children[2],1,lines[2].children[0],6)
  const s=textAdapter.select({root:body},{kind:'text',range:r},{})
  assert.equal(s.text,'= 1\n\nreturn');assert.equal(s.details.结束行,43)
})
test('the shared viewer never bridges an unmounted line gap as contiguous text',()=>{
  const doc=makeDoc(),{body,content,lines}=codeBody(doc)
  const gap=el(doc,'div',{class:'cm-gap'},{left:40,top:80,width:460,height:20})
  gap.parentElement=content;content.children[1]=gap
  const r=range(lines[0].children[2],1,lines[2].children[0],6)
  assert.equal(textAdapter.select({root:body},{kind:'text',range:r},{}),null)
  const region=textAdapter.select({root:body},{kind:'region',rect:{x:40,y:60,width:460,height:60}},{})
  assert.equal(region.text,undefined);assert.match(region.warning,/只记录位置/)
})

test('a hidden CodeMirror width spacer cannot supply a source line number',()=>{
  const doc=makeDoc(),{body,lines,numbers}=codeBody(doc)
  const spacer=el(doc,'div',{class:'cm-gutterElement'},numbers.children[0].rect,'999')
  spacer.parentElement=numbers;numbers.children.unshift(spacer)
  doc.defaultView.getComputedStyle=n=>({visibility:n===spacer?'hidden':'visible'})
  const s=textAdapter.select({root:body},{kind:'element',element:lines[0]},{})
  assert.equal(s.details.行,41)
  assert.equal(textAdapter.select({root:body},{kind:'element',element:spacer},{}),null)
})
test('an orphaned line number cannot quote an adjacent row or the number itself',()=>{
  const {body,numbers,content}=codeBody(makeDoc())
  const cell=numbers.children[1];content.children.splice(1,1)
  assert.equal(textAdapter.select({root:body},{kind:'element',element:cell},{}),null)
})
test('viewer notices and find panels are not part of a plain text selection',()=>{
  const doc=makeDoc(),{body,viewer,lines}=codeBody(doc)
  const alert=el(doc,'p',{role:'status'},{left:0,top:0,width:300,height:20},'copy failed');viewer.append(alert)
  const r=range(alert.children[0],0,lines[1].children[0],5)
  assert.equal(textAdapter.select({root:body},{kind:'text',range:r},{}),null)
  assert.equal(textAdapter.select({root:body},{kind:'element',element:alert},{}),null)
})

test('CodeMirror element mode resolves the line number from the gutter and marks the editor', () => {
  const doc = makeDoc()
  const {body, content, lines, viewer} = codeBody(doc)
  const selection = textAdapter.select({root:body}, {kind:'element', element:lines[2], rect:{}}, {extractText:true})
  assert.equal(selection.details.行, 43)
  assert.equal(selection.details.编辑器, 'CodeMirror')
  assert.equal(selection.details.总行数, undefined, 'virtualized editors do not expose a document line count')
  assert.equal(selection.text, 'return a + bb')
  assert.equal(selection.rect.x, 40)
  const toolbarButton = viewer.querySelector('button')
  assert.equal(textAdapter.select({root:body}, {kind:'element', element:toolbarButton, rect:{}}), null)
})

test('CodeMirror gutter click maps the aria-hidden number cell to its visible code line', () => {
  const doc = makeDoc()
  const {body, numbers, gutters} = codeBody(doc)
  assert.equal(gutters.getAttribute('aria-hidden'), 'true', 'fixture mirrors CodeMirror 6 GutterView')
  const cell = numbers.children[1]
  const selection = textAdapter.select({root:body}, {kind:'element', element:cell, rect:{}}, {extractText:true})
  assert.equal(selection.details.行, 42)
  assert.equal(selection.details.编辑器, 'CodeMirror')
  assert.equal(selection.details.渲染, 'code')
  assert.equal(selection.text, 'const bb = 2', 'the gutter reports the code line it numbers')
  assert.equal(selection.rect.x, 0)
  assert.equal(selection.rect.width, 40, 'the rect is the clicked cell, not the code line')
  assert.match(selection.warning, /行号栏/)
})

test('CodeMirror without a visible gutter gives no line number and warns', () => {
  const doc = makeDoc()
  const {body, editor, lines, scroller} = codeBody(doc)
  // Rebuild the scroller without gutters.
  const bare = el(doc, 'div', {class:'cm-scroller'}, {left:0, top:30, width:500, height:370})
  bare.append(lines[0])
  editor.children = [bare]
  bare.parentElement = editor
  const selection = textAdapter.select({root:body}, {kind:'element', element:lines[0], rect:{}}, {})
  assert.equal(selection.details.行, undefined)
  assert.match(selection.warning, /未显示行号/)
})

test('CodeMirror text mode reads real text nodes inside .cm-content', () => {
  const doc = makeDoc()
  const {body, lines} = codeBody(doc)
  // Line 1 is split by syntax highlighting: 'const ' + 'a' + ' = 1'.
  const keyword = lines[0].children[0].children[0]
  const second = lines[1].children[0]
  const r = range(keyword, 6, second, 8)
  const selection = textAdapter.select({root:body}, {kind:'text', range:r, rect:{}}, {extractText:true})
  assert.equal(selection.details.行, 41)
  assert.equal(selection.details.列, 7)
  assert.equal(selection.details.结束行, 42)
  assert.equal(selection.details.结束列, 9)
  assert.equal(selection.details.编辑器, 'CodeMirror')
  // The live walk crosses the highlighted spans and the row boundary without cloning.
  assert.equal(selection.text, 'a = 1\nconst bb', 'text follows live text nodes across spans and lines')
})

test('Markdown element mode locates paragraphs and fenced lines without reading the copy banner', () => {
  const doc = makeDoc()
  const {body, p, block, code} = markdownBody(doc)
  const paragraph = textAdapter.select({root:body}, {kind:'element', element:p.children[1], rect:{}}, {extractText:true})
  assert.equal(paragraph.details.渲染, 'markdown')
  assert.equal(paragraph.details.行, undefined)
  assert.equal(paragraph.text, 'Hello world end')
  const fenced = textAdapter.select({root:body}, {kind:'element', element:code.children[2], rect:{}}, {extractText:true})
  assert.equal(fenced.details.行, 2)
  assert.equal(fenced.details.总行数, 2)
  assert.equal(fenced.details.位置, 'Markdown 代码块')
  assert.equal(fenced.text, 'let y = 2')
  const banner = block.children[0]
  assert.equal(textAdapter.select({root:body}, {kind:'element', element:banner, rect:{}}), null)
})

test('Markdown hidden math and aria-hidden nodes are never selected', () => {
  const doc = makeDoc()
  const {body, root} = markdownBody(doc)
  const hidden = root.children[2]
  assert.equal(textAdapter.select({root:body}, {kind:'element', element:hidden, rect:{}}), null)
  const r = range(hidden.children[0], 0, hidden.children[0], 6)
  assert.equal(textAdapter.select({root:body}, {kind:'text', range:r, rect:{}}), null)
})

test('text mode rejects collapsed, foreign and out-of-root ranges', () => {
  const doc = makeDoc()
  const {body, rows} = plainBody(doc)
  const t = rows[0].children[0]
  assert.equal(textAdapter.select({root:body}, {kind:'text', range:range(t, 0, t, 0), rect:{}}), null)
  const other = el(doc, 'div', {}, {}, 'outside text')
  assert.equal(textAdapter.select({root:body}, {kind:'text', range:range(other.children[0], 0, other.children[0], 3), rect:{}}), null)
  assert.equal(textAdapter.select({root:body}, {kind:'text', rect:{}}), null)
})

test('select fails closed on bad input', () => {
  const doc = makeDoc()
  const {body, rows} = plainBody(doc)
  assert.equal(textAdapter.select({root:body}, null), null)
  assert.equal(textAdapter.select({root:body}, {kind:'cell', element:rows[0]}), null)
  assert.equal(textAdapter.select({root:body}, {kind:'element'}), null)
  assert.equal(textAdapter.select({}, {kind:'element', element:rows[0]}), null)
  assert.equal(textAdapter.select(null, {kind:'element', element:rows[0]}), null)
})

test('context never exceeds the requested length and strips control characters', () => {
  const doc = makeDoc()
  const {body, rows} = plainBody(doc)
  rows[0].children[0].data = 'alpha\u0000beta\u202e'
  const selection = textAdapter.select({root:body}, {kind:'element', element:rows[0], rect:{}}, {includeContext:true, contextLength:12})
  assert.equal(selection.context.length <= 12, true)
  assert.equal(/[\u0000\u202e]/.test(selection.context), false)
  assert.equal(selection.text, 'alphabeta\n')
})

test('source keeps the module contract: no default export, no multiline import, top-level names prefixed', () => {
  return readFile(new URL('../src/text.js', import.meta.url), 'utf8').then(source => {
    assert.equal(/^export default/m.test(source), false)
    assert.equal(/^import /m.test(source), false)
    const body = source.replace(/^export .*$/gm, '')
    const names = [...body.matchAll(/^(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)].map(m => m[1])
    assert.ok(names.length > 10)
    for (const name of names) assert.match(name, /^text[A-Z_]/, name + ' must carry the text prefix')
    assert.doesNotMatch(source, /\b(?:eval|Function|fetch|XMLHttpRequest|localStorage|sessionStorage|cookie)\b/u)
    assert.doesNotMatch(source, /getOwnPropertySymbols|Symbol\(/u)
  })
})

test('regression: the CodeMirror mount div wrapping .cm-editor is never excluded', () => {
  const doc = makeDoc()
  const {body, mount, editor, lines, content} = codeBody(doc)
  assert.equal(mount.children[0], editor, 'fixture: .cm-editor is a child of the viewer mount div')
  // Every line resolves and reads: the old [data-code-viewer] > *:not(.cm-editor) rule would have returned null.
  for (const line of lines) {
    const selection = textAdapter.select({root:body}, {kind:'element', element:line, rect:{}}, {extractText:true})
    assert.ok(selection, 'line must be selectable')
    assert.equal(selection.details.编辑器, 'CodeMirror')
    assert.ok(selection.text.length > 0)
  }
  assert.equal(textAdapter.surface({root:body}), editor.children[1])
  // CodeMirror chrome layers and the announcer are excluded, the mount div is not.
  const announced = editor.children[0]
  assert.equal(textAdapter.select({root:body}, {kind:'element', element:announced, rect:{}}), null)
  assert.equal(textAdapter.select({root:body}, {kind:'element', element:content.children[0].children[0], rect:{}}, {extractText:true}).text, 'const a = 1')
})

test('extractText=false never reads or emits text, context included', () => {
  const doc = makeDoc()
  const {body, rows} = plainBody(doc)
  let reads = 0
  const spy = rows[1].children[0]
  Object.defineProperty(spy, 'data', {get() { reads++; return 'gamma delta\n' }})
  const element = textAdapter.select({root:body}, {kind:'element', element:rows[1], rect:{}}, {extractText:false, includeContext:true})
  assert.equal(element.text, undefined)
  assert.equal(element.context, undefined, 'context is text too and stays unread')
  assert.equal(element.details.行, 11)
  const region = textAdapter.select({root:body}, {kind:'region', rect:{x:90, y:70, width:500, height:35}}, {extractText:false})
  assert.equal(region.text, undefined)
  assert.deepEqual(region.details, {行:10, 结束行:12, 渲染:'text'})
  const r = range(rows[0].children[0], 0, rows[1].children[0], 5)
  const text = textAdapter.select({root:body}, {kind:'text', range:r, rect:{}}, {extractText:false})
  assert.equal(text.text, undefined)
  assert.equal(text.details.行, 10)
  assert.equal(text.details.结束行, 11)
  assert.equal(reads, 0, 'no text node data was read')
})

test('single-line and multi-line text selections report end columns correctly', () => {
  const doc = makeDoc()
  const {body, rows} = plainBody(doc)
  const single = textAdapter.select({root:body}, {kind:'text', range:range(rows[0].children[0], 2, rows[0].children[0], 7), rect:{}}, {})
  assert.equal(single.details.行, 10)
  assert.equal(single.details.列, 3, 'offset 2 is the third character')
  assert.equal(single.details.结束列, 8, 'offset 7 ends after the eighth character')
  assert.equal(single.details.结束行, undefined, 'a single-row selection has no end line')
  assert.equal(single.text, 'pha b')
  const multi = textAdapter.select({root:body}, {kind:'text', range:range(rows[0].children[0], 6, rows[2].children[0], 3), rect:{}}, {})
  assert.equal(multi.details.行, 10)
  assert.equal(multi.details.列, 7)
  assert.equal(multi.details.结束行, 12)
  assert.equal(multi.details.结束列, 4)
  assert.equal(multi.text, 'beta\ngamma delta\neps', 'plain rows keep their own newline text nodes')
})

test('region text is limited to the rows it touches and never reads the whole page', () => {
  const doc = makeDoc()
  const {body} = plainBody(doc)
  // A narrow region that touches only row 11 (y 80..100).
  const selection = textAdapter.select({root:body}, {kind:'region', rect:{x:100, y:82, width:20, height:16}}, {extractText:true})
  assert.deepEqual(selection.details, {行:11, 结束行:11, 渲染:'text'})
  assert.equal(selection.text, undefined, 'partial rows cannot quote text beyond the box')
  assert.match(selection.warning,/只记录位置/)
  const untitled = textAdapter.select({root:body}, {kind:'region', rect:{x:100, y:82, width:20, height:16}}, {extractText:false})
  assert.equal(untitled.text, undefined)
  assert.deepEqual(untitled.details, {行:11, 结束行:11, 渲染:'text'}, 'a region degrades to line numbers and coordinates')
})

test('text walks are bounded and never cross into excluded or hidden regions', () => {
  const doc = makeDoc()
  const {body, rows} = plainBody(doc)
  // A range that starts inside a row and ends inside the excluded "load more" button.
  const more = body.querySelector('[data-textpreview-more]')
  const cross = textAdapter.select({root:body}, {kind:'text', range:range(rows[0].children[0], 0, more.children[0], 4), rect:{}}, {})
  assert.equal(cross, null, 'a range ending in excluded chrome is rejected')
  const hidden = el(doc, 'span', {hidden:''}, {left:100, top:120, width:100, height:20}, 'hidden text')
  body.append(hidden)
  assert.equal(textAdapter.select({root:body}, {kind:'element', element:hidden, rect:{}}), null)
  // Very long pages: the walk stops at the node cap instead of scanning everything.
  const wide = el(doc, 'div', {class:'cm-content'}, {left:0, top:0, width:400, height:100})
  for (let i = 0; i < 5000; i++) wide.append(doc.createTextNode('x'), el(doc, 'span', {}, {}, 'y'))
  let visited = 0
  const original = doc.createTreeWalker
  doc.createTreeWalker = (root, what, filter) => {
    const w = original(root, what, filter)
    const next = w.nextNode
    w.nextNode = () => { const n = next(); if (n) visited++; return n }
    return w
  }
  assert.equal(textVisibleTextForTest(wide).length <= 4000, true)
  assert.ok(visited <= 4001, 'walker stops at the cap: ' + visited)
})

function textVisibleTextForTest(node) {
  // Mirror of the adapter's bounded walk through the public element path.
  return textAdapter.select({root:node}, {kind:'element', element:node.children[0], rect:{}}, {extractText:true})?.text || ''
}

test('the adapter never clones range contents and reads only live nodes', () => {
  const doc = makeDoc()
  const {body, rows} = plainBody(doc)
  const r = range(rows[0].children[0], 2, rows[1].children[0], 5)
  let cloned = 0
  r.cloneContents = () => { cloned++; throw Error('must not clone') }
  const selection = textAdapter.select({root:body}, {kind:'text', range:r, rect:{}}, {extractText:true})
  assert.equal(cloned, 0)
  assert.equal(selection.text, 'pha beta\ngamma')
})

// Mirrors the installed 0.4.0-rc.1 primitives: render.tsx:318 headings are
// createElement(`h${depth}`), :555-582 tables are div.tableScroll > table > thead/tbody > tr > th/td,
// katex.tsx renders `.katex-display`/`.katex` holding an aria-hidden `.katex-mathml`
// (with annotation[encoding="application/x-tex"]) and a visual `.katex-html` copy.
function semanticMarkdownBody(doc) {
  const body = el(doc, 'div', {'data-textpreview-body':''}, {left:0, top:0, width:400, height:400})
  const md = el(doc, 'div', {'data-document-markdown':''}, {left:0, top:0, width:400, height:400})
  const root = el(doc, 'div', {class:'markdown'}, {left:0, top:0, width:400, height:400})
  const h1 = el(doc, 'h1', {}, {left:0, top:0, width:400, height:30}, 'Title ', el(doc, 'code', {}, {left:60, top:0, width:40, height:30}, 'x'))
  const h3 = el(doc, 'h3', {}, {left:0, top:30, width:400, height:24}, 'Sub section')
  const p = el(doc, 'p', {}, {left:0, top:54, width:400, height:20}, 'Prose with ',
    el(doc, 'span', {class:'katex'}, {left:80, top:54, width:40, height:20},
      el(doc, 'span', {class:'katex-mathml', 'aria-hidden':'true'}, {left:0, top:0, width:0, height:0},
        el(doc, 'math', {}, {}, el(doc, 'semantics', {}, {}, el(doc, 'annotation', {encoding:'application/x-tex'}, {}, 'a^2'), el(doc, 'mrow', {}, {}, 'glyph')))),
      el(doc, 'span', {class:'katex-html', 'aria-hidden':'true'}, {left:80, top:54, width:40, height:20}, el(doc, 'span', {class:'mord'}, {}, 'a2'))),
    ' end')
  const scroll = el(doc, 'div', {class:'tableScroll'}, {left:0, top:74, width:400, height:100})
  const table = el(doc, 'table', {}, {left:0, top:74, width:400, height:100})
  const th1 = el(doc, 'th', {}, {left:0, top:74, width:200, height:20}, 'Key')
  const th2 = el(doc, 'th', {}, {left:200, top:74, width:200, height:20}, 'Value')
  const td1 = el(doc, 'td', {}, {left:0, top:94, width:200, height:20}, 'alpha')
  const td2 = el(doc, 'td', {}, {left:200, top:94, width:200, height:20}, 'beta')
  const td3 = el(doc, 'td', {}, {left:0, top:114, width:200, height:20}, 'gamma')
  const td4 = el(doc, 'td', {}, {left:200, top:114, width:200, height:20}, 'delta')
  table.append(
    el(doc, 'thead', {}, {}, el(doc, 'tr', {}, {}, th1, th2)),
    el(doc, 'tbody', {}, {}, el(doc, 'tr', {}, {}, td1, td2), el(doc, 'tr', {}, {}, td3, td4)),
  )
  scroll.append(table)
  const display = el(doc, 'div', {class:'katex-display'}, {left:0, top:180, width:400, height:40},
    el(doc, 'span', {class:'katex'}, {left:0, top:180, width:400, height:40},
      el(doc, 'span', {class:'katex-mathml', 'aria-hidden':'true'}, {left:0, top:0, width:0, height:0},
        el(doc, 'annotation', {encoding:'application/x-tex'}, {}, '\\int_0^1 x\\,dx')),
      el(doc, 'span', {class:'katex-html', 'aria-hidden':'true'}, {left:0, top:180, width:400, height:40}, '∫01x dx')))
  root.append(h1, h3, p, scroll, display)
  md.append(root)
  body.append(md)
  return {body, md, root, h1, h3, p, table, th1, th2, td1, td2, td3, td4, display}
}

test('Markdown headings report their depth from the tag, never from text', () => {
  const doc = makeDoc()
  const {body, h1, h3} = semanticMarkdownBody(doc)
  const top = textAdapter.select({root:body}, {kind:'element', element:h1, rect:{}}, {extractText:true})
  assert.equal(top.details.位置, 'Markdown 标题')
  assert.equal(top.details.标题层级, 1)
  assert.equal(top.details.渲染, 'markdown')
  assert.equal(top.text, 'Title x')
  // A click on the inline code element inside the heading still resolves to the heading.
  const inner = textAdapter.select({root:body}, {kind:'element', element:h1.children[1], rect:{}}, {})
  assert.equal(inner.details.标题层级, 1)
  assert.equal(inner.details.行, undefined, 'rendered Markdown has no source line numbers')
  const sub = textAdapter.select({root:body}, {kind:'element', element:h3, rect:{}}, {})
  assert.equal(sub.details.标题层级, 3)
})

test('Markdown table cells report 1-based row and column from DOM order', () => {
  const doc = makeDoc()
  const {body, th2, td3, td4} = semanticMarkdownBody(doc)
  const head = textAdapter.select({root:body}, {kind:'element', element:th2, rect:{}}, {extractText:true})
  assert.deepEqual(head.details, {位置:'Markdown 表格', 表格行:1, 表格列:2, 表头:true, 渲染:'markdown'})
  assert.equal(head.text, 'Value')
  const cell = textAdapter.select({root:body}, {kind:'element', element:td3, rect:{}}, {extractText:true})
  assert.equal(cell.details.表格行, 3, 'header row counts as row 1')
  assert.equal(cell.details.表格列, 1)
  assert.equal(cell.details.表头, false)
  assert.equal(cell.text, 'gamma')
  const last = textAdapter.select({root:body}, {kind:'element', element:td4, rect:{}}, {})
  assert.equal(last.details.表格行, 3)
  assert.equal(last.details.表格列, 2)
})

test('Markdown formulas report display or inline and quote TeX from the annotation only', () => {
  const doc = makeDoc()
  const {body, p, display} = semanticMarkdownBody(doc)
  const katex = p.children[1]
  const glyphCopy = katex.children[1]
  const inline = textAdapter.select({root:body}, {kind:'element', element:glyphCopy, rect:{}}, {extractText:true})
  // The hit is inside .katex-html (aria-hidden): the glyph copy is never selected.
  assert.equal(inline, null, 'the rendered glyph copy is excluded chrome')
  const mathml = katex.children[0]
  assert.equal(textAdapter.select({root:body}, {kind:'element', element:mathml, rect:{}}), null, '.katex-mathml stays excluded')
  // Selecting the whole paragraph labels no formula: the location belongs to the formula container.
  const prose = textAdapter.select({root:body}, {kind:'element', element:p, rect:{}}, {extractText:true})
  assert.equal(prose.details.位置, undefined, 'a paragraph is prose, not a formula')
  assert.equal(prose.text, 'Prose with  end', 'the aria-hidden formula copies contribute no text')
  // The display formula itself, selected by its container: text is the TeX source.
  const block = textAdapter.select({root:body}, {kind:'element', element:display.children[0], rect:{}}, {extractText:true})
  assert.equal(block.details.位置, 'Markdown 块级公式')
  assert.equal(block.text, '\\int_0^1 x\\,dx', 'TeX comes from annotation[encoding=application/x-tex], not the glyph copy')
  // The MathML annotation inside .katex-mathml is excluded for direct hits; only the
  // enclosing formula container exposes it, so a selection never quotes glyphs.
  const glyph = textAdapter.select({root:body}, {kind:'element', element:display.children[0].children[1], rect:{}}, {})
  assert.equal(glyph, null)
})

test('formula text is cleaned and bounded, and a formula without annotation yields no TeX', () => {
  const doc = makeDoc()
  const {body, display} = semanticMarkdownBody(doc)
  display.children[0].children[0].children[0].attrs.encoding = 'application/other'
  const none = textAdapter.select({root:body}, {kind:'element', element:display.children[0], rect:{}}, {extractText:true})
  assert.equal(none.details.位置, 'Markdown 块级公式', 'the location still comes from the container class')
  assert.equal(none.text, undefined, 'no annotation means no TeX; glyphs are never quoted')
  display.children[0].children[0].children[0].attrs.encoding = 'application/x-tex'
  display.children[0].children[0].children[0].children[0].data = 'x\u0000y\u202ez'
  const cleaned = textAdapter.select({root:body}, {kind:'element', element:display.children[0], rect:{}}, {extractText:true})
  assert.equal(cleaned.text, 'xy z'.replace(' ', ''), 'control and bidi characters are stripped from TeX')
})

test('plain text context and totals span every loaded page, not one page', () => {
  const doc = makeDoc()
  const body = el(doc, 'div', {'data-textpreview-body':''}, {left:100, top:50, width:400, height:300})
  const plain = el(doc, 'div', {'data-textpreview-plain':''}, {left:100, top:50, width:400, height:300})
  const page1 = el(doc, 'pre', {'data-textpreview-page':'1'}, {left:100, top:50, width:400, height:60})
  const page2 = el(doc, 'pre', {'data-textpreview-page':'3'}, {left:100, top:110, width:400, height:60})
  const r1 = el(doc, 'div', {'data-textpreview-line':'1'}, {left:100, top:60, width:380, height:20}, 'one\n')
  const r2 = el(doc, 'div', {'data-textpreview-line':'2'}, {left:100, top:80, width:380, height:20}, 'two\n')
  const r3 = el(doc, 'div', {'data-textpreview-line':'3'}, {left:100, top:100, width:380, height:20}, 'three\n')
  const r4 = el(doc, 'div', {'data-textpreview-line':'4'}, {left:100, top:120, width:380, height:20}, 'four\n')
  page1.append(r1, r2)
  page2.append(r3, r4)
  plain.append(page1, page2)
  body.append(plain)
  // The last row of page 1 keeps the first row of page 2 as its following context.
  const edge = textAdapter.select({root:body}, {kind:'element', element:r2, rect:{}}, {includeContext:true, contextLength:200})
  assert.equal(edge.details.行, 2)
  assert.equal(edge.details.总行数, undefined, 'a paged document never claims a total')
  assert.equal(edge.context, 'one\ntwo\nthree\nfour', 'context crosses the page boundary in both directions')
  const first = textAdapter.select({root:body}, {kind:'element', element:r1, rect:{}}, {includeContext:true, contextLength:200})
  assert.equal(first.context, 'one\ntwo\nthree', 'the first row has only two rows of following context')
  const last = textAdapter.select({root:body}, {kind:'element', element:r4, rect:{}}, {includeContext:true, contextLength:200})
  assert.equal(last.context, 'two\nthree\nfour')
  // A text range across the page boundary still reports real start/end lines and columns.
  const across = textAdapter.select({root:body}, {kind:'text', range:range(r2.children[0], 1, r3.children[0], 3), rect:{}}, {extractText:true})
  assert.equal(across.details.行, 2)
  assert.equal(across.details.列, 2)
  assert.equal(across.details.结束行, 3)
  assert.equal(across.details.结束列, 4)
  assert.equal(across.text, 'wo\nthr', 'the range clips both ends across the page boundary')
})

test('CodeMirror line numbers follow the top band so a wrapped line keeps its own number', () => {
  const doc = makeDoc()
  const {body, editor, gutters, numbers, lines} = codeBody(doc)
  // Line 42 wraps to two visual rows (y 80..120); the gutter cell for 42 stays at 80..100
  // and CodeMirror stretches the 42 cell to the full wrapped height (80..120);
  // the cell for 43 then follows at 120..140 under line 43 (120..140).
  lines[1].rect = {left:40, top:80, width:460, height:40}
  lines[2].rect = {left:40, top:120, width:460, height:20}
  numbers.children[1].rect = {left:0, top:80, width:40, height:40}
  numbers.children[2].rect = {left:0, top:120, width:40, height:20}
  const wrapped = textAdapter.select({root:body}, {kind:'element', element:lines[1], rect:{}}, {extractText:true})
  assert.equal(wrapped.details.行, 42, 'the taller line is numbered by the cell covering its top, not its middle')
  const next = textAdapter.select({root:body}, {kind:'element', element:lines[2], rect:{}}, {extractText:true})
  assert.equal(next.details.行, 43)
  // The gutter cell that numbers 43 maps back to the line whose top it covers.
  const cell = numbers.children[2]
  const viaGutter = textAdapter.select({root:body}, {kind:'element', element:cell, rect:{}}, {extractText:true})
  assert.equal(viaGutter.details.行, 43)
  assert.equal(viaGutter.text, 'return a + bb')
  // The stretched cell for 42 maps back to the wrapped line itself.
  const wrappedCell = textAdapter.select({root:body}, {kind:'element', element:numbers.children[1], rect:{}}, {extractText:true})
  assert.equal(wrappedCell.details.行, 42)
  assert.equal(wrappedCell.text, 'const bb = 2')
})

test('semantic location is additive and never overrides line, column or renderer details', () => {
  const doc = makeDoc()
  const {body, code} = markdownBody(doc)
  const fenced = textAdapter.select({root:body}, {kind:'element', element:code.children[2], rect:{}}, {extractText:true})
  assert.equal(fenced.details.位置, 'Markdown 代码块')
  assert.equal(fenced.details.行, 2)
  assert.equal(fenced.details.总行数, 2)
  assert.equal(fenced.details.渲染, 'markdown')
  // extractText=false keeps every location key and reads nothing.
  const {body:smBody, td2} = semanticMarkdownBody(doc)
  let reads = 0
  const spy = td2.children[0]
  Object.defineProperty(spy, 'data', {get() { reads++; return 'beta' }})
  const silent = textAdapter.select({root:smBody}, {kind:'element', element:td2, rect:{}}, {extractText:false})
  assert.equal(silent.text, undefined)
  assert.equal(silent.details.表格列, 2)
  assert.equal(reads, 0, 'no text node was read')
})

test('semantic helpers fail closed on detached, foreign and malformed input', () => {
  const doc = makeDoc()
  const {body, h1, td1} = semanticMarkdownBody(doc)
  const outside = el(doc, 'h2', {}, {}, 'outside heading')
  assert.equal(textAdapter.select({root:body}, {kind:'element', element:outside, rect:{}}), null)
  // A heading outside the markdown root is not reachable through the adapter.
  assert.equal(textAdapter.select({root:body}, {kind:'element', element:doc.createElement('td'), rect:{}}), null)
  // A cell whose row lost its table yields no table coordinates.
  const orphanCell = el(doc, 'td', {}, {left:0, top:30, width:100, height:20}, 'orphan')
  const orphanRow = el(doc, 'tr', {}, {}, orphanCell)
  h1.append(orphanRow)
  const orphan = textAdapter.select({root:body}, {kind:'element', element:orphanCell, rect:{}}, {extractText:true})
  assert.equal(orphan.details.表格行, undefined)
  assert.equal(orphan.details.标题层级, 1, 'the heading still locates it')
  assert.equal(orphan.details.位置, 'Markdown 标题')
  assert.equal(td1.localName, 'td')
})

test('rendered prose has its own index, not a count borrowed from unrelated code blocks',()=>{
  const {body,p}=markdownBody(makeDoc())
  const s=textAdapter.select({root:body},{kind:'element',element:p},{extractText:false})
  assert.equal(s.details.渲染段落,1);assert.equal(s.details.总行数,undefined);assert.equal(s.text,undefined)
})
test('disabled extraction never dereferences TeX, even for formula location',()=>{
  const {body,display}=semanticMarkdownBody(makeDoc())
  const item=display.children[0],annotation=item.children[0].children[0].children[0]
  Object.defineProperty(annotation,'textContent',{get(){assert.fail('unexpected TeX read')}})
  const s=textAdapter.select({root:body},{kind:'element',element:item},{extractText:false})
  assert.equal(s.details.位置,'Markdown 块级公式');assert.equal(s.text,undefined)
})

test('rendered Markdown range preserves paragraph breaks without manufacturing source lines',()=>{
  const {body,h3,p}=semanticMarkdownBody(makeDoc())
  const r=range(h3.children[0],4,p.children[0],5)
  const s=textAdapter.select({root:body},{kind:'text',range:r},{extractText:true})
  assert.equal(s.text,'section\nProse');assert.equal(s.details.行,undefined)
})
