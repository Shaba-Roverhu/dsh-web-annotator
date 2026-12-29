import test from 'node:test'
import assert from 'node:assert/strict'
import {imageAdapter} from '../src/image.js'
import {captureSelection, captureTargetCurrent, sourceReadable, sourceStamp} from '../src/capture.js'

// Minimal DOM doubles: only what the adapter and capture read. Geometry is a Rect,
// canvases record drawImage calls and the encoding they were asked for.
const flat = (rgba, pixels = 1) => { const data = new Uint8ClampedArray(pixels * 4); for (let i = 0; i < data.length; i++) data[i] = rgba[i % 4]; return {data} }

class Rect {
  constructor(x, y, width, height) { Object.assign(this, {x, y, left:x, top:y, width, height, right:x + width, bottom:y + height}) }
}

// Supports tag, [attr] and [attr="value"], comma lists and descendant chains (A B C).
function simple(node, part) {
  const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part)
  if (!attr) return node.localName === part
  const key = attr[1].replace(/^data-/, '').replace(/-(\w)/g, (_, c) => c.toUpperCase())
  const value = node.dataset[key]
  return value !== undefined && (attr[2] === undefined || value === attr[2])
}
function matchesSelector(node, selector) {
  return selector.split(',').some(s => {
    const chain = s.trim().split(/\s+/)
    if (!simple(node, chain.pop())) return false
    let p = node.parent
    while (chain.length) {
      const part = chain.pop()
      while (p && !simple(p, part)) p = p.parent
      if (!p) return false
      p = p.parent
    }
    return true
  })
}

