// Image preview (DSH document preview "image" renderer). The host scales images by
// width (--document-zoom sets the surface width), never by transform or object-fit,
// so the img's client rect is the displayed size and one ratio maps it back to
// intrinsic pixels. No host API screenshots DOM: pixels are read only from the
// readable img, so nothing is fabricated when it cannot be read.
function imageFrame(root) {
  return root?.querySelector('[data-image-preview]') ?? undefined
}

// The picture itself: the only content node of this renderer. SVG renders as a
// static image here (an img with a blob URL), so it is treated like any bitmap.
function imageNode(root) {
  const frame = imageFrame(root)
  const img = frame?.querySelector('[data-document-zoom-surface] img')
  if (img && img.closest('[data-image-preview]') === frame) return img
  return undefined
}

function imageRectOf(r) {
  const x = r.x ?? r.left, y = r.y ?? r.top
  const width = r.width, height = r.height
  if (!(width > 0) || !(height > 0)) return null
  return {x, y, width, height}
}

// Normalize a client rectangle given as {left,top,right,bottom} or {x,y,width,height}.
function imageRect(r) {
  if (!r) return null
  const left = r.left ?? r.x, top = r.top ?? r.y
  const width = r.width ?? ((r.right ?? left) - left), height = r.height ?? ((r.bottom ?? top) - top)
  if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null
  return {left, top, right:left + width, bottom:top + height, width, height}
}

// Intersection of two client rectangles; null when nothing overlaps.
function imageIntersect(a, b) {
  a = imageRect(a); b = imageRect(b)
  if (!a || !b) return null
  const left = Math.max(a.left, b.left), top = Math.max(a.top, b.top)
  const right = Math.min(a.right, b.right), bottom = Math.min(a.bottom, b.bottom)
  if (!(right > left) || !(bottom > top)) return null
  return {left, top, right, bottom, x:left, y:top, width:right - left, height:bottom - top}
}

function imageReady(img) {
  // The host hides the zoom surface until the picture has loaded; a hidden img is not ready.
  if (!img || !img.complete || !(img.naturalWidth > 0) || !(img.naturalHeight > 0)) return false
  const surface = img.closest?.('[data-document-zoom-surface]')
  return !(surface && (surface.hidden || surface.closest?.('[hidden]')))
}

// The displayed picture box. The host scales an img by width (never object-fit), so the
// client rect is the picture; when a style does set object-fit the content box shrinks
// exactly as capture.js computes it, so selection coordinates and cropped pixels agree.
export function imageContentRect(img) {
  const box = imageRect(img.getBoundingClientRect())
  if (!box) return null
  const style=img.ownerDocument?.defaultView?.getComputedStyle?.(img)
  const fit=style?.objectFit
  if (!fit || fit==='fill') return box
  const nw=img.naturalWidth, nh=img.naturalHeight
  if (!(nw>0 && nh>0)) return null
  const sx=box.width/nw, sy=box.height/nh
  const scale=fit==='none' ? 1 : fit==='cover' ? Math.max(sx,sy) : Math.min(sx,sy,fit==='scale-down'?1:Infinity)
  const w=nw*scale, h=nh*scale
  // Computed object-position is a pair of percentages or CSS lengths. Reject ambiguous calc/edge offsets.
  const pos=(style.objectPosition || '50% 50%').trim().split(/\s+/)
  if (pos.length!==2 || pos.some(p=>!/^[-+]?(?:\d+\.?\d*|\.\d+)(%|px)$/.test(p))) return null
  const offset=(p,d)=>parseFloat(p)*(p.endsWith('%')?d/100:1)
  const left=box.left+offset(pos[0],box.width-w), top=box.top+offset(pos[1],box.height-h)
  return imageRect({left,top,width:w,height:h})
}

