// Web (browser tab) adaptation: picker guest behaviour and pickPage host guards.
// Runs the real picker inside a minimal DOM stand-in; no third-party dependencies.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {picker} from '../src/picker.js'
import {activeBrowserTab, activeGuest, captureAllowed, pickPage} from '../src/browser.js'

const url = 'https://example.test/page'
const key = 'run-web'
const options = {mode:'element', label:'点选 · Esc 取消', timeoutMs:90000}

// ---- minimal DOM stand-in -----------------------------------------------------
class Rect {
  constructor(x=0, y=0, width=0, height=0) { Object.assign(this, {x, y, width, height}) }
  get left() { return this.x } get top() { return this.y }
  get right() { return this.x + this.width } get bottom() { return this.y + this.height }
}
class Style {
  constructor() { this.props = new Map() }
  setProperty(name, value) { this.props.set(name, value) }
}
class Node {
  constructor(tag) { this.localName = tag; this.children = []; this.parent = null; this.style = new Style(); this.isConnected = true }
  get parentElement() { return this.parent }
  append(...nodes) { for (const n of nodes) { n.parent = this; this.children.push(n) } }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null }
  matches() { return false } closest() { return null } querySelector() { return null }
}
class El extends Node {
  constructor(tag, rect, text='') { super(tag); this.rect = rect; this.text = text; this.attrs = {}; this.dataset = {} }
  getBoundingClientRect() { return this.rect }
  attachShadow() { const s = new Node('#shadow'); this.shadow = s; return s }
  setPointerCapture() {}
  checkVisibility() { return true }
}

function dom({width=800, height=600, elements=[], privateNodes=[], x=0, y=0} = {}) {
  const listeners = new Map()
  const html = new El('html', new Rect(0, 0, width, height))
  const body = new El('body', new Rect(0, 0, width, height))
  html.append(body)
  for (const el of elements) body.append(el)
  const target = elements[0] ?? body
  const document = {
    documentElement: html, hidden: false, designMode: 'off',
    createElement: tag => new El(tag, new Rect()),
    createTreeWalker: root => {
      const text = typeof root.text === 'string' ? root.text : ''
      let first = true
      return { nextNode() { if (!text || !first) return null; first = false; return {data:text, length:text.length, parentElement:root} } }
    },
    querySelectorAll: () => privateNodes,
    elementsFromPoint: (px, py) => elements.filter(el => px >= el.rect.x && px <= el.rect.right && py >= el.rect.y && py <= el.rect.bottom),
  }
  const win = {
    location: {href: url}, innerWidth: width, innerHeight: height,
    scrollX: x, scrollY: y,
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn) },
    removeEventListener() {},
    getComputedStyle: () => ({color:'rgb(0, 0, 0)', backgroundColor:'rgba(0, 0, 0, 0)', fontSize:'16px'}),
  }
  win.window = win; win.top = win
  const timers = new Set()
  win.setTimeout = (fn, ms) => { const t = {fn, ms}; timers.add(t); return t }
  win.clearTimeout = t => timers.delete(t)
  let frames = []
  win.requestAnimationFrame = fn => { frames.push(fn); return frames.length }
  win.cancelAnimationFrame = () => { frames = [] }
  const fire = (type, event={}) => { for (const fn of listeners.get(type) ?? []) fn({type, button:0, isPrimary:true, isTrusted:true, pointerId:1, preventDefault(){}, stopImmediatePropagation(){}, ...event}) }
  const paint = () => { const pending = frames; frames = []; for (const fn of pending) fn() }
  const settle = () => { paint(); paint() }
  const layer = () => html.children.find(c => c !== body)
  const layerCount = () => html.children.filter(c => c !== body).length
  return {win, document, fire, paint, settle, layer, layerCount, timers, listeners, target, html}
}