class Element {
  constructor(localName, props = {}) {
    this.localName = localName
    this.isConnected = true
    this.dataset = {}
    this.style = {getPropertyValue:() => '', setProperty() {}}
    this.children = []
    this.parent = null
    this.rect = new Rect(0, 0, 0, 0)
    Object.assign(this, props)
  }
  append(...nodes) { for (const n of nodes) { n.parent = this; this.children.push(n) } return this }
  getBoundingClientRect() { return this.rect }
  closest(selector) { for (let n = this; n; n = n.parent) if (matchesSelector(n, selector)) return n; return null }
  matches(selector) { return matchesSelector(this, selector) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
  querySelectorAll(selector) {
    const out = []
    const walk = node => { for (const c of node.children) { if (matchesSelector(c, selector)) out.push(c); walk(c) } }
    walk(this)
    return out
  }
  contains(node) { for (let n = node; n; n = n.parent) if (n === this) return true; return false }
  checkVisibility() { return true }
}

class Img extends Element {
  constructor(props = {}) {
    super('img', {complete:true, naturalWidth:400, naturalHeight:200, currentSrc:'blob:https://host/uuid', src:'blob:https://host/uuid', ...props})
  }
}

// A native forwarded frame: currentTime, readyState and seeking are what capture reads.
class Video extends Element {
  constructor(props = {}) {
    super('video', {readyState:4, seeking:false, currentTime:1.5, videoWidth:640, videoHeight:480, ...props})
  }
}

// A canvas source (PDF.js page, Office static preview). Its pixels can be programmed.
class SourceCanvas extends Element {
  constructor(doc, {width = 400, height = 200, pixels} = {}) {
    super('canvas')
    this.ownerDocument = doc; this.width = width; this.height = height
    this.ctx = {imageSmoothingQuality:'', drawImage(){}, getImageData:() => pixels ?? flat([0, 0, 0, 255], width * height)}
  }
  getContext() { return this.ctx }
}

class Canvas extends Element {
  constructor(doc) {
    super('canvas')
    this.ownerDocument = doc
    this.width = 0; this.height = 0; this.draws = []
    this.pixels = flat([255, 255, 255, 255], 1)
    this.ctx = {imageSmoothingQuality:'', drawImage:(...args) => this.draws.push(args), getImageData:(x, y, w, h) => (w === 1 && h === 1) ? {data:this.pixels.data.slice(0, 4)} : {data:this.pixels.data}}
  }
  getContext() { return this.ctx }
  toBlob(cb, type, quality) {
    this.encoding = {type, quality}
    // Pretend the encoded size tracks pixel count so budgets can be exercised.
    const bytes = Math.round(this.width * this.height * (type === 'image/jpeg' ? 0.2 : 3))
    cb(new Blob([new Uint8Array(Math.min(bytes, 4096))], {type}))
  }
}

// A tiny document: records every canvas it created so tests can inspect the crop.
function makeDoc({dpr = 1, objectFit = 'fill'} = {}) {
  const doc = {contains:() => true, canvases:[], defaultView:{devicePixelRatio:dpr, getComputedStyle:() => ({objectFit})}}
  doc.createElement = () => { const c = new Canvas(doc); doc.canvases.push(c); return c }
  return doc
}

// An Office-style preview whose picture is a native video inside the root.
function videoFixture({shown = new Rect(0, 0, 640, 480), props = {}, dpr = 1} = {}) {
  const doc = makeDoc({dpr})
  const video = new Video(props)
  video.rect = shown; video.ownerDocument = doc
  const root = new Element('div', {dataset:{officeSurface:''}}).append(video)
  root.rect = new Rect(0, 0, 1000, 600); root.ownerDocument = doc
  const pane = new Element('div', {dataset:{dockkitContent:'tab-1'}}).append(root)
  new Element('div', {dataset:{sidebarRightSession:'session-1'}}).append(pane)
  const target = {root, body:pane, sessionId:'session-1', tabId:'tab-1', renderer:'office', type:'演示', name:'a.pptx', path:'/tmp/a.pptx', ext:'pptx'}
  return {video, root, target, doc, lastCanvas:() => doc.canvases.at(-1)}
}

// A DSH image preview: session > pane(dockkit) > frame(textpreview) > root(body) > zoom-frame > scrollport > image-preview > surface > img
function fixture({shown = new Rect(100, 50, 400, 200), port = new Rect(0, 0, 1000, 600), natural = [400, 200], ready = true, scroll = [0, 0], dpr = 1} = {}) {
  const doc = makeDoc({dpr})
  const img = new Img({naturalWidth:natural[0], naturalHeight:natural[1], complete:ready})
  img.rect = shown; img.ownerDocument = doc
  const surface = new Element('div', {dataset:{documentZoomSurface:''}}).append(img)
  const preview = new Element('div', {dataset:{imagePreview:''}}).append(surface)
  const scrollport = new Element('div', {dataset:{documentZoomScrollport:''}})
  scrollport.rect = port
  scrollport.scrollLeft = scroll[0]; scrollport.scrollTop = scroll[1]
  scrollport.append(preview)
  const zoomFrame = new Element('section', {dataset:{documentZoomFrame:'', documentZoomMode:'fit-width'}}).append(scrollport)
  const root = new Element('div', {dataset:{textpreviewBody:''}}).append(zoomFrame)
  root.rect = port; root.ownerDocument = doc
  const frame = new Element('div', {dataset:{textpreviewState:'text', documentPreview:'@deepseek-ai/dsh-client-ui-sidebar-documentpreview/image'}}).append(root)
  const pane = new Element('div', {dataset:{dockkitContent:'tab-1'}}).append(frame)
  new Element('div', {dataset:{sidebarRightSession:'session-1'}}).append(pane)
  const target = {root, body:pane, sessionId:'session-1', tabId:'tab-1', renderer:'image', type:'图片', name:'a.jpg', path:'/tmp/a.jpg', ext:'jpg'}
  return {img, root, target, zoomFrame, scrollport, doc, lastCanvas:() => doc.canvases.at(-1)}
}

test('match requires the image renderer and a mounted picture; modes are region and element', () => {
  const {target, img} = fixture()
  assert.equal(imageAdapter.id, 'image')
  assert.equal(imageAdapter.match(target), true)
  assert.deepEqual(imageAdapter.modes(target), ['region', 'element'])
  assert.equal(imageAdapter.match({...target, renderer:'pdf'}), false)
  img.parent.children.length = 0
  assert.equal(imageAdapter.match(target), false)
})

test('hint and canCapture report loading honestly instead of promising a capture', () => {
  const loading = fixture({ready:false})
  assert.equal(imageAdapter.canCapture(loading.target), false)
  assert.match(imageAdapter.hint(loading.target), /正在加载/)
  const ready = fixture()
  assert.equal(imageAdapter.canCapture(ready.target), true)
  assert.match(imageAdapter.hint(ready.target), /拖框/)
})

test('stamp changes with zoom mode, scroll and geometry but never includes the blob URL', () => {
  const {target, img, zoomFrame, scrollport} = fixture()
  const first = imageAdapter.stamp(target)
  assert.doesNotMatch(first, /blob:/)
  zoomFrame.dataset.documentZoomMode = 'fixed'
  assert.notEqual(imageAdapter.stamp(target), first)
  zoomFrame.dataset.documentZoomMode = 'fit-width'
  scrollport.scrollLeft = 40
  assert.notEqual(imageAdapter.stamp(target), first)
  scrollport.scrollLeft = 0
  assert.equal(imageAdapter.stamp(target), first)
  img.rect = new Rect(100, 50, 800, 400)
  assert.notEqual(imageAdapter.stamp(target), first)
})

test('element click selects only the visible part of the picture with intrinsic-pixel position', () => {
  // Shown 800x400 at zoom 2 (natural 400x200), but the scrollport reveals only x∈[300,900).
  const {target, img} = fixture({shown:new Rect(100, 20, 800, 400), port:new Rect(300, 0, 600, 500)})
  const s = imageAdapter.select(target, {kind:'element', element:img, rect:img.rect, start:{x:500, y:200}, end:{x:500, y:200}})
  assert.equal(s.kind, 'element')
  assert.deepEqual(s.rect, {x:300, y:20, width:600, height:400})
  // position is in original image pixels: the visible crop starts 200 css px into the picture = 100 source px.
  assert.deepEqual(s.position, {x:100, y:0, width:300, height:200})
  assert.deepEqual(s.details, {原图宽:400, 原图高:200})
  assert.deepEqual(s.normalized, {x:0.25, y:0, width:0.75, height:1})
  assert.equal(s.space, 'client')
  assert.deepEqual(s.sources, [{node:img, rect:{x:300, y:20, width:600, height:400}, bounds:{x:100, y:20, width:800, height:400}}])
  // Clicking the frame container counts as clicking the picture.
  const viaSurface = imageAdapter.select(target, {kind:'element', element:img.parent, rect:img.rect})
  assert.equal(viaSurface.rect.width, 600)
})

test('region is clipped to the visible picture and rejects tiny or disjoint boxes', () => {
  const {target} = fixture({shown:new Rect(100, 50, 400, 200), port:new Rect(0, 0, 1000, 600)})
  const s = imageAdapter.select(target, {kind:'region', rect:{x:80, y:40, width:120, height:100}})
  assert.deepEqual(s.rect, {x:100, y:50, width:100, height:90})
  assert.deepEqual(s.position, {x:0, y:0, width:100, height:90})
  assert.deepEqual(s.normalized, {x:0, y:0, width:0.25, height:0.45})
  assert.match(imageAdapter.select(target, {kind:'region', rect:{x:600, y:300, width:50, height:50}}).warning, /没有重叠/)
  assert.match(imageAdapter.select(target, {kind:'region', rect:{x:120, y:60, width:1, height:1}}).warning, /过小/)
  assert.match(imageAdapter.select(target, {kind:'region', rect:{x:120, y:60, width:0, height:10}}).warning, /过小/)
})

test('text and cell modes, unknown gestures and not-ready pictures return warnings without a rect', () => {
  const {target} = fixture()
  for (const kind of ['text', 'cell']) {
    const s = imageAdapter.select(target, {kind, element:null})
    assert.equal(s.kind, kind)
    assert.match(s.warning, /不支持/)
    assert.equal(s.rect, undefined)
  }
  assert.match(imageAdapter.select(target, {kind:'region'}).warning, /未识别/)
  assert.match(imageAdapter.select(target, {kind:'element', element:null}).warning, /点击图片/)
  const loading = fixture({ready:false})
  assert.match(imageAdapter.select(loading.target, {kind:'region', rect:{x:120, y:60, width:50, height:50}}).warning, /正在加载/)
})

test('captureSelection crops only the selected client region at source resolution', async () => {
  const {target, img, doc} = fixture({shown:new Rect(100, 50, 400, 200)})
  const selection = imageAdapter.select(target, {kind:'region', rect:{x:100, y:50, width:100, height:100}})
  const blob = await captureSelection(target, selection, {imageQuality:90, maxImageMiB:2})
  assert.ok(blob instanceof Blob)
  assert.equal(blob.type, 'image/jpeg')
  const canvas = doc.canvases.at(-1)
  assert.ok(canvas, 'a canvas was created')
  // drawImage source box is in intrinsic pixels: 100 css px = 100 source px here (1:1 display).
  assert.deepEqual(canvas.draws[0].slice(1), [0, 0, 100, 100, 0, 0, 100, 100])
})

test('captureSelection propagates guard errors and returns null when identity is stale', async () => {
  const {target} = fixture()
  const selection = imageAdapter.select(target, {kind:'region', rect:{x:100, y:50, width:100, height:100}})
  await assert.rejects(captureSelection(target, selection, {}, () => { throw Error('cancelled') }), /cancelled/)
  await assert.rejects(captureSelection(target, selection, {}, async () => { throw Error('inactive') }), /inactive/)
  assert.equal(await captureSelection({...target, sessionId:'other'}, selection, {}, () => {}), null)
  assert.equal(await captureSelection({...target, tabId:'other'}, selection), null)
  target.root.dataset.hidden = ''
  target.root.isConnected = true
  assert.equal(await captureSelection(target, selection), null)
  assert.equal(await captureSelection({...target, root:{isConnected:false}}, selection), null)
  assert.equal(await captureSelection(target, {kind:'region', rect:{x:0, y:0, width:10, height:10}}), null)
})

test('captureSelection refuses unreadable sources and never expands to the whole picture', async () => {
  const {target, img} = fixture({shown:new Rect(100, 50, 400, 200)})
  img.complete = false
  assert.equal(sourceReadable(img), false)
  const selection = imageAdapter.select(target, {kind:'region', rect:{x:100, y:50, width:100, height:100}})
  assert.equal(await captureSelection(target, selection), null)
  img.complete = true
  // A selection rect outside the picture yields no crop rather than the full image.
  assert.equal(await captureSelection(target, {kind:'region', rect:{x:900, y:500, width:40, height:40}, sources:[{node:img, rect:{x:900, y:500, width:40, height:40}}]}), null)
  // A claimed bounds larger than the displayed picture is ignored: crop is limited by the real content box.
  const s = {kind:'region', rect:{x:0, y:0, width:1000, height:1000}, sources:[{node:img, rect:{x:0, y:0, width:1000, height:1000}, bounds:{x:0, y:0, width:1000, height:1000}}]}
  const blob = await captureSelection(target, s)
  assert.ok(blob)
  const canvas = img.ownerDocument.canvases.at(-1)
  // Only the picture's real 400x200 content is drawn, mapped from its true (100,50) box.
  assert.deepEqual(canvas.draws[0].slice(1, 5), [0, 0, 400, 200])
  assert.deepEqual([canvas.width, canvas.height], [400, 200])
  // Without an overall selection rectangle there is no selection: never the whole source.
  assert.equal(await captureSelection(target, {kind:'region', sources:[{node:img, rect:{x:100, y:50, width:50, height:50}}]}), null)
})

test('output pixels follow device ratio but never exceed source resolution or the pixel budget', async () => {
  // Displayed at 2x zoom (800x400 css) from a 400x200 source on a 2x display: output stays 400x200 source pixels.
  const {target, doc} = fixture({shown:new Rect(0, 0, 800, 400), port:new Rect(0, 0, 1000, 600)})
  doc.defaultView.devicePixelRatio = 2
  const selection = imageAdapter.select(target, {kind:'region', rect:{x:0, y:0, width:800, height:400}})
  await captureSelection(target, selection)
  const canvas = doc.canvases.at(-1)
  assert.equal(canvas.width, 400)
  assert.equal(canvas.height, 200)
  // Displayed small (100x50 css) on a 1x display from a large 4000x2000 source: output is 100x50 css px, not the whole source.
  const small = fixture({shown:new Rect(0, 0, 100, 50), natural:[4000, 2000], port:new Rect(0, 0, 1000, 600)})
  const s2 = imageAdapter.select(small.target, {kind:'region', rect:{x:0, y:0, width:100, height:50}})
  await captureSelection(small.target, s2)
  const c2 = small.doc.canvases.at(-1)
  assert.equal(c2.width, 100)
  assert.equal(c2.height, 50)
  assert.deepEqual(c2.draws[0].slice(1, 5), [0, 0, 4000, 2000])
})

test('several sources are composed by their client layout, each cropped to its own selection', async () => {
  const a = fixture()
  const b = fixture()
  const imgA = a.img, imgB = b.img
  imgA.rect = new Rect(0, 0, 200, 100)
  imgB.rect = new Rect(220, 0, 200, 100)
  const doc = makeDoc()
  imgA.ownerDocument = doc; imgB.ownerDocument = doc
  const root = new Element('div').append(imgA, imgB)
  root.rect = new Rect(0, 0, 500, 100); root.ownerDocument = doc
  const pane = new Element('div', {dataset:{dockkitContent:'tab-1'}}).append(root)
  const target = {root, body:pane}
  const selection = {kind:'region', rect:{x:0, y:0, width:420, height:100}, sources:[
    {node:imgA, rect:{x:0, y:0, width:50, height:100}, bounds:{x:0, y:0, width:200, height:100}},
    {node:imgB, rect:{x:220, y:0, width:100, height:50}, bounds:{x:220, y:0, width:200, height:100}}
  ]}
  const blob = await captureSelection(target, selection)
  assert.ok(blob)
  const composite = doc.canvases.at(-1)
  assert.equal(composite.draws.length, 2)
  // Items are placed relative to the composite origin; the second keeps its 220 px offset.
  assert.deepEqual(composite.draws[0].slice(5), [0, 0, 50, 100])
  assert.deepEqual(composite.draws[1].slice(5), [220, 0, 100, 50])
  assert.equal(composite.width, 320)
  assert.equal(composite.height, 100)
})

test('oversized lossy output steps quality down; alpha sources stay PNG and shrink until they fit', async () => {
  const {target, img, doc} = fixture({shown:new Rect(0, 0, 400, 200), port:new Rect(0, 0, 1000, 600)})
  // Canvas double reports large JPEG sizes so the encoder must walk down its quality ladder.
  let made = 0
  const bigCanvas = () => { const c = new Canvas(); c.toBlob = (cb, type, quality) => { made++; cb(new Blob([new Uint8Array(type === 'image/jpeg' && quality < 0.6 ? 10 : 5000)])) }; return c }
  doc.createElement = bigCanvas
  const selection = imageAdapter.select(target, {kind:'region', rect:{x:0, y:0, width:400, height:200}})
  const blob = await captureSelection(target, selection, {imageQuality:95, maxImageMiB:0.001})
  assert.ok(blob, 'a size within budget was found')
  assert.ok(made >= 2, 'more than one attempt was needed')
  // A PNG source may hold alpha: it is never encoded as JPEG.
  img.currentSrc = 'blob:https://host/a.png'
  const pngish = {kind:'region', rect:{x:0, y:0, width:400, height:200}, sources:[{node:img, rect:{x:0, y:0, width:10, height:10}, bounds:{x:0, y:0, width:400, height:200}}]}
  const alphaDoc = makeDoc()
  img.ownerDocument = alphaDoc; target.root.ownerDocument = alphaDoc
  await captureSelection(target, pngish)
  assert.equal(alphaDoc.canvases.at(-1).encoding.type, 'image/png')
})

test('captureTargetCurrent checks the mounted pane identity and visibility', () => {
  const {target, root} = fixture()
  assert.equal(captureTargetCurrent(target), true)
  assert.equal(captureTargetCurrent({...target, body:new Element('div')}), false)
  assert.equal(captureTargetCurrent({...target, body:{isConnected:true}}), false)
  root.rect = new Rect(0, 0, 0, 0)
  assert.equal(captureTargetCurrent(target), false)
})

test('negative image offsets and reduced bounds never stretch the crop into invisible pixels',async()=>{
  const {img,target,doc}=fixture({shown:new Rect(-100,0,400,200)})
  target.ext='png'
  const s=imageAdapter.select(target,{kind:'region',rect:{x:0,y:10,width:100,height:60}})
  s.sources[0].bounds={x:0,y:0,width:300,height:200}
  const blob=await captureSelection(target,s)
  assert.equal(blob.type,'image/png')
  assert.deepEqual(doc.canvases[0].draws[0].slice(1,5),[100,10,100,60])
  assert.equal(await captureSelection(target,{...s,sources:Array(65).fill(s.sources[0])}),null)
  img.checkVisibility=()=>false;assert.equal(await captureSelection(target,s),null)
})

// ---------- media2: native video readiness, stale frames, flat frames, limits ----------

test('sourceReadable refuses a native video that is seeking, not yet decoded, or without a frame size', () => {
  const {video} = videoFixture()
  assert.equal(sourceReadable(video), true)
  assert.equal(sourceReadable(new Video({seeking:true})), false, 'seeking shows the previous frame')
  assert.equal(sourceReadable(new Video({readyState:1})), false, 'no frame yet')
  assert.equal(sourceReadable(new Video({videoHeight:0})), false, 'metadata incomplete')
  assert.equal(sourceReadable(new Video({readyState:0, videoWidth:0})), false)
})

test('a forwarded video that advanced or moved between measuring and drawing yields no crop', async () => {
  const {target, video} = videoFixture()
  const rect = {x:100, y:100, width:200, height:150}
  const selection = {kind:'region', rect, sources:[{node:video, rect}]}
  const blob = await captureSelection(target, selection)
  assert.ok(blob, 'a steady native frame is cropped')
  assert.deepEqual(video.ownerDocument.canvases.at(-1).draws[0].slice(1, 5), [100, 100, 200, 150])
  // The frame advances while the crop is being encoded: the drawn pixels are stale.
  const stale = videoFixture()
  const doc = stale.doc
  doc.createElement = () => { const c = new Canvas(doc); doc.canvases.push(c); const real = c.toBlob.bind(c); c.toBlob = (cb, type, q) => { stale.video.currentTime += 0.04; real(cb, type, q) }; return c }
  assert.equal(await captureSelection(stale.target, {kind:'region', rect, sources:[{node:stale.video, rect}]}), null, 'frame advanced')
  // The picture is scrolled while the crop is being encoded: the measured geometry no longer holds.
  const scrolled = videoFixture()
  const sdoc = scrolled.doc
  sdoc.createElement = () => { const c = new Canvas(sdoc); sdoc.canvases.push(c); const real = c.toBlob.bind(c); c.toBlob = (cb, type, q) => { scrolled.video.rect = new Rect(0, 40, 640, 480); real(cb, type, q) }; return c }
  assert.equal(await captureSelection(scrolled.target, {kind:'region', rect, sources:[{node:scrolled.video, rect}]}), null, 'geometry moved')
})

test('a flat first frame of a native video degrades to no attachment; stills are never judged', async () => {
  // currentTime 0 and one flat colour is the black window before the frame renders.
  const black = videoFixture({props:{currentTime:0}})
  black.doc.createElement = () => { const c = new Canvas(black.doc); black.doc.canvases.push(c); c.pixels = flat([0, 0, 0, 255], 1); return c }
  const rect = {x:0, y:0, width:300, height:200}
  assert.equal(await captureSelection(black.target, {kind:'region', rect, sources:[{node:black.video, rect}]}), null)
  // The same flat picture once the video has advanced is real content the user may have selected.
  const advanced = videoFixture({props:{currentTime:0.4}})
  advanced.doc.createElement = () => { const c = new Canvas(advanced.doc); advanced.doc.canvases.push(c); c.pixels = flat([0, 0, 0, 255], 1); return c }
  assert.ok(await captureSelection(advanced.target, {kind:'region', rect, sources:[{node:advanced.video, rect}]}), 'advanced frame is kept')
  // A legitimately black or white still image is content, never mistaken for a blank frame.
  const {target, img, doc} = fixture({shown:new Rect(0, 0, 400, 200), port:new Rect(0, 0, 1000, 600)})
  doc.createElement = () => { const c = new Canvas(doc); doc.canvases.push(c); c.pixels = flat([0, 0, 0, 255], 1); return c }
  const s = imageAdapter.select(target, {kind:'region', rect:{x:0, y:0, width:100, height:100}})
  assert.ok(await captureSelection(target, s), 'black image is kept')
  // A canvas page that renders pure white (an empty page) is also content.
  const cdoc = makeDoc()
  const page = new SourceCanvas(cdoc, {pixels:flat([255, 255, 255, 255], 400 * 200)})
  page.rect = new Rect(0, 0, 400, 200)
  const root = new Element('div').append(page); root.rect = new Rect(0, 0, 1000, 600); root.ownerDocument = cdoc
  const pane = new Element('div', {dataset:{dockkitContent:'tab-1'}}).append(root)
  assert.ok(await captureSelection({root, body:pane}, {kind:'region', rect:{x:0, y:0, width:100, height:100}, sources:[{node:page, rect:{x:0, y:0, width:100, height:100}}]}), 'white canvas is kept')
})

test('captureSelection fails closed on unknown kinds, oversized sources and a pixel budget that rounding could exceed', async () => {
  const {target, img} = fixture({shown:new Rect(100, 50, 400, 200)})
  const s = imageAdapter.select(target, {kind:'region', rect:{x:100, y:50, width:100, height:100}})
  assert.equal(await captureSelection(target, {...s, kind:'page'}), null, 'unknown kind')
  assert.equal(await captureSelection(target, {...s, kind:undefined}), null, 'missing kind')
  assert.ok(await captureSelection(target, s), 'a known kind still crops')
  // A 20000x20000 (400 MP) bitmap would stall the preview: refuse rather than decode a slice.
  img.naturalWidth = 20000; img.naturalHeight = 20000
  assert.equal(await captureSelection(target, s), null, 'oversized source')
  img.naturalWidth = 400; img.naturalHeight = 200
  // The budget check: a 1x1 crop of a very wide picture never rounds above maxPixels.
  const wide = fixture({shown:new Rect(0, 0, 3000, 1000), natural:[3000, 1000], port:new Rect(0, 0, 3000, 1000)})
  const sw = imageAdapter.select(wide.target, {kind:'region', rect:{x:0, y:0, width:3000, height:1000}})
  await captureSelection(wide.target, sw)
  const c = wide.doc.canvases.at(-1)
  assert.ok(c.width * c.height <= 4_000_000 && Math.max(c.width, c.height) <= 2048, `output ${c.width}x${c.height} inside budget`)
})

test('object-fit contain geometry keeps selection coordinates and cropped source pixels in agreement', async () => {
  // 400x200 picture inside a 400x400 box with contain: the picture occupies the middle 400x200 band.
  const doc = makeDoc({objectFit:'contain'})
  const img = new Img(); img.rect = new Rect(0, 0, 400, 400); img.ownerDocument = doc
  const surface = new Element('div', {dataset:{documentZoomSurface:''}}).append(img)
  const preview = new Element('div', {dataset:{imagePreview:''}}).append(surface)
  const root = new Element('div', {dataset:{textpreviewBody:''}}).append(preview)
  root.rect = new Rect(0, 0, 1000, 600); root.ownerDocument = doc
  const frame = new Element('div', {dataset:{textpreviewState:'text', documentPreview:'@deepseek-ai/dsh-client-ui-sidebar-documentpreview/image'}}).append(root)
  const pane = new Element('div', {dataset:{dockkitContent:'tab-1'}}).append(frame)
  new Element('div', {dataset:{sidebarRightSession:'session-1'}}).append(pane)
  const target = {root, body:pane, sessionId:'session-1', tabId:'tab-1', renderer:'image', type:'图片', name:'a.png', path:'/tmp/a.png', ext:'png'}
  const s = imageAdapter.select(target, {kind:'region', rect:{x:0, y:100, width:200, height:100}})
  assert.deepEqual(s.position, {x:0, y:0, width:200, height:100}, 'position is in intrinsic pixels of the visible band')
  assert.deepEqual(s.rect, {x:0, y:100, width:200, height:100})
  assert.deepEqual(s.sources[0].bounds, {x:0, y:100, width:400, height:200}, 'bounds are the picture band, not the box')
  await captureSelection(target, s)
  assert.deepEqual(doc.canvases.at(-1).draws[0].slice(1, 5), [0, 0, 200, 100], 'source box matches the selection position')
})

test('a picture whose zoom surface is hidden until load is not selectable or croppable', () => {
  const loading = fixture({ready:false})
  const surface = loading.img.parent
  surface.hidden = true; loading.img.complete = true; loading.img.naturalWidth = 400; loading.img.naturalHeight = 200
  assert.equal(imageAdapter.canCapture(loading.target), false, 'hidden surface means not on screen')
  assert.match(imageAdapter.select(loading.target, {kind:'region', rect:{x:100, y:50, width:50, height:50}}).warning, /加载|就绪/)
  surface.hidden = false
  assert.equal(imageAdapter.canCapture(loading.target), true)
})

test('sourceStamp distinguishes frames, reloads and resizes so stale draws can be detected', () => {
  const {video} = videoFixture()
  const v = sourceStamp(video)
  video.currentTime = 2.5
  assert.notEqual(sourceStamp(video), v)
  const {img} = fixture()
  const i = sourceStamp(img)
  img.naturalWidth = 800
  assert.notEqual(sourceStamp(img), i)
  const doc = makeDoc()
  const page = new SourceCanvas(doc)
  const c = sourceStamp(page)
  page.width = 300
  assert.notEqual(sourceStamp(page), c)
})

test('object-fit cover clips to the element while mapping offsets into the whole bitmap',async()=>{
  const f=fixture({shown:new Rect(50,80,100,100),natural:[400,200]})
  f.doc.defaultView.getComputedStyle=()=>({objectFit:'cover',objectPosition:'100% 50%'})
  const s=imageAdapter.select(f.target,{kind:'element',element:f.img})
  assert.deepEqual(s.rect,{x:50,y:80,width:100,height:100})
  assert.deepEqual(s.position,{x:200,y:0,width:200,height:200})
  assert.ok(await captureSelection(f.target,s))
})
test('object-fit none and scale-down never upscale a small picture; unknown offsets have no crop',()=>{
  const f=fixture({shown:new Rect(0,0,200,100),natural:[60,40]})
  for(const objectFit of ['none','scale-down']) {
    f.doc.defaultView.getComputedStyle=()=>({objectFit,objectPosition:'50% 50%'})
    const s=imageAdapter.select(f.target,{kind:'element',element:f.img})
    assert.deepEqual(s.rect,{x:70,y:30,width:60,height:40})
  }
  f.doc.defaultView.getComputedStyle=()=>({objectFit:'contain',objectPosition:'calc(10% + 4px) 0%'})
  assert.equal(imageAdapter.select(f.target,{kind:'element',element:f.img}).rect,undefined)
})

test('a forwarded blank first frame is also refused for disjoint video segments',async()=>{
  const f=videoFixture({props:{currentTime:0}})
  const sources=[10,50].map(y=>({node:f.video,rect:{x:10,y,width:120,height:18}}))
  const selection={kind:'text',rect:{x:10,y:10,width:120,height:58},sources}
  assert.equal(await captureSelection(f.target,selection),null)
})

test('do not attach a crop if its source disappears or changes object position during encoding',async()=>{
  for (const change of ['hide','offset']) {
    const f=fixture({natural:[800,200]})
    const style={objectFit:'cover',objectPosition:'50% 50%'}
    f.doc.defaultView.getComputedStyle=()=>style
    const selection=imageAdapter.select(f.target,{kind:'element',element:f.img})
    f.doc.createElement=()=>{
      const c=new Canvas(f.doc), encode=c.toBlob.bind(c)
      c.toBlob=(...args)=>{
        if (change==='hide') f.img.checkVisibility=()=>false
        else style.objectPosition='100% 50%'
        encode(...args)
      }
      return c
    }
    assert.equal(await captureSelection(f.target,selection),null,change)
  }
})
