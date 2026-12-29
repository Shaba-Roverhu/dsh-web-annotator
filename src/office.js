// Native Office preview (DSH FrameForwarding, Desktop only). Geometry comes from the host's own
// DOM markers. The Office connection is private to the host plugin, so no selection text or cell
// address is ever read here. Rectangles are client CSS pixels.
const OFFICE_TYPE_NAMES = {text:'Word', spreadsheet:'Excel', presentation:'PowerPoint'}
const OFFICE_NATIVE_MARKS = '[data-office-selection],[data-office-cell-cursor],[data-office-graphic-selection]'

function officeAreaOf(target) {
  return target.root?.querySelector('[data-office-document-area]') ?? null
}

// Slideshow state: View.tsx turns the editor (the area's parent) into a modal dialog while presenting.
function officePlaying(area) {
  const editor = area.parentElement
  return !!editor && editor.getAttribute?.('role') === 'dialog' && editor.getAttribute('aria-modal') === 'true'
}


// CSS module class names are hashed at build time; the document element is the viewport's first child.
function officeDocumentElement(area) {
  return area?.querySelector('[data-office-viewport]')?.firstElementChild ?? null
}

// The forwarded video carries aria-hidden (decorative media) inside an aria-hidden container;
// only hidden/inert/zero-size disqualify it. Selection markers follow the stricter rule.
function officeShown(node) {
  if (!node?.isConnected || node.closest('[hidden],[inert]') || node.checkVisibility?.({opacityProperty:true,visibilityProperty:true})===false) return null
  const r = node.getBoundingClientRect()
  return r.width > 0 && r.height > 0 ? r : null
}

function officeVisibleRect(node) {
  return node?.closest('[aria-hidden="true"]') ? null : officeShown(node)
}

function officeRoundRect(r) {
  const x = Math.max(0, Math.ceil(r.left)), y = Math.max(0, Math.ceil(r.top))
  const right = Math.floor(r.right), bottom = Math.floor(r.bottom)
  const width = Math.max(0, right - x), height = Math.max(0, bottom - y)
  return width > 0 && height > 0 ? {x, y, width, height} : null
}

// Gesture rectangles are {x,y,width,height}; DOMRect also carries right/bottom.
function officeFullRect(rect) {
  const left = rect.left ?? rect.x, top = rect.top ?? rect.y
  return {left, top, right:rect.right ?? left + rect.width, bottom:rect.bottom ?? top + rect.height,
    width:rect.width, height:rect.height, x:left, y:top}
}

// Clip a client rectangle to the scrolling viewport so a partly scrolled-out selection stays inside the picture.
function officeClip(rect, box) {
  rect = officeFullRect(rect)
  const left = Math.max(rect.left, box.left), top = Math.max(rect.top, box.top)
  const right = Math.min(rect.right, box.right), bottom = Math.min(rect.bottom, box.bottom)
  if (!(right > left) || !(bottom > top)) return null
  return {left, top, right, bottom, width:right - left, height:bottom - top, x:left, y:top}
}

function officeLocalRect(rect, origin) {
  return {x:rect.x - origin.left, y:rect.y - origin.top, width:rect.width, height:rect.height}
}

function officeNormalized(rect, size) {
  if (!(size.width > 0) || !(size.height > 0)) return
  return {x:(rect.x - size.left) / size.width, y:(rect.y - size.top) / size.height,
    width:rect.width / size.width, height:rect.height / size.height}
}

// The overlay fades in after the first frame; before that its markers carry no trustworthy geometry.
function officeOverlayReady(document) {
  const overlay = document.querySelector('[data-office-interaction-overlay]')
  return !!overlay && parseFloat(getComputedStyle(overlay).opacity || '1') > 0 &&
    overlay.checkVisibility?.({opacityProperty:true,visibilityProperty:true})!==false
}

// Sheet tabs are siblings of the document area; the area's aria-labelledby names the active tab,
// whose id ends with the real zero-based part index.
function officeActiveTab(area) {
  const id = area.getAttribute?.('aria-labelledby')
  if (!id) return null
  const tabs=Array.from(area.parentElement?.querySelectorAll('[role=tablist] [role=tab]') ?? [])
    .filter(node => node.getAttribute('aria-selected') === 'true' &&
      (!area.id || !node.getAttribute('aria-controls') || node.getAttribute('aria-controls')===area.id))
  return tabs.length===1 && tabs[0].id===id ? tabs[0] : null
}

function officePartIndex(area) {
  const match = officeActiveTab(area)?.id?.match(/-sheet-(\d+)$/)
  return match && Number.isSafeInteger(Number(match[1])+1) ? Number(match[1]) : undefined
}