function run(ctx, action, arg=null) { return picker(url, key, action, arg) }
function click(ctx, x, y) {
  ctx.fire('pointerdown', {clientX:x, clientY:y}); ctx.fire('pointerup', {clientX:x, clientY:y})
}
function drag(ctx, from, to) {
  ctx.fire('pointerdown', {clientX:from.x, clientY:from.y}); ctx.fire('pointermove', {clientX:to.x, clientY:to.y}); ctx.fire('pointerup', {clientX:to.x, clientY:to.y})
}
// Build a vm-like environment by assigning the stand-in onto globalThis for the duration of a test.
async function withDom(spec, fn) {
  const ctx = dom(spec)
  const saved = {}
  for (const name of ['window','document','top','innerWidth','innerHeight','scrollX','scrollY','location','requestAnimationFrame','cancelAnimationFrame','setTimeout','clearTimeout','getComputedStyle','NodeFilter','HTMLUnknownElement','AbortController']) saved[name] = globalThis[name]
  Object.assign(globalThis, {
    window: ctx.win, top: ctx.win, document: ctx.document, location: ctx.win.location,
    requestAnimationFrame: ctx.win.requestAnimationFrame, cancelAnimationFrame: ctx.win.cancelAnimationFrame,
    setTimeout: ctx.win.setTimeout, clearTimeout: ctx.win.clearTimeout, getComputedStyle: ctx.win.getComputedStyle,
    NodeFilter: {SHOW_TEXT:4}, HTMLUnknownElement: class {},
  })
  Object.defineProperty(globalThis, 'innerWidth', {value: ctx.win.innerWidth, configurable: true})
  Object.defineProperty(globalThis, 'innerHeight', {value: ctx.win.innerHeight, configurable: true})
  Object.defineProperty(globalThis, 'scrollX', {get: () => ctx.win.scrollX, configurable: true})
  Object.defineProperty(globalThis, 'scrollY', {get: () => ctx.win.scrollY, configurable: true})
  try { return await fn(ctx, (action, arg) => run(ctx, action, arg)) } finally {
    for (const name of Object.keys(saved)) {
      if (saved[name] === undefined) delete globalThis[name]; else globalThis[name] = saved[name]
    }
  }
}

// ---- picker guest --------------------------------------------------------------
test('element pick: click resolves to the element rect, tag and short text, then cleans up', async () => {
  await withDom({elements:[new El('button', new Rect(10, 20, 120, 40), 'Save')]}, async (ctx, call) => {
    assert.equal(call('start', options), true)
    assert.equal(ctx.layerCount(), 1, 'exactly one shield layer is attached')
    assert.deepEqual(call('poll'), {status:'waiting'})
    click(ctx, 50, 30)
    assert.deepEqual(call('poll'), {status:'waiting'}, 'a selection waits for paint before it is exposed')
    ctx.settle()
    const reply = call('poll')
    assert.equal(reply.status, 'selected')
    assert.deepEqual(reply.selection.rect, {x:10, y:20, width:120, height:40})
    assert.equal(reply.selection.sensitive, false)
    assert.equal(reply.selection.tag, 'button')
    assert.equal(reply.selection.text, 'Save')
    assert.equal(call('stop'), true)
    assert.equal(ctx.layerCount(), 0, 'stop removes the shield layer')
    assert.equal(ctx.timers.size, 0, 'stop clears the expiry timer')
  })
})

test('region pick: drag crops inward to the viewport and never reports page text', async () => {
  await withDom({elements:[new El('p', new Rect(0, 0, 800, 600), 'Secret paragraph')]}, async (ctx, call) => {
    call('start', {...options, mode:'region'})
    drag(ctx, {x:100.4, y:50.7}, {x:300.2, y:200.9})
    ctx.settle()
    const {selection} = call('poll')
    assert.equal(selection.kind, 'region')
    assert.deepEqual(selection.rect, {x:101, y:51, width:199, height:149})
    assert.equal(selection.text, '')
    assert.equal(selection.tag, '')
  })
})

test('region pick is clipped to the viewport when dragged past the edge', async () => {
  await withDom({elements:[new El('p', new Rect(0, 0, 800, 600), 'x')]}, async (ctx, call) => {
    call('start', {...options, mode:'region'})
    drag(ctx, {x:-40, y:-40}, {x:2000, y:2000})
    ctx.settle()
    assert.deepEqual(call('poll').selection.rect, {x:0, y:0, width:800, height:600})
  })
})

