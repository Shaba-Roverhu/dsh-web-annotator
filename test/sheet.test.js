import test from 'node:test'
import assert from 'node:assert/strict'
import {sheetAdapter} from '../src/sheet.js'
import {detectCapabilities} from '../src/core.js'

// Minimal fake of the FortuneSheet DOM that the adapter reads. Geometry is in client pixels.
function rect(left, top, width, height) { return {left, top, right: left + width, bottom: top + height, width, height} }
function node({classes = [], id = '', tag = '', text = '', box = null, attrs = {}, style = {}, children = []} = {}) {
  const el = {
    id, tag, textContent: text, style, isConnected: true, attrs, children, classes,
    clientWidth: box?.width ?? 0, clientHeight: box?.height ?? 0, scrollLeft: 0, scrollTop: 0,
    getBoundingClientRect: () => box ?? rect(0, 0, 0, 0),
    matches(selector) { return selector.split(',').some(s => sheetMatch(el, s.trim())) },
    closest(selector) { let cur = el; while (cur) { if (selector.split(',').some(s => sheetMatch(cur, s.trim()))) return cur; cur = cur.parent } return null },
    querySelector(selector) { const found = sheetQuery(el, selector); return found.length ? found[0] : null },
    querySelectorAll(selector) { return sheetQuery(el, selector) }
  }
  children.forEach(c => { c.parent = el })
  return el
}
function sheetMatch(el, selector) {
  // Supports [attr], [attr="v"], .class, tag, and compound forms used by the adapter.
  const m = /^(\w+)?(#(?:[\w-]+))?((?:\.[\w-]+|\[[^\]]+\])*)$/.exec(selector)
  if (!m) return false
  if (m[1] && el.tag !== m[1]) return false
  if (m[2] && el.id !== m[2].slice(1)) return false
  const parts = m[3].match(/\.[\w-]+|\[[^\]]+\]/g) || []
  return parts.every(p => {
    if (p[0] === '.') return el.classes.includes(p.slice(1))
    const [, key, value] = /^\[([^=\]]+)(?:="?([^\]]*)"?)?\]$/.exec(p)
    return value === undefined ? key in el.attrs : el.attrs[key] === value
  })
}
function sheetQuery(el, selector) {
  const chain = selector.split(' ').filter(Boolean)
  const out = []
  // Descendant combinator: match each segment on some descendant path.
  function search(cur, idx) {
    for (const c of cur.children) {
      if (sheetMatch(c, chain[idx])) {
        if (idx + 1 === chain.length) out.push(c); else search(c, idx + 1)
      }
      search(c, idx)
    }
  }
  search(el, 0)
  return out
}