function officePartName(area) {
  const name = officeActiveTab(area)?.textContent?.trim()
  return name ? name.slice(0, 60) : undefined
}

// Calc shows a select-all corner button and header buttons with a native range; Impress shows part tabs.
function officeDocType(area, ext) {
  if (area.querySelector('button[data-range]') || area.querySelector(':scope > button[aria-label]')) return 'spreadsheet'
  if (ext === 'pptx') return 'presentation'
  if (ext === 'xlsx' || ext === 'xls') return 'spreadsheet'
  if (area.querySelector('[role=tablist] [role=tab]')) return 'presentation'
  return 'text'
}

// Pages and slides become numbered only when the host's static preview canvas covers the selection;
// the page rectangle string itself is never exposed to the DOM.
function officePage(document, rect) {
  let page
  for (const canvas of document.querySelectorAll('canvas[data-office-page-preview]')) {
    const r=officeShown(canvas)
    if (!r || canvas.hidden || !officeClip(rect,r)) continue
    const raw=canvas.dataset.officePagePreview, number=Number(raw)+1
    if (page || !/^\d+$/.test(raw) || !Number.isSafeInteger(number) ||
        rect.x<r.left || rect.x+rect.width>r.right || rect.y<r.top || rect.y+rect.height>r.bottom) return
    page={页码:number,页内比例:officeNormalized(rect,r)}
  }
  return page
}

// Smallest visible native marker containing a client point; nested selections resolve to the innermost.
function officeMarkerAt(document, point) {
  let best = null, bestArea = Infinity
  for (const node of document.querySelectorAll(OFFICE_NATIVE_MARKS)) {
    const r = officeVisibleRect(node)
    if (!r || point.x < r.left || point.x > r.right || point.y < r.top || point.y > r.bottom) continue
    const size = r.width * r.height
    if (size < bestArea) { bestArea = size; best = node }
  }
  return best
}

// Every visible marker of one kind: a Writer selection spanning lines is one marker per line.
function officeMarkers(document, selector) {
  const overlay = document.querySelector('[data-office-interaction-overlay]')
  if (!overlay || !officeOverlayReady(document)) return []
  return Array.from(overlay.querySelectorAll(selector)).map(officeVisibleRect).filter(Boolean)
}

function officeFirstVisible(document, selector) {
  return officeMarkers(document, selector)[0] ?? null
}

// The forwarded video is the primary picture; it is translated to its render window, so its own
// client rectangle (transform included) is the real picture, not the mount's. Static preview canvases
// stand alone when no frame is on screen, with clip-path holes under the video window.
function officeFrameSources(area, rects) {
  // A second frame over one line must never count as coverage of another line.
  let partial=false
  function sources(nodes,video) {
    const matches=new Map()
    for (const node of nodes) {
      if (node.hidden || (video && (node.readyState<2 || node.seeking))) continue
      const b=officeShown(node)
      if (!b) continue
      const clip=getComputedStyle(node).clipPath
      if (!video && clip && clip!=='none') continue
      const bounds={x:b.left,y:b.top,width:b.width,height:b.height}
      for (const rect of rects) {
        if (!officeClip(rect,b)) continue
        partial=true
        if (matches.has(rect) || b.left>rect.x || b.top>rect.y || b.right<rect.x+rect.width || b.bottom<rect.y+rect.height) return
        matches.set(rect,{node,rect,bounds})
      }
    }
    if (matches.size===rects.length) return rects.map(r=>matches.get(r))
  }
  const frames=sources(area.querySelectorAll('[data-office-surface] video'),true)
  return partial ? frames : sources(area.querySelectorAll('canvas[data-office-page-preview]'),false)
}