test('extractText:false keeps the geometry but never reads or emits page text', async () => {
  await withDom({elements:[new El('p', new Rect(0, 0, 100, 30), 'me@example.com token')]}, async (ctx, call) => {
    call('start', {...options, extractText:false})
    click(ctx, 50, 15); ctx.settle()
    const {selection} = call('poll')
    assert.equal(selection.sensitive, false, 'extraction off means nothing was read, so nothing is sensitive')
    assert.equal(selection.text, '')
    assert.equal(selection.tag, 'p')
    assert.equal(selection.selector.length > 0, true)
  })
})

test('extractText defaults to on and still fails closed on sensitive-looking text', async () => {
  await withDom({elements:[new El('p', new Rect(0, 0, 100, 30), 'me@example.com')]}, async (ctx, call) => {
    call('start', options)
    click(ctx, 50, 15); ctx.settle()
    const {selection} = call('poll')
    assert.equal(selection.sensitive, true)
    assert.equal(selection.text, '')
  })
})

test('a non-boolean extractText is rejected before touching the page', async () => {
  await withDom({}, async (ctx, call) => {
    for (const bad of ['no', 0, null]) assert.throws(() => call('start', {...options, extractText:bad}), /Invalid picker options/)
    assert.equal(ctx.layerCount(), 0)
  })
})

test('scrolling after a selection cancels instead of reporting stale coordinates', async () => {
  await withDom({elements:[new El('button', new Rect(10, 20, 120, 40), 'Save')]}, async (ctx, call) => {
    call('start', options)
    click(ctx, 50, 30); ctx.settle()
    assert.equal(call('poll').status, 'selected')
    // Programmatic scroll that reaches the page before any scroll event is dispatched.
    ctx.win.scrollY = 40
    assert.deepEqual(call('poll'), {status:'cancelled'})
    assert.equal(ctx.layerCount(), 0)
  })
})

test('an element moved by layout after selection cancels the pick', async () => {
  const button = new El('button', new Rect(10, 20, 120, 40), 'Save')
  await withDom({elements:[button]}, async (ctx, call) => {
    call('start', options)
    click(ctx, 50, 30); ctx.settle()
    assert.equal(call('poll').status, 'selected')
    button.rect = new Rect(10, 60, 120, 40)
    assert.deepEqual(call('poll'), {status:'cancelled'})
  })
})

test('an element removed from the document after selection cancels the pick', async () => {
  const button = new El('button', new Rect(10, 20, 120, 40), 'Save')
  await withDom({elements:[button]}, async (ctx, call) => {
    call('start', options)
    click(ctx, 50, 30); ctx.settle()
    button.isConnected = false
    assert.deepEqual(call('poll'), {status:'cancelled'})
  })
})

test('a scroll event tears the picker down and releases the slot', async () => {
  await withDom({elements:[new El('button', new Rect(10, 20, 120, 40), 'Save')]}, async (ctx, call) => {
    call('start', options)
    ctx.fire('scroll')
    assert.equal(ctx.layerCount(), 0)
    assert.deepEqual(call('poll'), {status:'cancelled'})
  })
})

test('Escape stops the run; a second start replaces the first layer', async () => {
  await withDom({elements:[new El('button', new Rect(10, 20, 120, 40), 'Save')]}, async (ctx, call) => {
    call('start', options)
    ctx.fire('keydown', {key:'a'})
    assert.equal(ctx.layerCount(), 1, 'other keys are ignored')
    ctx.fire('keydown', {key:'Escape'})
    assert.equal(ctx.layerCount(), 0)
    call('start', options)
    call('start', options)
    assert.equal(ctx.layerCount(), 1, 'a late start never stacks a second shield')
  })
})

test('a control dragged into a region after pointerup hides the selection', async () => {
  const input = new El('input', new Rect(0, 0, 50, 50))
  await withDom({elements:[new El('p', new Rect(0, 0, 800, 600), 'x')], privateNodes:[input]}, async (ctx, call) => {
    call('start', {...options, mode:'region'})
    drag(ctx, {x:100, y:100}, {x:300, y:300}); ctx.settle()
    // The control moves into the crop after the gesture: the next poll must fail closed.
    input.rect = new Rect(150, 150, 40, 40)
    ctx.document.querySelectorAll = () => [input]
    assert.deepEqual(call('poll'), {status:'cancelled'})
    assert.equal(ctx.layerCount(), 0)
  })
})

