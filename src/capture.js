import {imageContentRect} from './image.js'

// Unified local crop for every document adapter. Pixels are read only from readable
// img/canvas/video sources listed by a selection, and only the part the user saw
// inside the selection is cropped. The host exposes no DOM screenshot API to
// plugins, so nothing is fabricated when a source cannot be read.
const CAPTURE_LIMITS = {
  maxEdge:2048,          // longest output side in device pixels
  maxPixels:4_000_000,   // output pixel budget (guards memory and attachment size)
  maxDpr:2,              // device pixel ratio ceiling; more adds bytes, not detail
  maxSources:64,
  maxSourcePixels:268_435_456, // 256 MP: decoding a larger bitmap stalls the preview, so refuse it
  timeoutMs:2500       // whole crop must finish well inside the pick captureDeadline
}
const SELECTION_KINDS = new Set(['region', 'element', 'text', 'cell'])

function captureDeadline(promise, ms) {
  let timer
  const expiry = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('timeout')), ms) })
  return Promise.race([promise, expiry]).finally(() => clearTimeout(timer))
}

function ownerDocument(target) {
  return target?.root?.ownerDocument ?? target?.body?.ownerDocument ?? (typeof document !== 'undefined' ? document : undefined)
}

// Identity: the exact mounted pane for this session and tab is still the one described.
export function captureTargetCurrent(target) {
  const {root, body, sessionId, tabId} = target || {}
  if (!root?.isConnected || !body?.isConnected) return false
  if (root.closest('[hidden],[inert],[aria-hidden="true"]')) return false
  if (sessionId && root.closest('[data-sidebar-right-session]')?.dataset.sidebarRightSession !== sessionId) return false
  const pane = root.closest('[data-dockkit-content]')
  if (!pane || typeof body.closest !== 'function') return false
  if (tabId && pane.dataset.dockkitContent !== tabId) return false
  if (pane !== body) return false
  if (typeof root.checkVisibility === 'function' && !root.checkVisibility({opacityProperty:true, visibilityProperty:true, contentVisibilityAuto:true})) return false
  const r = root.getBoundingClientRect()
  return r.width > 0 && r.height > 0
}

function rectOf(r) {
  if (!r) return null
  const left = r.left ?? r.x, top = r.top ?? r.y
  const width = r.width ?? ((r.right ?? left) - left), height = r.height ?? ((r.bottom ?? top) - top)
  if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null
  return {left, top, right:left + width, bottom:top + height, width, height}
}

function intersect(a, b) {
  const left = Math.max(a.left, b.left), top = Math.max(a.top, b.top)
  const right = Math.min(a.right, b.right), bottom = Math.min(a.bottom, b.bottom)
  if (!(right > left) || !(bottom > top)) return null
  return {left, top, right, bottom, width:right - left, height:bottom - top}
}

function isVideo(node) { return typeof HTMLVideoElement !== 'undefined' && node instanceof HTMLVideoElement || node?.localName === 'video' }
function isCanvas(node) { return typeof HTMLCanvasElement !== 'undefined' && node instanceof HTMLCanvasElement || node?.localName === 'canvas' }
function isImage(node) { return typeof HTMLImageElement !== 'undefined' && node instanceof HTMLImageElement || node?.localName === 'img' }

// What the source currently shows. Read before and after drawing: a frame that advanced,
// an image that reloaded or a canvas that resized means the drawn pixels are stale.
export function sourceStamp(node) {
  if (isVideo(node)) return ['v', node.currentTime, node.readyState, node.videoWidth, node.videoHeight, node.seeking ? 1 : 0].join('|')
  if (isImage(node)) return ['i', node.complete ? 1 : 0, node.naturalWidth, node.naturalHeight, node.currentSrc ?? node.src ?? ''].join('|')
  if (isCanvas(node)) return ['c', node.width, node.height].join('|')
  return ''
}

// Client rect of the source picture as currently displayed. video/canvas fill their
// box; an img with object-fit shows the picture inside its box, so the content box is
// derived from the computed style and used for both cropping and pixel mapping.
function contentBox(node) {
  return isImage(node) ? imageContentRect(node) : rectOf(node.getBoundingClientRect())
}