export const officeAdapter = {
  id:'office',
  match(target) {
    return /(?:^|\/)office$/.test(String(target.renderer ?? '')) && !!officeAreaOf(target)
  },
  modes(target) {
    const area = officeAreaOf(target)
    if (!area) return ['region', 'element']
    const document = officeDocumentElement(area)
    const modes = ['region', 'element']
    if (document && officeFirstVisible(document, '[data-office-cell-cursor]')) modes.push('cell')
    if (document && officeFirstVisible(document, '[data-office-selection]')) modes.push('text')
    return modes
  },
  surface(target) {
    return target.root?.querySelector('[data-office-viewport]') ?? undefined
  },
  hint(target) {
    const area = officeAreaOf(target)
    const document = officeDocumentElement(area)
    if (!area || !document) return '原生 Office 预览尚未就绪'
    const name = OFFICE_TYPE_NAMES[officeDocType(area, target.ext)]
    if (officePlaying(area)) return name + ' 正在放映，按 Esc 退出后可标注'
    if (area.querySelector('[role=alert]')) return name + ' 原生渲染已停止，请刷新或使用回退预览'
    const hasText = !!officeFirstVisible(document, '[data-office-selection]')
    const hasCell = !!officeFirstVisible(document, '[data-office-cell-cursor]')
    if (officeDocType(area, target.ext) === 'spreadsheet') return hasCell
      ? name + '：点击单元格后可标注其位置，或拖框框选区域'
      : name + '：点击单元格后可标注，或拖框框选区域'
    return hasText ? name + '：选中文字后可标注其位置，或拖框框选区域'
      : name + '：在文档中选中文字后可标注，或拖框框选区域'
  },
  canCapture(target) {
    const area = officeAreaOf(target)
    if (!area || officePlaying(area)) return false
    const video = area.querySelector('[data-office-surface] video')
    if (video && !video.seeking && video.readyState>=2 && officeShown(video)) return true
    return Array.from(area.querySelectorAll('canvas[data-office-page-preview]')).some(canvas => {
      const clip=getComputedStyle(canvas).clipPath
      return !canvas.hidden && (!clip || clip==='none') && officeShown(canvas)
    })
  },
  stamp(target) {
    const area = officeAreaOf(target)
    if (!area) return 'none'
    const viewport = area.querySelector('[data-office-viewport]')
    const document = officeDocumentElement(area)
    const size = document?.getBoundingClientRect()
    const video = area.querySelector('[data-office-surface] video')
    const frame = video ? officeShown(video) : null
    return [officePartIndex(area) ?? '', viewport?.scrollLeft ?? 0, viewport?.scrollTop ?? 0,
      document ? parseFloat(getComputedStyle(document).getPropertyValue('--office-content-scale')) || 0 : 0,
      size ? Math.round(size.width) + 'x' + Math.round(size.height) : '',
      video?.readyState ?? -1, frame ? [frame.left, frame.top, frame.width, frame.height].map(Math.round).join(',') : '',
      officePlaying(area) ? 'play' : '',officePartName(area),document && officeOverlayReady(document),
      Array.from(area.querySelectorAll(OFFICE_NATIVE_MARKS+',canvas[data-office-page-preview],video'),node=>{
        const b=officeShown(node)
        return b && [node.dataset.officePagePreview,b.left,b.top,b.width,b.height,node.videoWidth,node.videoHeight,
          node.readyState,node.width,node.height,node.style.clipPath].join(',')
      }).join(';')].join('|')
  },
  select(target, gesture, options = {}) {
    const kind = gesture?.kind
    const area = officeAreaOf(target)
    const document = officeDocumentElement(area)
    const viewport = area?.querySelector('[data-office-viewport]')
    const documentRect = document?.getBoundingClientRect()
    const viewportRect = viewport?.getBoundingClientRect()
    if (!area || !documentRect || !viewportRect) return {kind, warning:'原生 Office 预览尚未就绪'}
    if (officePlaying(area)) return {kind, warning:'正在放映，请先按 Esc 退出后再标注'}
    if (area.querySelector('[role=alert]')) return {kind,warning:'原生画面不可用，请刷新或使用回退预览'}
    const type = officeDocType(area, target.ext)
    let boxes = [], graphic=false, partial=false
    if (kind === 'text' || kind === 'cell') {
      if (!officeOverlayReady(document)) return {kind, warning:'原生画面尚未绘制完成，请稍后再试'}
      const markers=officeMarkers(document, kind === 'text' ? '[data-office-selection]' : '[data-office-cell-cursor]')
      boxes = markers
        .map(r => officeClip(r, viewportRect)).filter(r => r && r.width >= 1 && r.height >= 1)
      partial=markers.length!==boxes.length || markers.some((r,i)=>r.width!==boxes[i].width || r.height!==boxes[i].height)
      if (!boxes.length) return {kind, warning:kind === 'text' ? '请先在文档中选中可见的文字' : '请先点击一个可见的单元格'}
    } else if (kind === 'region') {
      if (!gesture.rect) return {kind, warning:'未识别的框选区域'}
      const clipped = officeClip(gesture.rect, viewportRect)
      if (!clipped || clipped.width < 2 || clipped.height < 2) return {kind, warning:'所选内容不在可见范围内，请滚动后再试'}
      boxes = [clipped]
    } else if (kind === 'element') {
      // Selection markers are pointer-events:none, so the gesture lands on the host's input canvas.
      // Read the native marker under the point instead; the toolbar, sheet tabs and zoom controls are not content.
      if (!officeOverlayReady(document)) return {kind,warning:'原生画面尚未绘制完成，请稍后再试'}
      const point = gesture.start ?? gesture.end
      const node = gesture.element
      if (node && document.contains(node) && node.matches(OFFICE_NATIVE_MARKS)) {
        graphic=node.matches('[data-office-graphic-selection]')
        const r = officeVisibleRect(node) && officeClip(node.getBoundingClientRect(), viewportRect)
        if (r && r.width >= 1 && r.height >= 1) boxes = [r]
      } else if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
        const hit = officeMarkerAt(document, point)
        graphic=hit?.matches('[data-office-graphic-selection]')
        if (hit) { const r = officeClip(hit.getBoundingClientRect(), viewportRect); if (r) boxes = [r] }
        else if (node?.localName === 'canvas' && document.contains(node) && area.querySelector('[data-office-surface]'))
          return {kind, warning:'此处没有原生选区，请在文档中选中内容，或拖框框选'}
        else return {kind, warning:'原生 Office 预览请点选文字选区、单元格光标，或拖框框选'}
      } else return {kind, warning:'原生 Office 预览请点选文字选区、单元格光标，或拖框框选'}
      if (!boxes.length) return {kind, warning:'所选内容不在可见范围内，请滚动后再试'}
    } else return {kind, warning:'不支持的选择方式'}
    if (!boxes.length || boxes.some(b => b.width < 2 || b.height < 2)) return {kind, warning:'所选内容不在可见范围内，请滚动后再试'}
    if (boxes.length>128) return {kind,warning:'文字段数过多，请缩小选区'}
    const rects = boxes.map(officeRoundRect)
    if (rects.some(r => !r)) return {kind, warning:'所选内容不在可见范围内，请滚动后再试'}
    // Union of every visible segment; never mutate the per-segment rectangles handed to sources.
    const left = Math.min(...rects.map(r => r.x)), top = Math.min(...rects.map(r => r.y))
    const rect = {x:left, y:top, width:Math.max(...rects.map(r => r.x + r.width)) - left,
      height:Math.max(...rects.map(r => r.y + r.height)) - top}

    const selection = {kind, rect, space:'client'}
    selection.position = officeLocalRect(rect, documentRect)
    selection.normalized = officeNormalized(rect, documentRect)
    const page = officePage(document, rect)?.页码
    const part = officePartIndex(area)
    if (type === 'spreadsheet') selection.sheet = officePartName(area)
    else if (type === 'presentation') { if (part !== undefined) selection.slide = part + 1; else if (page !== undefined) selection.slide = page }
    else if (page !== undefined) selection.page = page
    if (rects.length > 1) selection.details = {文字选区段数:rects.length, 各段位置:rects.map(r => officeLocalRect(r, documentRect))}
    if (kind === 'cell') {
      selection.details = {...selection.details, 原生表格选择:'可用（单元格光标矩形，不含地址和内容）'}
      selection.warning = '仅记录单元格光标的位置，不读取单元格地址和内容'
    } else if (kind === 'text') selection.warning = '仅记录文字选区的位置，不读取选中的文字内容'
    else if (type === 'spreadsheet') selection.details = {...selection.details, 原生表格选择:'仅可见位置，不读取单元格内容'}
    if (type==='spreadsheet' && kind==='text') {
      selection.details={原生表格选择:'已有选区（非焦点格）',范围段数:rects.length,各段位置:rects.map(r=>officeLocalRect(r,documentRect))}
      selection.warning='仅记录原生表格选区位置，无法核实地址、合并范围、值或公式'
    }
    if (graphic) selection.details={...selection.details,对象定位:'原生对象选框（类型未知）'}
    if (partial) selection.warning+='；部分选区在视口外，仅记录可见部分'
    if (type==='text' && rects.length>1) {
      const pages=rects.map(r=>officePage(document,r))
      if (pages.some(Boolean)) selection.details.各段页内位置=pages.map(p=>p || '页码未核实')
    }
    selection.sources = officeFrameSources(area, rects)
    if (selection.sources?.length && selection.sources[0].node.localName === 'canvas')
      selection.details = {...selection.details, 截图来源:'静态页预览（原生帧不可用，可能缺少实时内容）'}
    if (!selection.sources?.length) selection.warning = (selection.warning ? selection.warning + '；' : '') + '当前没有可截取的原生画面'
    return selection
  }
}