// ---- pickPage host guards ------------------------------------------------------
function sidebar({tab = {sessionId:'s', tabId:'web', kind:'browser'}, showing = true} = {}) {
  return {
    mounted: {getSnapshot: () => 's'},
    active: () => ({id:'web'}),
    openTabs: {getSnapshot: () => [tab]},
    isShowingIn: () => showing,
  }
}
function guest(overrides = {}) {
  const state = {calls:[], url:url, connected:true, width:800, height:600, listeners:new Map(), selected:false, reply:null, captures:0}
  const view = {
    clientWidth: 800, clientHeight: 600, isConnected: true,
    getURL: () => state.url,
    executeJavaScript(script) {
      state.calls.push(script)
      const action = /"(start|poll|stop)"/.exec(script)?.[1]
      if (action === 'start') return Promise.resolve(true)
      if (action === 'stop') return Promise.resolve(true)
      return Promise.resolve(state.selected ? {status:'selected', selection:state.reply} : {status:'waiting'})
    },
    capturePage() { state.captures++; return Promise.resolve({toDataURL: () => 'data:image/png;base64,' + Buffer.from('png').toString('base64')}) },
    addEventListener(type, fn) { if (!state.listeners.has(type)) state.listeners.set(type, []); state.listeners.get(type).push(fn) },
    removeEventListener() {}, focus() {},
    ...overrides,
  }
  view.state = state
  return view
}
const replyFor = mode => ({kind:mode, sensitive:false, rect:{x:10, y:20, width:120, height:40}, viewport:{width:800, height:600}, tag:'button', selector:'#item', text:'Save', style:{fontSize:'15px'}})

async function pick({sb = sidebar(), view = guest(), mode = 'element', options = {}, signal = new AbortController().signal, page = null, before} = {}) {
  const {activeBrowserTab: _a, ...rest} = {}
  // Stub the DOM lookup that activeGuest performs.
  const matches = [view]
  globalThis.document = {querySelectorSelectorAll() { return matches }, querySelectorAll() { return matches }}
  const savedClosest = Object.prototype.hasOwnProperty.call(view, 'closest')
  view.closest = sel => sel.includes('dockkit-content') ? {dataset:{dockkitContent:'web'}} : sel.includes('sidebar-right-session') ? {dataset:{sidebarRightSession:'s'}} : null
  view.getAttribute = () => 'webview'
  try {
    const entry = await pickPage(sb, 's', mode, '点选 · Esc 取消', {timeoutSeconds:1, maxImageMiB:2, ...options}, signal)
    return {entry, state:view.state}
  } finally {
    delete globalThis.document
    if (!savedClosest) delete view.closest
  }
}

test('pickPage: the session, tab and layout checks run before any page script', async () => {
  const bad = [sidebar({tab:{sessionId:'other', tabId:'web', kind:'browser'}}), sidebar({tab:{sessionId:'s', tabId:'bg', kind:'browser'}}),
    sidebar({tab:{sessionId:'s', tabId:'web', kind:'file'}}), sidebar({showing:false})]
  for (const sb of bad) {
    const view = guest()
    await assert.rejects(pick({sb, view}), /chooseBrowser/)
    assert.equal(view.state.calls.length, 0, 'no script is injected into a tab that failed the checks')
  }
  await assert.rejects(pick({sb:{...sidebar(), mounted:{getSnapshot: () => 'other'}}}), /inactive/)
})