function intrinsicSize(node) {
  if (isImage(node)) return {width:node.naturalWidth, height:node.naturalHeight}
  if (isCanvas(node)) return {width:node.width, height:node.height}
  if (isVideo(node)) return {width:node.videoWidth, height:node.videoHeight}
  return {width:0, height:0}
}

export function sourceReadable(node) {
  if (!node?.isConnected || node.closest?.('[hidden],[inert]') ||
      node.checkVisibility?.({visibilityProperty:true,opacityProperty:true})===false) return false
  if (isVideo(node)) {
    // readyState 2+ means a frame is available; while seeking that frame is the previous one.
    if (node.seeking) return false
    return node.readyState >= 2 && node.videoWidth > 0 && node.videoHeight > 0
  }
  if (isCanvas(node)) {
    if (!(node.width > 0) || !(node.height > 0)) return false
    // Only read back the cropped output, never a probe pixel elsewhere on the page.
    return true
  }
  if (isImage(node)) return node.complete && node.naturalWidth > 0 && node.naturalHeight > 0
  return false
}

// A native video that has not advanced past its first frame and decodes to one flat
// colour is the black window a forwarded Office frame shows before it has rendered.
// Only that case is refused: a still picture that is legitimately black or white is an
// image or canvas, never a video at currentTime 0, so it is never touched by this check.
function flatVideoFrame(node, ctx, width, height, x=0, y=0) {
  if (!isVideo(node) || node.currentTime !== 0) return false
  let data
  try { data = ctx.getImageData(x,y,width,height).data } catch { return true }
  if (!(data.length >= 4)) return true
  const r = data[0], g = data[1], b = data[2], a = data[3]
  if (a === 0) return true
  for (let i = 4; i < data.length; i += 4) {
    if (data[i] !== r || data[i + 1] !== g || data[i + 2] !== b || data[i + 3] !== a) return false
  }
  return true
}

// Fit a CSS-sized crop into the device pixel budget without ever upscaling past
// the source resolution: output pixels = min(css × dpr, source pixels, budget).
function fitOutput(cssW, cssH, srcW, srcH, deviceRatio) {
  const dpr = Math.min(Number.isFinite(deviceRatio) && deviceRatio > 0 ? deviceRatio : 1, CAPTURE_LIMITS.maxDpr)
  let w = cssW * dpr, h = cssH * dpr
  const limit = Math.min(1, srcW / w, srcH / h, CAPTURE_LIMITS.maxEdge / Math.max(w, h), Math.sqrt(CAPTURE_LIMITS.maxPixels / (w * h)))
  w = Math.max(1, Math.round(w * limit)); h = Math.max(1, Math.round(h * limit))
  // Rounding may push the pair a few pixels over the pixel budget; step down until it fits.
  while (w * h > CAPTURE_LIMITS.maxPixels && w > 1 && h > 1) { w = Math.max(1, w - 1); h = Math.max(1, h - 1) }
  return {width:w, height:h, dpr}
}

function toBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    try { canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('encode')), type, quality) } catch (error) { reject(error) }
  })
}

// JPEG for opaque pictures (smaller); PNG for anything that may hold alpha or for
// sources without lossy support. Never encode a picture with transparency as JPEG.
async function encode(canvas, node, imageQuality, maxBytes, alpha, expired) {
  const q = Math.min(1, Math.max(0.4, (Number.isFinite(imageQuality) ? imageQuality : 85) / 100))
  const mayHaveAlpha = alpha || isCanvas(node) || isImage(node) && /\.(png|gif|webp|svg|avif)(?:$|\?)/i.test(node.currentSrc || node.src || '') ||
    canvas.width * canvas.height <= 64 * 64 && (() => { try { return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((v, i) => i % 4 === 3 && v < 255) } catch { return true } })()
  const attempts = mayHaveAlpha ? [['image/png', undefined]] : [['image/jpeg', q], ['image/jpeg', Math.max(0.4, q * 0.8)], ['image/jpeg', Math.min(q,0.5)], ['image/webp', q]]
  for (const [type, quality] of attempts) {
    if (expired()) return null
    let blob
    try { blob = await toBlob(canvas, type, quality) } catch { continue }
    if (blob && blob.size > 0 && blob.size <= maxBytes) return blob
  }
  // Alpha pictures over budget: halve the resolution until it fits or becomes useless.
  if (mayHaveAlpha) {
    let w = canvas.width, h = canvas.height
    while (!expired() && w > 64 && h > 64) {
      w = Math.round(w / 2); h = Math.round(h / 2)
      const small = canvas.ownerDocument.createElement('canvas')
      small.width = w; small.height = h
      const ctx = small.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(canvas, 0, 0, w, h)
      const blob = await toBlob(small, 'image/png').catch(() => null)
      if (blob && blob.size > 0 && blob.size <= maxBytes) return blob
    }
  }
  return null
}