function fixture({name = 'B2:D4', boxes = [[100, 40, 90, 60]], focus = null, fx = '', sheetName = 'Sheet1', active = true,
  formulaWarning = false, freeze = null, nameBox = true, tabs = 1, hidden = false} = {}) {
  const selectionChildren = boxes.map(([l, t, w, h]) => node({classes: ['luckysheet-cell-selected'], box: rect(l, t, w, h)}))
  const selection = node({id: 'luckysheet-cell-selected-boxs', children: selectionChildren})
  const oldCopy = node({id:'fortune-selection-copy',children:[node({classes:['fortune-selection-copy'],box:rect(200,190,80,20)})]})
  const focusNode = focus ? node({classes: ['luckysheet-cell-selected-focus'], box: rect(...focus)}) : null
  const nameBoxNode = nameBox ? node({classes: ['fortune-name-box'], text: name}) : null
  const fxNode = fx ? node({id: 'luckysheet-functionbox-cell', classes: ['fortune-fx-input'], text: fx}) : null
  const warn = formulaWarning ? node({attrs: {'data-excel-formula-warning': ''}}) : null
  // The host hides both handles with display:none; only the inline offset is readable.
  const colFreeze = node({classes: ['fortune-cols-freeze-handle'], style: {left: freeze?.columns ? '120px' : '0px', display: 'none'}, box: rect(0, 0, 0, 0)})
  const rowFreeze = node({classes: ['fortune-rows-freeze-handle'], style: {top: freeze?.rows ? '40px' : '0px', display: 'none'}, box: rect(0, 0, 0, 0)})
  const tabList = Array.from({length: tabs}, (_,i)=>node({classes:['luckysheet-sheets-item',i===0&&active?'luckysheet-sheets-item-active':''],children:[
    node({classes:['luckysheet-sheets-item-name'],text:i===0?sheetName:'Other'+i})
  ]}))
  const tabsRoot=node({id:'fortune-sheettab-container',children:tabList})
  const scrollX = node({classes: ['luckysheet-scrollbars', 'luckysheet-scrollbar-x']})
  const scrollY = node({classes: ['luckysheet-scrollbars', 'luckysheet-scrollbar-y']})
  scrollX.scrollLeft = 0; scrollY.scrollTop = 0
  const canvas = node({tag: 'canvas', classes: ['fortune-sheet-canvas'], box: rect(46, 20, 450, 350), attrs: {'aria-hidden': 'true'}})
  const area = node({classes: ['fortune-cell-area'], box: rect(50, 30, 400, 300), children: [oldCopy, selection, focusNode, canvas].filter(Boolean)})
  const container = node({classes: ['fortune-container'], box: rect(0, 0, 500, 400), attrs: hidden ? {hidden: ''} : {}, children: [
    nameBoxNode, fxNode, warn, colFreeze, rowFreeze, tabsRoot, scrollX, scrollY, area
  ].filter(Boolean)})
  const section = node({attrs: {'data-excel-preview': ''}, children: [container]})
  const root = node({attrs: {'data-textpreview-body': ''}, box: rect(0, 0, 800, 600), children: [section]})
  root.clientWidth = 800; root.clientHeight = 600
  container.clientWidth = 500; container.clientHeight = 400
  area.clientWidth = 400; area.clientHeight = 300
  return {root, container, area, scrollX, scrollY, nameBoxNode, tabList,
    target: {root, renderer: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/excel', ext: 'xlsx', name: 'book.xlsx', type: 'Excel'}}
}

// The adapter calls the global getComputedStyle; fake nodes report display from style.
globalThis.getComputedStyle = el => ({display: el.style.display ?? 'block', visibility: el.style.visibility ?? 'visible'})

test('Office spreadsheet fallback and the delimited renderer share the real grid, but HTML cannot',()=>{
  const f=fixture(),doc={defaultView:{innerWidth:850,innerHeight:650}}
  f.root.ownerDocument=f.area.ownerDocument=doc
  const resolve=renderer=>detectCapabilities({...f.target,kind:'text',renderer})
  for(const id of ['office','excel']) {
    assert.equal(resolve(id).adapter.id,'sheet');assert.deepEqual(resolve(id).modes,['cell','region'])
  }
  assert.equal(resolve('html').adapter.id,'region')
})

test('match by renderer id or by the Excel preview marker', () => {
  const f = fixture()
  assert.equal(sheetAdapter.match(f.target), true)
  assert.equal(sheetAdapter.match({...f.target, renderer: 'excel'}), true)
  assert.equal(sheetAdapter.match({...f.target, renderer: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/pdf', root: null}), false)
  assert.equal(sheetAdapter.match({...f.target, renderer: 'pdf'}), true, 'the DOM marker is authoritative')
  assert.equal(sheetAdapter.match({...f.target, renderer: 'excel', root: node({})}), false, 'a renderer id alone never matches')
  const hidden = fixture({hidden: true})
  assert.equal(sheetAdapter.match({...hidden.target, renderer: 'pdf'}), false)
  assert.deepEqual(sheetAdapter.modes(f.target), ['cell', 'region'])
  assert.equal(sheetAdapter.id, 'sheet')
})

test('surface and capture capability come from the cell area and canvas', () => {
  const f = fixture()
  assert.equal(sheetAdapter.surface(f.target), f.area)
  assert.equal(sheetAdapter.canCapture(f.target), true)
  const noCanvas = fixture()
  noCanvas.area.children = noCanvas.area.children.filter(c => c.tag !== 'canvas')
  assert.equal(sheetAdapter.canCapture(noCanvas.target), false)
  assert.equal(sheetAdapter.surface({root: null}), null)
})

test('cell selection reads the name box and the native selection boxes', () => {
  const f = fixture({name: 'B2:D4', boxes: [[100, 40, 150, 60]]})
  const s = sheetAdapter.select(f.target, {kind: 'cell'}, {extractText: true})
  assert.equal(s.kind, 'cell')
  assert.equal(s.space, 'client')
  assert.equal(s.cells, 'B2:D4')
  assert.equal(s.sheet, 'Sheet1')
  assert.deepEqual(s.details, {行数: 3, 列数: 3})
  // The previous copy outline is ignored; only the live selection is offset by the area origin (50, 30).
  assert.deepEqual(s.position, {x: 50, y: 10, width: 150, height: 60})
  assert.deepEqual(s.rect, {x: 100, y: 40, width: 150, height: 60})
  assert.equal(s.warning, undefined)
  assert.equal(s.text, undefined, 'multi-cell selection never takes the focus cell text')
  assert.equal(s.context, undefined, 'context is opt-in')
  assert.equal(s.sources?.length, 1, 'the painted canvas is the capture source')
  assert.equal(s.sources[0].node.tag, 'canvas')
  assert.deepEqual(s.sources[0].rect, s.rect, 'the source crop is the selection rectangle')
})

test('a merged focus cell expands to its whole range and carries its displayed text', () => {
  const f = fixture({name: 'A1:B2', boxes: [[50,30,120,40]], focus: [50, 30, 120, 40], fx: '合计'})
  const s = sheetAdapter.select(f.target, {kind: 'cell'}, {extractText: true})
  assert.equal(s.cells, 'A1:B2')
  assert.deepEqual(s.rect, {x: 50, y: 30, width: 120, height: 40})
  assert.equal(s.text, undefined, 'a multi-cell selection never exposes the focus text')
  const single = fixture({name: 'C7', boxes: [[150, 80, 73, 19]], fx: '  42.5\u202e '})
  assert.equal(sheetAdapter.select(single.target, {kind: 'cell'}, {}).text, undefined, 'text is opt-in through extractText')
  const t = sheetAdapter.select(single.target, {kind: 'cell'}, {includeContext: true, extractText: true})
  assert.equal(t.cells, 'C7')
  assert.equal(t.text, '42.5', 'control characters are replaced and trimmed')
  assert.deepEqual(t.details, {行数: 1, 列数: 1, 行: 7, 列: 'C'})
  assert.match(t.context, /选区 C7/)
  assert.match(t.context, /焦点格 42\.5/)
})

test('a visible formula bar is quoted as data, never interpreted or reported as a cached result', () => {
  const f = fixture({name: 'E1', boxes: [[75, 40, 73, 19]], fx: '=SUM(A1:A9)', formulaWarning: true})
  const s = sheetAdapter.select(f.target, {kind: 'cell'}, {extractText: true})
  assert.equal(s.text, undefined)
  assert.equal(s.details.公式栏原文,'=SUM(A1:A9)')
  assert.match(s.warning, /未重新计算/)
  const ctx = sheetAdapter.select(f.target, {kind: 'cell'}, {includeContext: true, extractText: true})
  assert.equal(ctx.context,undefined)
  const off=sheetAdapter.select(f.target,{kind:'cell'},{extractText:false,includeContext:true})
  assert.equal(off.details.公式栏原文,undefined)
})

test('freeze panes and sheet prefixes are reported, and warnings are joined', () => {
  const f = fixture({name: "'数据'!A1:B2", boxes: [[0, 0, 100, 40]], freeze: {columns: true, rows: true}, formulaWarning: true, active: false})
  const s = sheetAdapter.select(f.target, {kind: 'cell'}, {})
  assert.equal(s.cells, 'A1:B2')
  assert.equal(s.sheet, '数据', 'a cross-sheet prefix names the sheet when no active tab is marked')
  assert.match(s.warning, /冻结窗格/)
  assert.match(s.warning, /未重新计算/)
  assert.match(sheetAdapter.hint(f.target), /已冻结行列/)
  assert.match(sheetAdapter.hint(fixture().target), /^先在表格中拖选单元格/)
})

test('missing name box or an unparseable address yields no cell selection and a clear hint', () => {
  const missing = fixture({nameBox: false})
  assert.equal(sheetAdapter.select(missing.target, {kind: 'cell'}, {}), null)
  assert.match(sheetAdapter.hint(missing.target), /未显示名称框/)
  for (const name of ['', 'A0', 'A1:C0', 'ZZZZ1', 'A1048577', '1A', 'A 1:B']) {
    const f = fixture({name})
    assert.equal(sheetAdapter.select(f.target, {kind: 'cell'}, {}), null, name)
  }
  const none = fixture({boxes: [], focus: null})
  assert.equal(sheetAdapter.select(none.target, {kind: 'cell'}, {}), null, 'no visible selection box')
  assert.equal(sheetAdapter.select(none.target, {kind: 'text'}, {}), null, 'unsupported mode')
  assert.equal(sheetAdapter.select(none.target, null, {}), null)
})

test('selection boxes hidden by CSS or outside the area do not widen the result', () => {
  const f = fixture({name: 'B2', boxes: [[100, 40, 50, 20], [0, 0, 50, 20]]})
  f.area.children.find(c => c.id === 'luckysheet-cell-selected-boxs').children[1].style.display = 'none'
  const s = sheetAdapter.select(f.target, {kind: 'cell'}, {})
  assert.deepEqual(s.position, {x: 50, y: 10, width: 50, height: 20})
  // A box clipped by the area edge is cut inwards, never expanded.
  const clipped = fixture({name: 'A1', boxes: [[430, 300, 100, 100]]})
  const c = sheetAdapter.select(clipped.target, {kind: 'cell'}, {})
  assert.deepEqual(c.position, {x: 380, y: 270, width: 20, height: 30})
})

test('missing freeze handles degrade to no freeze and CSV-style sheets work without formulas', () => {
  const f = fixture({name: 'A1:B2'})
  // Remove both handles entirely.
  f.container.children = f.container.children.filter(c => !c.classes.includes('fortune-cols-freeze-handle') && !c.classes.includes('fortune-rows-freeze-handle'))
  const s = sheetAdapter.select(f.target, {kind: 'cell'}, {})
  assert.equal(s.warning, undefined)
  assert.doesNotMatch(sheetAdapter.hint(f.target), /冻结/)
  // A delimited file preview: single sheet, no formula warning marker, literal text.
  const csv = fixture({name: 'B2', boxes: [[100, 40, 73, 19]], fx: 'plain,text', tabs: 1, sheetName: 'CSV'})
  const c = sheetAdapter.select(csv.target, {kind: 'cell'}, {extractText: true})
  assert.equal(c.sheet, 'CSV')
  assert.equal(c.text, 'plain,text')
  assert.equal(c.warning, undefined)
})

test('region mode clips the gesture rectangle to the cell area with a warning and no cell address', () => {
  const f = fixture()
  const s = sheetAdapter.select(f.target, {kind: 'region', rect: {x: 60.4, y: 39.6, width: 500, height: 50}}, {})
  assert.equal(s.kind, 'region')
  assert.equal(s.cells, undefined)
  assert.deepEqual(s.rect, {x: 61, y: 40, width: 389, height: 49})
  assert.deepEqual(s.position, {x: 11, y: 10, width: 389, height: 49})
  assert.match(s.warning, /未解析单元格地址/)
  assert.deepEqual(s.sources, [{node: f.area.children.find(c => c.tag === 'canvas'), rect: {x: 61, y: 40, width: 389, height: 49}, bounds: {x: 46, y: 20, width: 450, height: 350}}])
  assert.equal(sheetAdapter.select(f.target, {kind: 'region'}, {}), null, 'a region without a rectangle is not a selection')
  assert.equal(sheetAdapter.select(f.target, {kind: 'region', rect: {x: 0, y: 0, width: 10, height: 10}}, {}), null, 'outside the cell area')
})

test('stamp changes with scroll, selection, layout and sheet count', () => {
  const f = fixture()
  const base = sheetAdapter.stamp(f.target)
  assert.match(base, /^B2:D4\|0\|0\|400\|300\|1\|Sheet1$/)
  f.scrollX.scrollLeft = 120
  assert.notEqual(sheetAdapter.stamp(f.target), base)
  f.scrollX.scrollLeft = 0
  f.nameBoxNode.textContent = 'A1'
  assert.notEqual(sheetAdapter.stamp(f.target), base)
  f.nameBoxNode.textContent = 'B2:D4'
  f.area.clientWidth = 300
  assert.notEqual(sheetAdapter.stamp(f.target), base)
  f.area.clientWidth = 400
  f.tabList[0].children[0].textContent='Other'
  assert.notEqual(sheetAdapter.stamp(f.target), base)
  assert.equal(sheetAdapter.stamp({root: null}), '')
})

test('multiple disjoint ranges do not receive a single address or a union screenshot',()=>{
  const f=fixture({boxes:[[100,50,80,22],[200,120,80,22]]})
  const s=sheetAdapter.select(f.target,{kind:'cell'},{extractText:true})
  assert.match(s.warning,/连续区域/);assert.equal(s.cells,undefined);assert.equal(s.sources,undefined)
})
test('scroll offset alone is not a freeze and a stale copy outline cannot create a selection',()=>{
  const f=fixture({freeze:{columns:true,rows:true},boxes:[],focus:null})
  f.scrollX.scrollLeft=120;f.scrollY.scrollTop=40
  assert.doesNotMatch(sheetAdapter.hint(f.target),/冻结/)
  assert.equal(sheetAdapter.select(f.target,{kind:'cell'},{}),null)
})

test('address and sheet names must agree; quotes and exclamation marks are parsed as data',()=>{
  const read=(name,options={})=>sheetAdapter.select(fixture({name,...options}).target,{kind:'cell'})
  for (const bad of ['A 1','A01',"'A'!B!C3",'A1 '+' '.repeat(90)+'Z','123!']) assert.equal(read(bad),null)
  assert.equal(read("'Elsewhere'!B2").cells,undefined)
  const s=read("'I''m!here'!$B$2:$E$9",{active:false})
  assert.equal(s.sheet,"I'm!here"); assert.equal(s.cells,'B2:E9')
})
test('preserve actual canvas bounds, suppress hidden values and track formula changes only by request',()=>{
  const f=fixture({name:'B2',fx:'=B1+1'}), opt={extractText:true}
  const bar=f.container.querySelector('#luckysheet-functionbox-cell')
  f.area.querySelector('canvas').getBoundingClientRect=()=>rect(-8.5,10.2,500,350)
  const read=()=>sheetAdapter.select(f.target,{kind:'cell'},opt)
  const stamp=sheetAdapter.stamp(f.target,opt), off=sheetAdapter.stamp(f.target)
  assert.equal(read().sources[0].bounds.x,-8.5); assert.match(read().valueSource,/公式栏/)
  bar.textContent='other'; assert.notEqual(stamp,sheetAdapter.stamp(f.target,opt)); assert.equal(off,sheetAdapter.stamp(f.target))
  bar.attrs.hidden=true; assert.equal(read().text,undefined)
  assert.equal(sheetAdapter.select(f.target,{kind:'region',rect:{x:60,y:68,width:20,height:30}}).sheet,'Sheet1')
})