test('pickPage: activeGuest requires exactly one visible, attributed webview', () => {
  const make = attrs => ({clientWidth:800, clientHeight:600, isConnected:true, closest: sel => attrs[sel] ?? null, executeJavaScript(){}, getURL(){}})
  globalThis.document = {querySelectorAll: () => [
    make({'[data-dockkit-content]':{dataset:{dockkitContent:'web'}}, '[data-sidebar-right-session]':{dataset:{sidebarRightSession:'s'}}}),
  ]}
  try {
    assert.equal(typeof activeGuest(sidebar(), 's').getURL, 'function')
    const wrong = [
      {'[data-dockkit-content]':{dataset:{dockkitContent:'other'}}, '[data-sidebar-right-session]':{dataset:{sidebarRightSession:'s'}}},
      {'[data-dockkit-content]':{dataset:{dockkitContent:'web'}}, '[data-sidebar-right-session]':{dataset:{sidebarRightSession:'other'}}},
      {'[data-dockkit-content]':{dataset:{dockkitContent:'web'}}, '[data-sidebar-right-session]':{dataset:{sidebarRightSession:'s'}}, '[hidden],[inert],[aria-hidden="true"]':{}},
    ]
    for (const attrs of wrong) {
      globalThis.document.querySelectorAll = () => [make(attrs)]
      assert.throws(() => activeGuest(sidebar(), 's'), /chooseBrowser/)
    }
    const zero = make({'[data-dockkit-content]':{dataset:{dockkitContent:'web'}}, '[data-sidebar-right-session]':{dataset:{sidebarRightSession:'s'}}})
    zero.clientWidth = 0
    globalThis.document.querySelectorAll = () => [zero]
    assert.throws(() => activeGuest(sidebar(), 's'), /chooseBrowser/)
    globalThis.document.querySelectorAll = () => []
    assert.throws(() => activeGuest(sidebar(), 's'), /chooseBrowser/)
  } finally { delete globalThis.document }
})

test('pickPage: extractText defaults to on and the start script carries the flag', async () => {
  const view = guest()
  view.state.selected = true; view.state.reply = replyFor('element')
  const {entry, state} = await pick({view})
  assert.equal(entry.selection.text, 'Save')
  assert.match(state.calls[0], /"extractText":true/)
})

test('pickPage: extractText:false strips text on the Host even if the guest leaks it', async () => {
  for (const reply of [replyFor('element'), {...replyFor('element'), text:'leaked secret'}, {...replyFor('region'), text:'leaked secret'}]) {
    const view = guest()
    view.state.selected = true; view.state.reply = reply
    const {entry, state} = await pick({view, mode:reply.kind, options:{extractText:false}})
    assert.match(state.calls[0], /"extractText":false/)
    assert.equal(entry.selection.text, undefined)
    assert.equal('text' in entry.selection, false, 'no text key at all reaches the draft')
    assert.equal(JSON.stringify(entry).includes('leaked'), false)
  }
})

test('pickPage: a non-false extractText value keeps extraction on', async () => {
  for (const value of [undefined, true, 'false', 0, null]) {
    const view = guest()
    view.state.selected = true; view.state.reply = replyFor('element')
    const {entry, state} = await pick({view, options:{extractText:value}})
    assert.equal(entry.selection.text, 'Save')
    assert.match(state.calls[0], /"extractText":true/)
  }
})

test('pickPage: the crop is bounded by captureAllowed and the page is re-checked after it', async () => {
  const view = guest()
  view.state.selected = true; view.state.reply = replyFor('element')
  const {entry, state} = await pick({view, options:{withImage:true}})
  assert.equal(state.captures, 1)
  assert.equal(entry.file?.type, 'image/png')
  assert.equal(entry.skipped, false)
  assert.match(state.calls.at(-1), /"stop"/)
})

test('pickPage: a sensitive selection never reaches capturePage', async () => {
  const view = guest()
  view.state.selected = true; view.state.reply = {...replyFor('element'), sensitive:true}
  const {entry, state} = await pick({view, options:{withImage:true}})
  assert.equal(state.captures, 0)
  assert.equal(entry.file, null)
  assert.equal(entry.skipped, true, 'the image was requested but withheld')
  assert.equal(JSON.stringify(entry.selection).includes('Save'), false, 'a sensitive record drops page text')
})

test('pickPage: navigation during the pick rejects and still stops the guest', async () => {
  const view = guest()
  const original = view.executeJavaScript.bind(view)
  let polls = 0
  view.executeJavaScript = script => {
    if (/"poll"/.test(script) && ++polls === 2) { view.state.url = 'https://example.test/other' }
    return original(script)
  }
  view.state.selected = true; view.state.reply = replyFor('element')
  await assert.rejects(pick({view}), /inactive/)
  // The page has navigated away: no script is injected into the new document, and the
  // old document's expiry timer is its only cleanup path (the navigation events already fired).
  assert.equal(view.state.calls.some(s => /"stop"/.test(s)), false, 'no stop is sent to a foreign document')
})