// Composite several sources (split or multi-page previews) into one attachment laid
// out by their client rectangles, so only the selected parts appear.
function composeCanvas(items, doc) {
  const left = Math.min(...items.map(i => i.dx)), top = Math.min(...items.map(i => i.dy))
  const width = Math.max(1, Math.round(Math.max(...items.map(i => i.dx + i.dw)) - left))
  const height = Math.max(1, Math.round(Math.max(...items.map(i => i.dy + i.dh)) - top))
  if (width*height>CAPTURE_LIMITS.maxPixels) return null
  const canvas = doc.createElement('canvas')
  canvas.width = width; canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.imageSmoothingQuality = 'high'
  for (const item of items) {
    const x=item.dx-left, y=item.dy-top
    ctx.drawImage(item.node,item.sx,item.sy,item.sw,item.sh,x,y,item.dw,item.dh)
    // Test the segment interior: transparent space between lines can hide a blank first frame.
    if (isVideo(item.node) && item.node.currentTime===0) {
      const w=Math.floor(x+item.dw)-Math.ceil(x), h=Math.floor(y+item.dh)-Math.ceil(y)
      if (w<1 || h<1 || flatVideoFrame(item.node,ctx,w,h,Math.ceil(x),Math.ceil(y))) return null
    }
  }
  return canvas
}

/**
 * Crop the selected region from readable sources into an image Blob.
 * @returns Promise<Blob|null> null when nothing reliable can be produced; guard errors propagate.
 */