// Describe the part of the picture inside `box` (client CSS pixels). `position` is in
// intrinsic image pixels so it stays valid across zoom levels; `normalized` is 0-1.
function describe(img, box, kind) {
  const rect = imageRectOf(box)
  if (!rect) return {kind, warning:'所选区域不在图片可见范围内，请滚动后再试'}
  const shown = imageContentRect(img)
  if (!shown) return {kind,warning:'无法核实图片缩放位置'}
  const kx = img.naturalWidth / shown.width, ky = img.naturalHeight / shown.height
  const position = {
    x:Math.max(0, Math.round((box.left - shown.left) * kx)),
    y:Math.max(0, Math.round((box.top - shown.top) * ky)),
    width:Math.max(1, Math.round(box.width * kx)),
    height:Math.max(1, Math.round(box.height * ky))
  }
  const normalized = {
    x:Math.min(Math.max((box.left - shown.left) / shown.width, 0), 1),
    y:Math.min(Math.max((box.top - shown.top) / shown.height, 0), 1),
    width:Math.min(box.width / shown.width, 1),
    height:Math.min(box.height / shown.height, 1)
  }
  const bounds = imageRectOf(shown)
  const selection = {kind, rect, space:'client', position, normalized,
    details:{原图宽:img.naturalWidth, 原图高:img.naturalHeight}}
  if (bounds) selection.sources = [{node:img, rect, bounds}]
  return selection
}

// Only the part of the picture inside its scrollport is on screen and croppable.
function visiblePicture(target, img) {
  const shown = imageIntersect(imageContentRect(img),img.getBoundingClientRect())
  if (!shown) return null
  const port = imageFrame(target.root)?.closest('[data-document-zoom-scrollport]')
  return port ? imageIntersect(shown, port.getBoundingClientRect()) : (shown.width > 0 && shown.height > 0 ? shown : null)
}

export const imageAdapter = {
  id:'image',
  match(target) {
    if (!/(?:^|\/)image$/.test(String(target.renderer ?? ''))) return false
    return !!imageNode(target.root)
  },
  surface(target) { return imageFrame(target.root)?.closest('[data-document-zoom-scrollport]') },
  modes() {
    return ['region', 'element']
  },
  hint(target) {
    const img = imageNode(target.root)
    if (!img) return '图片预览尚未就绪'
    if (!imageReady(img)) return '图片正在加载，完成后可拖框或点选'
    return '拖框选择图片局部，或点选图片的可见部分。'
  },
  canCapture(target) {
    return imageReady(imageNode(target.root))
  },
  stamp(target) {
    const img = imageNode(target.root)
    if (!img) return 'none'
    const frame = imageFrame(target.root)?.closest('[data-document-zoom-frame]')
    const port = imageFrame(target.root)?.closest('[data-document-zoom-scrollport]')
    const r = img.getBoundingClientRect()
    return [img.naturalWidth, img.naturalHeight, img.complete ? 1 : 0,
      frame?.dataset.documentZoomMode ?? '', frame?.style.getPropertyValue('--document-zoom') ?? '',
      port?.scrollLeft ?? 0, port?.scrollTop ?? 0, Math.round(r.width) + 'x' + Math.round(r.height),
      Math.round(r.left) + ',' + Math.round(r.top)].join('|')
  },
  select(target, gesture, options = {}) {
    const img = imageNode(target.root)
    const kind = gesture.kind
    if (!img) return {kind, warning:'图片预览尚未就绪'}
    if (!imageReady(img)) return {kind, warning:'图片正在加载，请稍后再试'}
    const clip = visiblePicture(target, img)
    if (!clip || clip.width < 1 || clip.height < 1) return {kind, warning:'图片不在可见范围内，请滚动后再试'}

    if (kind === 'element') {
      const el = gesture.element
      const hit = el && (el === img || img.contains(el)) ? img
        : el && el.matches?.('[data-image-preview],[data-document-zoom-surface]') && imageFrame(target.root)?.contains(el) ? img : null
      if (!hit) return {kind, warning:'请直接点击图片，或拖框框选局部'}
      // Element mode selects the visible part of the picture, never the off-screen whole.
      return describe(hit, clip, kind)
    }
    if (kind === 'region' && gesture.rect) {
      if (gesture.rect.width < 2 || gesture.rect.height < 2) return {kind, warning:'框选区域过小'}
      const box = imageIntersect(gesture.rect, clip)
      if (!box) return {kind, warning:'框选区域与图片没有重叠'}
      return describe(img, box, kind)
    }
    if (kind === 'text' || kind === 'cell') return {kind, warning:'图片不支持文字或单元格选择，请拖框框选局部'}
    return {kind, warning:'未识别的选择手势'}
  }
}