test('pickPage: a selection that changes during the crop is cancelled', async () => {
  const view = guest()
  view.state.selected = true; view.state.reply = replyFor('element')
  const original = view.executeJavaScript.bind(view)
  view.executeJavaScript = script => { const r = original(script); if (/"stop"/.test(script)) return r; return r.then(v => (v?.status === 'selected' ? (view.state.selected = false, v) : v)) }
  // After the first 'selected' poll, flip the guest back to waiting so the post-crop poll fails.
  const first = view.executeJavaScript
  let seenSelected = 0
  view.executeJavaScript = script => original(script).then(v => {
    if (v?.status === 'selected' && ++seenSelected === 1) { queueMicrotask(() => { view.state.selected = false }); return v }
    return v
  })
  await assert.rejects(pick({view, options:{withImage:true}}), /cancelled/)
})

test('pickPage: aborting the signal stops the guest and rejects', async () => {
  const view = guest()
  const controller = new AbortController()
  view.executeJavaScript = script => { if (/"poll"/.test(script)) controller.abort(); return Promise.resolve(/"start"/.test(script) ? true : {status:'waiting'}) }
  await assert.rejects(pick({view, signal:controller.signal}), /cancelled/)
})

test('pickPage: the timeout leaves no picker behind', async () => {
  const view = guest()
  await assert.rejects(pick({view, options:{timeoutSeconds:0.01}}), /timeout/)
  assert.match(view.state.calls.at(-1), /"stop"/)
})

test('pickPage source never skips the session check and never widens the attribute filters', async () => {
  const source = await readFile(new URL('../src/browser.js', import.meta.url), 'utf8')
  for (const required of ['sidebar.mounted.getSnapshot() !== sessionId', 'data-sidebar-browser-frame="webview"', 'data-dockkit-content', 'data-sidebar-right-session',
    '[hidden],[inert],[aria-hidden="true"]', 'clientWidth > 0', 'clientHeight > 0', 'isShowingIn']) {
    assert.ok(source.includes(required), 'missing guard: ' + required)
  }
  const guestSource = picker.toString()
  assert.doesNotMatch(guestSource, /\b(?:eval|Function|import|require|fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage)\b/u)
  assert.doesNotMatch(guestSource, /\.(?:value|defaultValue|checked|selectedOptions|cookie|innerHTML|outerHTML)\b/u)
})

test('captureAllowed rejects a viewport that no longer matches the selection', () => {
  const selection = {rect:{x:0, y:0, width:100, height:100}, viewport:{width:800, height:600}, sensitive:false}
  assert.equal(captureAllowed(selection, {clientWidth:800, clientHeight:600, capturePage(){}}), true)
  assert.equal(captureAllowed(selection, {clientWidth:803, clientHeight:600, capturePage(){}}), false)
  // 2600 × 1000 is exactly the 2,600,000 px ceiling and is still allowed; one pixel more is not.
  const big = {...selection, viewport:{width:2600, height:1001}}
  assert.equal(captureAllowed({...big, rect:{x:0, y:0, width:2600, height:1000}}, {clientWidth:2600, clientHeight:1001, capturePage(){}}), true)
  assert.equal(captureAllowed({...big, rect:{x:0, y:0, width:2600, height:1001}}, {clientWidth:2600, clientHeight:1001, capturePage(){}}), false)
  assert.equal(captureAllowed({...selection, sensitive:true}, {clientWidth:800, clientHeight:600, capturePage(){}}), false)
  assert.equal(captureAllowed(selection, {clientWidth:800, clientHeight:600}), false, 'no capturePage means no capture')
})