export async function captureSelection(target, selection, options = {}, guard) {
  const check = () => typeof guard === 'function' ? guard() : undefined
  await check()
  if (!captureTargetCurrent(target)) return null
  // Fail closed: a selection without a known kind has no geometry this crop may honour.
  if (!SELECTION_KINDS.has(selection?.kind)) return null
  const sources = Array.isArray(selection?.sources) ? selection.sources : []
  const overall = rectOf(selection?.rect)
  // Without a valid selection rectangle there is nothing the user selected: never fall back to a whole source.
  if (!sources.length || sources.length > CAPTURE_LIMITS.maxSources || !overall) return null
  const doc = ownerDocument(target)
  if (!doc) return null
  const maxBytes = (Number.isFinite(options.maxImageMiB) && options.maxImageMiB > 0 ? options.maxImageMiB : 2) * 1024 * 1024
  const deviceRatio = doc.defaultView?.devicePixelRatio || 1
  const {root} = target
  const items = []
  for (const source of sources) {
    const node = source?.node
    // The source must be real content of this very preview, not a picture elsewhere on the page.
    if (!sourceReadable(node) || !doc.contains(node) || typeof root.contains !== 'function' || !root.contains(node)) return null
    // The real DOM geometry wins over a claimed bounds; a bounds may only narrow it.
    const shown = contentBox(node)
    const claimed = rectOf(source.bounds)
    if (!shown || (source.bounds && !claimed)) return null
    const box = claimed ? intersect(shown, claimed) : shown
    if (!box) return null
    const want = rectOf(source.rect)
    if (!want) return null
    // The crop never exceeds what the user selected, nor the picture actually displayed.
    const selected = intersect(box, want)
    const crop = selected && intersect(selected, overall)
    if (!crop || crop.width < 1 || crop.height < 1) return null
    const size = intrinsicSize(node)
    if (!(size.width > 0) || !(size.height > 0)) return null
    // Decoding a giant bitmap stalls the preview; refuse rather than crop a fraction of it.
    if (size.width * size.height > CAPTURE_LIMITS.maxSourcePixels) return null
    const kx = size.width / shown.width, ky = size.height / shown.height
    const sx = (crop.left - shown.left) * kx, sy = (crop.top - shown.top) * ky
    const sw = crop.width * kx, sh = crop.height * ky
    // A crop that runs past the source cannot be honoured; report nothing instead of truncating it.
    if (!(sw >= 1) || !(sh >= 1) || sx < 0 || sy < 0 || sx + sw > size.width + 0.5 || sy + sh > size.height + 0.5) return null
    const out = fitOutput(crop.width, crop.height, sw, sh, deviceRatio)
    const shownRect = node.getBoundingClientRect()
    items.push({node, sx, sy, sw, sh, dx:crop.left, dy:crop.top, dw:crop.width, dh:crop.height, outW:out.width, outH:out.height,
      stamp:sourceStamp(node), content:shown, shown:{left:shownRect.left, top:shownRect.top, width:shownRect.width, height:shownRect.height}})
  }
  await check()
  let expired=false
  // Every source must still show the same frame at the same place as when it was measured:
  // a scrolled, zoomed, reloaded or advanced source would turn the crop into a stale picture.
  const sourcesCurrent = () => items.every(item => {
    if (!sourceReadable(item.node) || !doc.contains(item.node) || !root.contains(item.node)) return false
    const now=contentBox(item.node), before=item.content
    if (!now || now.left!==before.left || now.top!==before.top || now.width!==before.width || now.height!==before.height) return false
    const r = item.node.getBoundingClientRect()
    return sourceStamp(item.node) === item.stamp && r.left === item.shown.left && r.top === item.shown.top && r.width === item.shown.width && r.height === item.shown.height
  })
  try {
    const blob = await captureDeadline((async () => {
      if (!sourcesCurrent() || !captureTargetCurrent(target)) return null
      let canvas
      if (items.length === 1) {
        const item = items[0]
        canvas = doc.createElement('canvas')
        canvas.width = item.outW; canvas.height = item.outH
        const ctx = canvas.getContext('2d')
        if (!ctx) return null
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(item.node, item.sx, item.sy, item.sw, item.sh, 0, 0, item.outW, item.outH)
      } else {
        // Lay out in device pixels; each item keeps its own crop and relative position.
        const scale = Math.min(...items.map(i=>Math.min(i.outW/i.dw,i.outH/i.dh)),
          CAPTURE_LIMITS.maxEdge/Math.max(overall.width,overall.height),
          Math.sqrt(CAPTURE_LIMITS.maxPixels/(overall.width*overall.height)))
        const scaled = items.map(item => ({...item, dx:item.dx * scale, dy:item.dy * scale, dw:item.dw * scale, dh:item.dh * scale}))
        canvas = composeCanvas(scaled, doc)
        if (!canvas) return null
      }
      try {
        // A tainted canvas throws here: an honest "cannot read", not a failure to hide.
        canvas.getContext('2d').getImageData(0, 0, 1, 1)
      } catch { return null }
      if (!sourcesCurrent()) return null
      await check()
      if (!captureTargetCurrent(target)) return null
      // A forwarded native frame that has not rendered yet decodes to one flat colour: no
      // attachment, rather than a black picture the user never saw. Stills are never videos.
      if (items.length === 1 && isVideo(items[0].node) && flatVideoFrame(items[0].node, canvas.getContext('2d'), canvas.width, canvas.height)) return null
      const alpha=items.length>1 || (isImage(items[0].node) && /^(png|gif|webp|svg|avif|ico)$/i.test(target.ext))
      const blob = await encode(canvas, items[0].node, options.imageQuality, maxBytes,alpha,()=>expired)
      // Encoding yields to the event loop: the preview may have changed meanwhile.
      await check()
      if (!sourcesCurrent()) return null
      return blob && captureTargetCurrent(target) ? blob : null
    })(), CAPTURE_LIMITS.timeoutMs)
    return blob
  } catch (error) {
    if (error?.message === 'timeout') return null
    throw error
  } finally { expired=true }
}
