import test from 'node:test'
import assert from 'node:assert/strict'
import {officeAdapter} from '../src/office.js'

// Minimal DOM stub: just enough selector support for the adapter's own queries.
class Rect {
  constructor(x = 0, y = 0, width = 0, height = 0) { Object.assign(this, {left:x, top:y, width, height, right:x + width, bottom:y + height, x, y}) }
}
class Node {
  constructor(tag, attrs = {}, parent = null) {
    this.tagName = tag.toUpperCase(); this.localName = tag
    this.attrs = {...attrs}; this.parentElement = parent; this.children = []
    this.dataset = {}; this.style = {opacity:'1', getPropertyValue:() => ''}
    this._rect = null; this.isConnected = true; this.hidden = false; this.readyState = 0; this.scrollLeft = 0; this.scrollTop = 0
    this._text = ''
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'class') this.className = value
      if (key === 'id') this.id = value
      if (key === 'text') this._text = value
      if (key.startsWith('data-')) this.dataset[key.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = value
    }
    if (parent) parent.children.push(this)
  }
  getAttribute(name) { return name in this.attrs ? this.attrs[name] : null }
  get textContent() { return this._text + this.children.map(c => c.textContent).join('') }
  set rect(r) { this._rect = r }
  getBoundingClientRect() { return this._rect ?? new Rect() }
  get classList() { return new Set((this.className ?? '').split(/\s+/).filter(Boolean)) }
  get firstElementChild() { return this.children[0] ?? null }
  matches(selector) { return splitSelectors(selector).some(s => matchesCompound(this, s)) }
  closest(selector) { for (let n = this; n; n = n.parentElement) if (n.matches(selector)) return n; return null }
  contains(node) { for (let n = node; n; n = n.parentElement) if (n === this) return true; return false }
  querySelectorAll(selector) {
    const out = [], parts = splitSelectors(selector)
    const visit = node => {
      for (const child of node.children) {
        if (parts.some(part => matchesDescendant(child, part, this))) out.push(child)
        visit(child)
      }
    }
    visit(this)
    return out
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
}
function splitSelectors(selector) {
  const out = []; let depth = 0, quote = '', current = ''
  for (const ch of selector) {
    if (quote) { if (ch === quote) quote = ''; current += ch; continue }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue }
    if (ch === '[' || ch === '(') depth++
    if (ch === ']' || ch === ')') depth--
    if (ch === ',' && depth === 0) { out.push(current.trim()); current = ''; continue }
    current += ch
  }
  if (current.trim()) out.push(current.trim())
  return out
}
function matchesCompound(node, compound) {
  const tag = compound.match(/^[a-z][a-z0-9-]*/i)?.[0]
  if (tag && tag.toUpperCase() !== node.tagName) return false
  for (const [, cls] of compound.matchAll(/\.([a-z0-9_-]+)/gi)) if (!node.classList.has(cls)) return false
  for (const [, id] of compound.matchAll(/#([a-z0-9_-]+)/gi)) if (node.id !== id) return false
  for (const [, name, op, value] of compound.matchAll(/\[([a-z0-9-]+)(?:([~|^$*]?=)"?([^"\]]*)"?|)\]/gi)) {
    if (!(name in node.attrs)) return false
    if (op === '=' && node.attrs[name] !== value) return false
  }
  return true
}
function matchesDescendant(node, selector, scope) {
  const scoped = selector.startsWith(':scope > ')
  if (scoped) selector = selector.slice(8)
  const parts = selector.split(/\s+(?![^\[]*\])/).filter(Boolean)
  if (!matchesCompound(node, parts.pop())) return false
  let current = node.parentElement
  if (scoped && current !== scope) return false
  while (parts.length) {
    const part = parts.pop()
    if (part === '>') { if (!current) return false; continue }
    while (current && !matchesCompound(current, part)) { current = current.parentElement; if (current === scope) break }
    if (!current || !matchesCompound(current, part)) return false
    current = current.parentElement
  }
  return true
}
globalThis.getComputedStyle = node => node.style

function rect(node, x, y, w, h) { node.rect = new Rect(x, y, w, h); return node }

// One native view shaped like View.tsx: editor > [documentArea > viewport > document(surface(video), overlay)] + SheetTabs.
function officeView({ext = 'docx', parts = null} = {}) {
  const root = new Node('div', {'data-textpreview-body':''})
  const editor = new Node('div', {class:'editor'}, root)
  const area = new Node('div', {'data-office-document-area':''}, editor)
  const viewport = new Node('div', {'data-office-viewport':''}, area)
  const document = new Node('div', {class:'document'}, viewport)
  document.style.getPropertyValue = name => name === '--office-content-scale' ? '0.8' : ''
  const previews = new Node('div', {class:'pagePreviews'}, document)
  const p1 = new Node('canvas', {'data-office-page-preview':'0'}, previews), p2 = new Node('canvas', {'data-office-page-preview':'1'}, previews)
  const surface = new Node('div', {'data-office-surface':'', class:'surface'}, document)
  const media = new Node('div', {'aria-hidden':'true'}, surface)
  const video = new Node('video', {}, media); video.readyState = 4
  const canvas = new Node('canvas', {class:'canvas'}, surface)
  const overlay = new Node('div', {'data-office-interaction-overlay':''}, document)
  const selection = new Node('div', {'data-office-selection':''}, overlay)
  rect(root, 0, 0, 400, 300); rect(editor, 0, 0, 400, 300); rect(area, 0, 0, 400, 260); rect(viewport, 0, 0, 400, 260)
  rect(document, 0, -600, 400, 1200); rect(p1, 0, -600, 400, 600); rect(p2, 0, 0, 400, 600)
  rect(surface, 0, 0, 400, 260); rect(media, 0, 0, 400, 260); rect(video, 0, 0, 400, 260); rect(canvas, 0, 0, 400, 260)
  let tabs = null
  if (parts) {
    area.attrs.role = 'tabpanel'
    tabs = new Node('div', {role:'tablist'}, editor)
    parts.forEach(([index, name], i) => new Node('button', {role:'tab', id:'rp-sheet-' + index, 'aria-selected':i === parts.length - 1 ? 'true' : 'false',
      'aria-controls':'rp', text:name}, tabs))
    area.attrs['aria-labelledby'] = 'rp-sheet-' + parts[parts.length - 1][0]
  }
  return {root, editor, area, viewport, document, surface, media, video, canvas, overlay, selection, p1, p2, tabs,
    target: {root, renderer:'@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', name:'a.' + ext, ext, type:'Office'}}
}

test('match only the native office renderer with a mounted document area', () => {
  const view = officeView()
  assert.equal(officeAdapter.id, 'office')
  assert.equal(officeAdapter.match(view.target), true)
  assert.equal(officeAdapter.match({...view.target, renderer:'x/pdf'}), false)
  assert.equal(officeAdapter.match({...view.target, renderer:undefined}), false)
  assert.equal(officeAdapter.match({...view.target, root:new Node('div')}), false)
  assert.equal(officeAdapter.surface(view.target), view.viewport)
})

test('text mode appears only once a visible native selection exists after the overlay fades in', () => {
  const view = officeView()
  assert.deepEqual(officeAdapter.modes(view.target), ['region', 'element'])
  rect(view.selection, 20, 40, 120, 18)
  assert.deepEqual(officeAdapter.modes(view.target), ['region', 'element', 'text'])
  view.overlay.style.opacity = '0'
  assert.deepEqual(officeAdapter.modes(view.target), ['region', 'element'])
  assert.match(officeAdapter.select(view.target, {kind:'text'}).warning, /尚未绘制完成/)
  view.overlay.style.opacity = '1'
  view.selection.attrs['aria-hidden'] = 'true'
  assert.deepEqual(officeAdapter.modes(view.target), ['region', 'element'])
  assert.match(officeAdapter.hint(view.target), /Word/)
})

test('text selection reports client, document and normalized geometry with the Writer page', () => {
  const view = officeView()
  rect(view.selection, 20, 40, 120, 18)
  const s = officeAdapter.select(view.target, {kind:'text', rect:{x:20, y:40, width:120, height:18}})
  assert.equal(s.kind, 'text'); assert.equal(s.space, 'client')
  assert.deepEqual(s.rect, {x:20, y:40, width:120, height:18})
  assert.deepEqual(s.position, {x:20, y:640, width:120, height:18})
  assert.deepEqual(s.normalized, {x:20 / 400, y:640 / 1200, width:120 / 400, height:18 / 1200})
  assert.equal(s.page, 2); assert.equal(s.slide, undefined); assert.equal(s.sheet, undefined)
  assert.equal(s.text, undefined); assert.match(s.warning, /不读取/)
  assert.equal(s.details, undefined)
  assert.equal(s.sources.length, 1); assert.equal(s.sources[0].node, view.video)
  // The video is translated to its render window: its own client rectangle is the picture, not the mount's.
  assert.deepEqual(s.sources[0].bounds, {x:0, y:0, width:400, height:260})
})

test('a multi-line Writer selection keeps every visible segment and the union rectangle', () => {
  const view = officeView()
  rect(view.selection, 300, 30, 80, 16)
  const second = new Node('div', {'data-office-selection':''}, view.overlay); rect(second, 10, 46, 300, 16)
  const third = new Node('div', {'data-office-selection':''}, view.overlay); rect(third, 10, -650, 100, 16) // scrolled out
  const hidden = new Node('div', {'data-office-selection':''}, view.overlay); rect(hidden, 10, 62, 50, 16); hidden.attrs.hidden = ''
  const s = officeAdapter.select(view.target, {kind:'text'})
  assert.deepEqual(s.rect, {x:10, y:30, width:370, height:32})
  assert.equal(s.details['文字选区段数'], 2)
  assert.deepEqual(s.details['各段位置'], [{x:300, y:630, width:80, height:16}, {x:10, y:646, width:300, height:16}])
  assert.equal(s.sources.length, 2)
  assert.deepEqual(s.sources.map(x => x.rect), [{x:300, y:30, width:80, height:16}, {x:10, y:46, width:300, height:16}])
  // Element hit-test resolves the innermost segment under the point.
  assert.deepEqual(officeAdapter.select(view.target, {kind:'element', element:view.canvas, start:{x:320, y:38}}).rect, {x:300, y:30, width:80, height:16})
})

test('a selection scrolled out of view is clipped to the viewport or refused', () => {
  const view = officeView()
  rect(view.selection, 20, 240, 120, 60)
  const s = officeAdapter.select(view.target, {kind:'text'})
  assert.deepEqual(s.rect, {x:20, y:240, width:120, height:20})
  rect(view.selection, 20, -700, 120, 18)
  assert.deepEqual(officeAdapter.select(view.target, {kind:'text'}), {kind:'text', warning:'请先在文档中选中可见的文字'})
})

test('region mode clips the gesture to the viewport and never reads content', () => {
  const view = officeView()
  const s = officeAdapter.select(view.target, {kind:'region', rect:{x:-50, y:-10, width:900, height:100}})
  assert.deepEqual(s.rect, {x:0, y:0, width:400, height:90})
  assert.equal(s.text, undefined); assert.equal(s.page, 2); assert.equal(s.warning, undefined)
  assert.deepEqual(officeAdapter.select(view.target, {kind:'region', rect:{x:0, y:0, width:1, height:1}}), {kind:'region', warning:'所选内容不在可见范围内，请滚动后再试'})
  assert.deepEqual(officeAdapter.select(view.target, {kind:'region'}), {kind:'region', warning:'未识别的框选区域'})
})

test('element mode resolves the native marker under the point because markers ignore pointer events', () => {
  const view = officeView()
  rect(view.selection, 20, 40, 120, 18)
  const s = officeAdapter.select(view.target, {kind:'element', element:view.canvas, start:{x:60, y:50}})
  assert.deepEqual(s.rect, {x:20, y:40, width:120, height:18})
  assert.deepEqual(officeAdapter.select(view.target, {kind:'element', element:view.selection}).rect, s.rect)
  assert.match(officeAdapter.select(view.target, {kind:'element', element:view.canvas, start:{x:300, y:200}}).warning, /没有原生选区/)
  assert.match(officeAdapter.select(view.target, {kind:'element', element:view.video, start:{x:1, y:1}}).warning, /点选/)
  assert.match(officeAdapter.select(view.target, {kind:'element'}).warning, /点选/)
  const graphic = new Node('div', {'data-office-graphic-selection':''}, view.overlay)
  rect(graphic, 10, 30, 200, 60)
  assert.deepEqual(officeAdapter.select(view.target, {kind:'element', element:view.canvas, start:{x:60, y:50}}).rect, {x:20, y:40, width:120, height:18})
})

test('Excel: aria-labelledby finds the active sheet tab; cell mode names the sheet without an address', () => {
  const view = officeView({ext:'xlsx', parts:[[0, 'Sheet1'], [2, 'Data 2026']]})
  new Node('button', {'aria-label':'select sheet'}, view.area)
  const cursor = new Node('div', {'data-office-cell-cursor':''}, view.overlay)
  rect(cursor, 100, 50, 80, 20)
  assert.deepEqual(officeAdapter.modes(view.target), ['region', 'element', 'cell'])
  const s = officeAdapter.select(view.target, {kind:'cell'})
  assert.equal(s.sheet, 'Data 2026'); assert.equal(s.cells, undefined); assert.equal(s.page, undefined); assert.equal(s.slide, undefined)
  assert.equal(s.details['原生表格选择'], '可用（单元格光标矩形，不含地址和内容）')
  assert.match(s.warning, /不读取单元格地址/)
  rect(view.selection, 10, 10, 30, 10)
  assert.deepEqual(officeAdapter.modes(view.target), ['region', 'element', 'cell', 'text'])
  view.tabs.children[0].attrs['aria-selected'] = 'true'; view.tabs.children[1].attrs['aria-selected'] = 'false'
  view.area.attrs['aria-labelledby'] = 'rp-sheet-0'
  assert.equal(officeAdapter.select(view.target, {kind:'cell'}).sheet, 'Sheet1')
  view.area.id = 'other'
  assert.equal(officeAdapter.select(view.target, {kind:'cell'}).sheet, undefined)
  assert.match(officeAdapter.hint(view.target), /Excel/)
})

test('PowerPoint: the active tab id suffix is the real slide index; ext decides the type', () => {
  const view = officeView({ext:'pptx', parts:[[0, '1'], [4, '5']]})
  rect(view.selection, 20, 40, 120, 18)
  const s = officeAdapter.select(view.target, {kind:'text'})
  assert.equal(s.slide, 5); assert.equal(s.page, undefined)
  // Writer canvases must not be mistaken for slides when the tab already names the slide.
  view.p2.attrs['data-office-page-preview'] = '9'
  assert.equal(officeAdapter.select(view.target, {kind:'text'}).slide, 5)
  // Without tabs a presentation falls back to the canvas index only.
  const bare = officeView({ext:'pptx'})
  bare.p1.remove = true; bare.document.children[0].children.length = 0
  rect(bare.selection, 20, 40, 120, 18)
  assert.equal(officeAdapter.select(bare.target, {kind:'text'}).slide, undefined)
  const slide = new Node('canvas', {'data-office-page-preview':'2'}, bare.document.children[0])
  rect(slide, 0, 0, 400, 600)
  assert.equal(officeAdapter.select(bare.target, {kind:'text'}).slide, 3)
})

test('slideshow, missing area and unready frames degrade with explicit Chinese warnings', () => {
  const view = officeView()
  assert.equal(officeAdapter.canCapture(view.target), true)
  assert.match(officeAdapter.select(view.target, {kind:'page'}).warning, /不支持/)
  const bare = {...view.target, root:new Node('div', {'data-textpreview-body':''})}
  assert.match(officeAdapter.select(bare, {kind:'region', rect:{x:0, y:0, width:10, height:10}}).warning, /尚未就绪/)
  assert.equal(officeAdapter.modes(bare).length, 2)
  // Presenting turns the editor itself into a modal dialog (View.tsx useModalLayer).
  const setPlaying = on => { if (on) { view.editor.attrs.role = 'dialog'; view.editor.attrs['aria-modal'] = 'true' } else { delete view.editor.attrs.role; delete view.editor.attrs['aria-modal'] } }
  setPlaying(true)
  assert.equal(officeAdapter.canCapture(view.target), false)
  assert.match(officeAdapter.select(view.target, {kind:'text'}).warning, /放映/)
  assert.match(officeAdapter.hint(view.target), /放映/)
  setPlaying(false)
  // A hidden mount disqualifies the video, but a static page canvas still allows a capture.
  view.surface.attrs.hidden = ''
  assert.equal(officeAdapter.canCapture(view.target), true)
  view.p1.hidden = true; view.p2.hidden = true
  assert.equal(officeAdapter.canCapture(view.target), false)
  view.p2.hidden = false
  rect(view.selection, 20, 40, 120, 18)
  const s = officeAdapter.select(view.target, {kind:'text'})
  assert.equal(s.sources[0].node, view.p2)
  assert.equal(s.details['截图来源'], '静态页预览（原生帧不可用，可能缺少实时内容）')
})

test('without a video frame the static page canvas stands alone as the capture source', () => {
  const view = officeView()
  view.video.readyState = 0
  rect(view.selection, 20, 40, 120, 18)
  const s = officeAdapter.select(view.target, {kind:'text'})
  assert.equal(officeAdapter.canCapture(view.target), true)
  assert.equal(s.sources.length, 1); assert.equal(s.sources[0].node, view.p2)
  assert.deepEqual(s.sources[0].bounds, {x:0, y:0, width:400, height:600})
  view.p2.hidden = true
  const none = officeAdapter.select(view.target, {kind:'text'})
  assert.equal(none.sources, undefined)
  assert.match(none.warning, /没有可截取的原生画面/)
})

test('a video whose render window lags behind scrolling does not cover the selection', () => {
  const view = officeView()
  rect(view.selection, 20, 40, 120, 18)
  // The translated video window sits below the selection after a scroll; the canvas must take over.
  rect(view.video, 0, 100, 400, 160)
  const s = officeAdapter.select(view.target, {kind:'text'})
  assert.equal(s.sources[0].node, view.p2)
  assert.match(s.details['截图来源'], /静态页预览/)
  // Outside every page canvas: explicit warning instead of a guessed picture.
  rect(view.p2, 0, 300, 400, 600)
  assert.match(officeAdapter.select(view.target, {kind:'text'}).warning, /没有可截取的原生画面/)
})

test('stamp changes with zoom, scroll, part, playback and frame geometry', () => {
  const view = officeView({parts:[[0, 'Sheet1'], [1, 'Sheet2']]})
  const base = officeAdapter.stamp(view.target)
  assert.ok(base.startsWith('1|'))
  view.viewport.scrollTop = 40
  const scrolled = officeAdapter.stamp(view.target)
  assert.notEqual(scrolled, base)
  view.document.style.getPropertyValue = () => '1.5'
  const zoomed = officeAdapter.stamp(view.target)
  assert.notEqual(zoomed, scrolled)
  view.document.style.getPropertyValue = () => '0.8'
  rect(view.video, 0, 20, 400, 240)
  const moved = officeAdapter.stamp(view.target)
  assert.notEqual(moved, zoomed)
  rect(view.video, 0, 0, 400, 260)
  view.video.readyState = 0
  const unready = officeAdapter.stamp(view.target)
  assert.notEqual(unready, moved)
  view.video.readyState = 4
  view.editor.attrs.role = 'dialog'; view.editor.attrs['aria-modal'] = 'true'
  assert.notEqual(officeAdapter.stamp(view.target), unready)
})

test('the adapter never guesses text, cells or addresses it cannot observe', () => {
  const view = officeView()
  rect(view.selection, 20, 40, 120, 18)
  for (const kind of ['text', 'region']) {
    const s = officeAdapter.select(view.target, {kind, ...(kind === 'region' ? {rect:{x:0, y:0, width:50, height:50}} : {})})
    for (const key of ['text', 'cells', 'context']) assert.equal(s[key], undefined)
    assert.equal(typeof s.rect.width, 'number'); assert.equal(typeof s.position.x, 'number')
  }
})

test('adapter source stays plain script: no code loading, network, storage or content access', () => {
  const source = officeAdapter.toString()
  assert.doesNotMatch(source, /\b(?:eval|Function|import|require|fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|innerText|innerHTML|outerHTML)\b/u)
  assert.doesNotMatch(source, /\.(?:value|defaultValue|checked|cookie|srcObject|currentSrc)\b/u)
  assert.equal(officeAdapter.id, 'office')
  assert.deepEqual(Object.keys(officeAdapter).sort(), ['canCapture', 'hint', 'id', 'match', 'modes', 'select', 'stamp', 'surface'])
})

test('Writer: cross-page segments keep separate verified pages, including ambiguous or hidden previews',()=>{
  const v=officeView()
  rect(v.p1,0,-500,400,600); rect(v.p2,0,110,400,600); rect(v.selection,20,70,90,18)
  rect(new Node('div',{'data-office-selection':''},v.overlay),20,120,100,16)
  const read=()=>officeAdapter.select(v.target,{kind:'text'})
  const s=read(); assert.equal(s.page,undefined)
  assert.deepEqual(s.details.各段页内位置.map(p=>p.页码),[1,2])
  assert.equal(s.details.各段页内位置[1].页内比例.y,10/600)
  rect(new Node('canvas',{'data-office-page-preview':'7'},v.document),0,110,400,600)
  assert.equal(read().details.各段页内位置[1],'页码未核实')
  v.p1.hidden=true; assert.equal(read().details.各段页内位置,undefined)
})
test('overlapping frames cannot double-count one line or use a partially covered fallback',()=>{
  const v=officeView(); rect(v.selection,20,40,90,18); rect(v.video,0,0,300,65)
  rect(new Node('div',{'data-office-selection':''},v.overlay),20,120,100,16)
  rect(new Node('video',{},v.media),0,0,300,65).readyState=4
  const read=()=>officeAdapter.select(v.target,{kind:'text'})
  assert.equal(read().sources,undefined)
  rect(v.video,0,42,300,200); assert.equal(read().sources,undefined)
})
test('Impress: only a visible graphic marker proves an object, not its type',()=>{
  const v=officeView({ext:'pptx',parts:[[0,'Slide 1']]})
  const obj=rect(new Node('div',{'data-office-graphic-selection':''},v.overlay),12,10,90,45)
  const read=()=>officeAdapter.select(v.target,{kind:'element',start:{x:18,y:20},element:v.canvas})
  const before=officeAdapter.stamp(v.target); assert.match(read().details.对象定位,/类型未知/)
  rect(obj,10,10,90,45); assert.notEqual(before,officeAdapter.stamp(v.target))
  v.overlay.style.opacity='0'; assert.equal(read().rect,undefined)
})
test('Calc: native range is not a cell address and clipped rows are identified',()=>{
  const v=officeView({ext:'xlsx',parts:[[0,'Data']]}); rect(v.selection,20,250,180,48)
  const s=officeAdapter.select(v.target,{kind:'text'})
  assert.equal(s.details.范围段数,1); assert.equal(s.cells,undefined); assert.match(s.warning,/视口外/)
})