test('capture still screens sensitive text with extraction off',async()=>{
  await withDom({elements:[new El('p',new Rect(0,0,90,30),'me@example.com')]},async(ctx,call)=>{
    call('start',{...options,extractText:false,checkImage:true})
    click(ctx,50,12);ctx.settle();const {selection}=call('poll')
    assert.equal(selection.sensitive,true);assert.equal(selection.text,'')
  })
})
test('losing visibility during capture cannot return any crop', async()=>{
  const view=guest();view.state.selected=true;view.state.reply=replyFor('element')
  const capture=view.capturePage;view.capturePage=()=>{document.hidden=true;return capture()}
  await assert.rejects(pick({view,options:{withImage:true}}),/cancelled/)
})
test('a session switch and immediate return between polling ticks invalidates the guest',async()=>{
  const sb=sidebar();let notify,current='s'
  sb.mounted={getSnapshot:()=>current,subscribe(fn){notify=fn;return ()=>{notify=null}}}
  const view=guest({focus(){current='b';notify();current='s'}})
  view.state.selected=true;view.state.reply=replyFor('element')
  await assert.rejects(pick({sb,view}),/inactive/);assert.equal(notify,null)
})
test('a different selected crop returned after capture gets discarded',async()=>{
  const view=guest();view.state.selected=true;view.state.reply=replyFor('element')
  const original=view.capturePage;view.capturePage=()=>{view.state.reply.rect.x+=5;return original()}
  await assert.rejects(pick({view,options:{withImage:true}}),/cancelled/)
})

test('website confirmation waits for adjustment and two paints after removing the guides',async()=>{
  await withDom({},(ctx,call)=>{
    call('start',{...options,mode:'region',adjustRegion:true});drag(ctx,{x:12,y:20},{x:92,y:88})
    ctx.settle();assert.equal(call('poll').status,'waiting');ctx.fire('keydown',{key:'ArrowLeft'})
    ctx.fire('keydown',{key:'ArrowDown',shiftKey:true});ctx.fire('keydown',{key:'Enter'})
    ctx.paint();assert.equal(call('poll').status,'waiting');ctx.paint()
    assert.deepEqual(call('poll').selection.rect,{x:11,y:20,width:80,height:69});call('stop')
  })
})
test('website redrag + click confirms only the new rectangle',async()=>{
  await withDom({},(ctx,call)=>{
    call('start',{...options,mode:'region',adjustRegion:true});drag(ctx,{x:10,y:10},{x:90,y:90})
    drag(ctx,{x:110,y:120},{x:190,y:190});click(ctx,145,134);ctx.settle()
    assert.deepEqual(call('poll').selection.rect,{x:110,y:120,width:80,height:70});call('stop')
  })
})
test('website element with same bounds but replaced text is rejected before capture',async()=>{
  const p=new El('p',new Rect(0,0,200,40),'hello')
  await withDom({elements:[p]},(ctx,call)=>{
    call('start',options);click(ctx,50,20);ctx.settle();p.text='updated'
    assert.equal(call('poll').status,'cancelled');assert.equal(ctx.layerCount(),0)
  })
})

test('outside tap resets website adjustment and cannot confirm the previous area',async()=>{
  await withDom({},(ctx,call)=>{
    call('start',{...options,mode:'region',adjustRegion:true});drag(ctx,{x:10,y:10},{x:40,y:40});click(ctx,100,100)
    ctx.fire('keydown',{key:'Enter'});ctx.settle();assert.equal(call('poll').status,'waiting')
    assert.equal(ctx.layer().shadow.children[0].style.display,'none');call('stop')
  })
})
test('new content covering an unchanged website element cancels the pick',async()=>{
  const elements=[new El('p',new Rect(0,0,200,40),'visible')]
  await withDom({elements},(ctx,call)=>{
    call('start',options);click(ctx,50,20);ctx.settle();elements.unshift(new El('aside',new Rect(0,0,200,40)))
    assert.equal(call('poll').status,'cancelled')
  })
})

test('website adjustment does not consume keys intended for an editable control',async()=>{
  await withDom({},(ctx,call)=>{
    call('start',{...options,mode:'region',adjustRegion:true});drag(ctx,{x:10,y:10},{x:80,y:80})
    for(const key of ['ArrowRight','Enter']) ctx.fire('keydown',{key,target:{isContentEditable:true}})
    ctx.settle();assert.equal(call('poll').status,'waiting')
    ctx.fire('keydown',{key:'Enter'});ctx.settle();assert.equal(call('poll').selection.rect.x,10);call('stop')
  })
})
