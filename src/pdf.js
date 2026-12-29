// PDF.js preview in the DSH document sidebar (pdfjs-dist bundled by @deepseek-ai/dsh-client-ui-sidebar-documentpreview,
// verified against 0.4.0-rc.1). DOM geometry only: nothing here touches the PDF document proxy, worker or bytes.
// Word (.doc/.docx) and PowerPoint (.ppt/.pptx) whose native renderer is unavailable fall back to the same
// PdfBody (OfficeBody.tsx -> office.pdf slot), so the same adapter locates them.
//
// Host DOM under root ([data-textpreview-body]):
//   section[data-document-zoom-frame] > div[data-document-zoom-scrollport] > div[data-pdf-preview] > div.page[data-page-number][data-loaded]
//   .page > .canvasWrapper > canvas | .textLayer[data-main-rotation] > span[role=presentation] | span.markedContent | br | .endOfContent
// Every rectangle is a client CSS rectangle from getBoundingClientRect; text spans are already transformed on
// screen by PDF.js (page /Rotate, scale, --scale-x, --rotate), so client rects need no rotation math of their own.
const PDF_TYPES = {pdf:'PDF', doc:'Word', docx:'Word', ppt:'PowerPoint', pptx:'PowerPoint'}
const PDF_RENDERERS = /(?:^|\/)(?:pdf|office)$/
const PDF_ROTATIONS = [0, 90, 180, 270]
const PDF_MAX_TEXT = 4000
// DOM Range.compareBoundaryPoints constants, named so no global Range class is needed.
const PDF_RANGE_START_TO_START = 0
const PDF_RANGE_START_TO_END = 1
const PDF_RANGE_END_TO_END = 2
const PDF_RANGE_END_TO_START = 3

function pdfPreview(target) {
  return target.root?.querySelector('[data-pdf-preview]') ?? undefined
}

function scrollportOf(root) {
  return root?.querySelector('[data-document-zoom-scrollport]') ?? undefined
}

// The visible picture of one page. The 12px transparent border-inline on .page is inset, not page, so the
// canvas wrapper (sized by PDF.js to the rotated page) is the page box. A page that has not loaded yet or
// that failed has no wrapper in the tree and cannot be located.
function pageBox(page) {
  const wrapper = page?.querySelector(':scope > .canvasWrapper')
  if (!wrapper || !page.hasAttribute('data-loaded') || page.hasAttribute('data-pdf-page-failed')) return null
  const r = wrapper.getBoundingClientRect()
  return r.width > 0 && r.height > 0 ? r : null
}

function pageNumber(page) {
  const n = Number(page?.getAttribute('data-page-number'))
  return Number.isInteger(n) && n > 0 ? n : undefined
}

// The bitmap that currently shows the page. During a redraw PDF.js keeps the previous canvas in
// .canvasWrapper until the new one is first shown and zeroes the old one only on replacement
// (PDFPageView.#showCanvas: prevCanvas.replaceWith(canvas); width = height = 0), so the live
// bitmap is the last canvas in the wrapper that still has pixels. Duck-typed: no canvas class needed.
function liveCanvas(page) {
  const canvases = page?.querySelectorAll(':scope > .canvasWrapper canvas') ?? []
  for (let i = canvases.length - 1; i >= 0; i--) {
    const c = canvases[i]
    // PDF.js zeroes a replaced bitmap (width = height = 0); a canvas without pixel attributes
    // (duck-typed environments) is not rejected for that.
    if (c.tagName === 'CANVAS' && c.width>0 && c.height>0 && !c.hidden && c.checkVisibility?.({visibilityProperty:true,opacityProperty:true})!==false) return c
  }
  return undefined
}

// PDF.js sets data-main-rotation on the text layer only when the page is turned (setLayerDimensions).
function rotationOf(page) {
  const n = Number(page?.querySelector(':scope > .textLayer')?.getAttribute('data-main-rotation'))
  return PDF_ROTATIONS.includes(n) ? n : undefined
}

// Text items of a page in reading order: the absolutely positioned spans PDF.js lays out. Spans inside
// .markedContent (display: contents) are the same items; tagged Artifact content (aria-hidden) is not page text.
// TextLayerBuilder.hide() sets hidden on the layer while a zoom re-layout is in progress, so a hidden
// layer has no trustworthy runs even though its spans are still in the tree.
function textItems(page) {
  const layer = page.querySelector(':scope > .textLayer')
  if (!layer || layer.hidden) return []
  return Array.from(layer.querySelectorAll('span[role="presentation"]'))
    .filter(visibleTextItem)
}

function visibleTextItem(span) {
  return !span.hidden && !span.closest('[hidden],[inert],[aria-hidden="true"]') &&
    span.checkVisibility?.({visibilityProperty:true,opacityProperty:true})!==false
}

function textLayerShown(page) {
  const layer = page?.querySelector(':scope > .textLayer')
  return !!layer && !layer.hidden && layer.querySelector('span[role="presentation"]') !== null
}

function pageOf(node, preview) {
  // Range boundaries are usually text nodes; their parent element is the text item.
  const element = node?.nodeType === 1 ? node : node?.parentNode
  const page = element?.closest?.('.page[data-page-number]')
  return page && preview.contains(page) ? page : undefined
}

function clientRect(left, top, width, height) {
  const x = Math.max(0, Math.round(left)), y = Math.max(0, Math.round(top))
  const w = Math.round(width), h = Math.round(height)
  if (!(w > 0) || !(h > 0)) return null
  return {x, y, width:w, height:h}
}

function unionRect(rects) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  let any = false
  for (const r of rects) {
    if (!r) continue
    any = true
    left = Math.min(left, r.left); top = Math.min(top, r.top)
    right = Math.max(right, r.left + r.width); bottom = Math.max(bottom, r.top + r.height)
  }
  return any && right > left && bottom > top ? {left, top, width:right - left, height:bottom - top} : null
}

// Clip to a box (the scrollport picture): a selection that reaches past it stays inside it.
function clipTo(rect, box) {
  const left = Math.max(rect.left, box.left), top = Math.max(rect.top, box.top)
  const right = Math.min(rect.left + rect.width, box.left + box.width), bottom = Math.min(rect.top + rect.height, box.top + box.height)
  if (!(right > left) || !(bottom > top)) return null
  return {left, top, width:right - left, height:bottom - top}
}

function localRect(rect, origin) {
  return {x:Math.round((rect.left - origin.left) * 100) / 100, y:Math.round((rect.top - origin.top) * 100) / 100,
    width:Math.round(rect.width * 100) / 100, height:Math.round(rect.height * 100) / 100}
}

function normalizedRect(rect, size) {
  if (!(size.width > 0) || !(size.height > 0)) return
  return {x:(rect.left - size.left) / size.width, y:(rect.top - size.top) / size.height,
    width:rect.width / size.width, height:rect.height / size.height}
}

function scaleOf(frame) {
  const value = parseFloat(frame?.style?.getPropertyValue('--document-zoom') ?? '')
  return Number.isFinite(value) && value > 0 ? Math.round(value * 1000) / 1000 : undefined
}

function containsPoint(rect, x, y) {
  return x >= rect.left - 1 && x <= rect.left + rect.width + 1 && y >= rect.top - 1 && y <= rect.top + rect.height + 1
}

function cleanText(value) {
  return value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, ' ')
}

// Offset of a boundary point inside a text item's own text, or -1 when the point is not inside that item.
// DOM semantics: a text container with offset n means character n; an element container with offset n means
// "before child n", so the text of every text node that precedes that position inside the item is counted.
function offsetIn(point, span) {
  let node = point.node
  if (node.nodeType === 1) {
    if (node !== span && !span.contains(node)) return -1
    const anchor = node.childNodes[point.offset] ?? null
    // Walk the item's text nodes in order; stop at the anchor node or at the container's own subtree.
    let count = 0
    for (let child = span.firstChild; child; child = child.nextSibling) {
      if (anchor && (child === anchor || child.contains(anchor))) break
      if (!anchor && (child === node || child.contains(node))) break
      count += child.textContent.length
    }
    return count
  }
  if (!span.contains(node)) return -1
  let offset = point.offset
  for (let s = node.previousSibling; s; s = s.previousSibling) offset += s.textContent.length
  return offset
}
// Cut one text item to the native selection and return {rects, text}; null when nothing of it is selected.
// Membership is decided with boundary comparisons (item end >= range start and item start <= range end), not
// Range.intersectsNode(), so the result only depends on the two boundary points the host reported.
function cutItem(span, range, doc, extract) {
  const itemRange = doc.createRange()
  itemRange.selectNodeContents(span)
  // DOM Range names the source boundary first: START_TO_END compares this.end with item.start.
  if (range.compareBoundaryPoints(PDF_RANGE_START_TO_END, itemRange) <= 0 ||
      range.compareBoundaryPoints(PDF_RANGE_END_TO_START, itemRange) >= 0) return null
  const text = extract ? span.textContent : ''
  const wholeStart = range.compareBoundaryPoints(PDF_RANGE_START_TO_START, itemRange) <= 0
  const wholeEnd = range.compareBoundaryPoints(PDF_RANGE_END_TO_END, itemRange) >= 0
  if (wholeStart && wholeEnd) {
    // Whole item inside the selection: its own client rects are exact, even when rotated.
    itemRange.detach?.()
    return {rects:Array.from(span.getClientRects()), text}
  }
  const length = extract ? text.length : Array.from(span.childNodes).reduce((n,c)=>n+(c.length ?? 0),0)
  const start = wholeStart ? 0 : Math.max(0, offsetIn({node:range.startContainer, offset:range.startOffset}, span))
  const end = wholeEnd ? length : Math.min(length, offsetIn({node:range.endContainer, offset:range.endOffset}, span))
  if (!(end > start)) { itemRange.detach?.(); return null }
  // Walk the text nodes so the cut follows the item's DOM, not its string index.
  const part = doc.createRange()
  let skipped = 0, began = false
  for (let node = span.firstChild; node; node = node.nextSibling) {
    if (node.nodeType !== 3) continue
    const length = node.length ?? node.textContent.length
    const a = skipped, b = skipped + length
    if (!began && b > start) { part.setStart(node, Math.max(0, start - a)); began = true }
    if (began && b >= end) { part.setEnd(node, end - a); break }
    if (began && !node.nextSibling && !part.collapsed) part.setEnd(node, length)
    skipped = b
  }
  let result = null
  if (began && !part.collapsed) result = {rects:Array.from(part.getClientRects()), text:extract ? cleanText(part.toString()) : ''}
  part.detach?.(); itemRange.detach?.()
  return result
}
// Context comes from nearby PDF.js runs only, never from a second document or a hidden layer.
function pdfContext(first,last,options,port) {
  if (!options.includeContext || options.extractText===false || !first || !last) return
  const limit=Math.max(0,Math.min(2000,options.contextLength ?? 400))
  if (!limit) return
  function adjacent(item,before) {
    const page=item.closest('.page[data-page-number]')
    if (!page) return ''
    const items=textItems(page), at=items.indexOf(item)
    if (at<0) return ''
    const near=before ? items.slice(Math.max(0,at-2),at) : items.slice(at+1,at+3)
    const bounds=pageBox(page), view=bounds && clipTo(bounds,port)
    if (!view) return ''
    const shown=near.filter(s=>!visibleRuns(s.getClientRects(),view).partial)
    const raw=cleanText(shown.map(s=>s.textContent).join('')).trim()
    return before ? raw.slice(-Math.ceil(limit/2)) : raw.slice(0,Math.ceil(limit/2))
  }
  const a=adjacent(first,true), b=adjacent(last,false)
  return [a,b].filter(Boolean).join(' … ').slice(0,limit) || undefined
}

// Clip individual runs before taking a union. A clipped run cannot identify the visible characters.
function visibleRuns(rects, view) {
  const shown=[]
  let partial=false
  for (const r of rects) {
    if (!(r.width>0 && r.height>0)) continue
    const part=view && clipTo(r,view)
    if (part) shown.push(part)
    if (!part || part.width<r.width-0.01 || part.height<r.height-0.01) partial=true
  }
  return {shown,partial:partial || !shown.length}
}

function rangeSegments(range, preview, doc, extract, port) {
  const out = []
  if (!range || range.collapsed || !preview.contains(range.commonAncestorContainer)) return out
  const startPage = pageOf(range.startContainer, preview), endPage = pageOf(range.endContainer, preview)
  if (!startPage || !endPage) return out
  const pages = Array.from(preview.querySelectorAll('.page[data-page-number]'))
  const first = pages.indexOf(startPage), last = pages.indexOf(endPage)
  if (first < 0 || last < first || last-first>64) return out
  const hiddenLayers = []
  let count=0
  for (const page of pages.slice(first, last + 1)) {
    const box = pageBox(page)
    if (!box) { hiddenLayers.push(pageNumber(page)); continue }
    const view=clipTo(box,port)
    const layer = page.querySelector(':scope > .textLayer')
    if (layer && layer.hidden && layer.querySelector('span[role="presentation"]')) hiddenLayers.push(pageNumber(page))
    const rects = []
    let firstItem, lastItem
    let text = ''
    for (const span of textItems(page)) {
      if (++count>12000) return []
      const piece = cutItem(span, range, doc, extract)
      if (!piece) continue
      const {shown,partial}=visibleRuns(piece.rects,view)
      if (partial) out.partial=true
      if (!shown.length) continue
      firstItem ??= span; lastItem=span
      rects.push(...shown)
      if (!partial && text.length<PDF_MAX_TEXT) text += piece.text.slice(0,PDF_MAX_TEXT-text.length)
    }
    const clipped=unionRect(rects)
    if (clipped) out.push({page:pageNumber(page),firstItem,lastItem,clipped,rects,box,canvas:liveCanvas(page),text:cleanText(text),rotation:rotationOf(page)})
  }
  if (out.length) out.hiddenLayers = hiddenLayers
  return out
}

// Pages of the preview whose picture intersects a client box, each with its own clipped part of the box.
function touchedPages(pages, portRect, box) {
  const out = []
  for (const page of pages) {
    const bounds = pageBox(page)
    if (!bounds) {
      // A loading placeholder cannot be treated as the gap between painted pages.
      const area=(page.querySelector(':scope > .canvasWrapper') || page).getBoundingClientRect()
      if (clipTo(box,area)) return null
      continue
    }
    const part = clipTo(box, bounds)
    if (!part) continue
    const visible = clipTo(part, portRect)
    if (!visible) continue
    out.push({page:pageNumber(page), bounds, part:visible, canvas:liveCanvas(page), rotation:rotationOf(page)})
  }
  return out
}

// Capture sources: one canvas per touched page, cropped to that page's own part of the selection.
function sourcesOf(touches) {
  const out = []
  for (const t of touches) {
    // Duck-typed so the module also loads where the canvas class is not a global (tests, workers).
    if (!t.canvas || t.canvas.tagName !== 'CANVAS' || typeof t.canvas.getContext !== 'function') return []
    out.push({node:t.canvas, rect:{x:t.part.left, y:t.part.top, width:t.part.width, height:t.part.height},
      bounds:{x:t.bounds.left, y:t.bounds.top, width:t.bounds.width, height:t.bounds.height}})
  }
  return out
}

function describeSegment(touch) {
  return {页:touch.page, 位置:localRect(touch.part, touch.bounds), 归一化:normalizedRect(touch.part, touch.bounds)}
}

function finish(target, selection, pages, portRect, box, kind) {
  const rect = clientRect(box.left, box.top, box.width, box.height)
  if (!rect) return {kind, warning:'所选内容不在可见范围内，请滚动后再试'}
  const touches = touchedPages(pages, portRect, box)
  if (!touches) return {kind,warning:'选区包含尚未渲染完成的页面，请稍后重新框选'}
  if (!touches.length) return {kind, warning:'所选位置不在 PDF 页面上'}
  selection.rect = rect
  selection.page = touches[0].page
  selection.position = localRect(touches[0].part, touches[0].bounds)
  selection.normalized = normalizedRect(touches[0].part, touches[0].bounds)
  selection.details = touches.map(describeSegment)
  selection.sources = sourcesOf(touches)
  if (touches.length > 1) selection.warning = '选区跨越 ' + touches.length + ' 页，各页分别定位'
  else if (touches[0].rotation !== undefined && touches[0].rotation !== 0) selection.details.push({页:touches[0].page, 旋转:touches[0].rotation})
  // PowerPoint slides shown through the PDF fallback are numbered like the pages they became.
  if (target.ext === 'ppt' || target.ext === 'pptx') selection.slide = selection.page
  if (target.ext && target.ext !== 'pdf') selection.details.push({来源:'由 ' + (PDF_TYPES[target.ext] ?? target.ext) + ' 转换的 PDF 预览'})
  return selection
}

export const pdfAdapter = {
  id:'pdf',
  match(target) {
    // Office renders Word/PowerPoint through the same PDF body after native rendering is unavailable.
    if (!PDF_RENDERERS.test(String(target.renderer ?? ''))) return false
    const preview = pdfPreview(target)
    return !!preview && !!target.root?.contains(preview) && preview.querySelector('.page[data-page-number]') !== null
  },
  modes(target) {
    const preview = pdfPreview(target)
    const modes = ['region', 'element']
    // Text selection needs a shown text layer on some loaded page; a scanned PDF has none, and a layer
    // hidden by a re-layout in progress cannot be selected either, so both fall back to region.
    if (preview && Array.from(preview.querySelectorAll('.page[data-loaded]')).some(textLayerShown)) modes.push('text')
    return modes
  },
  surface(target) {
    return scrollportOf(target.root)
  },
  hint(target) {
    const preview = pdfPreview(target)
    const pages = preview?.querySelectorAll('.page[data-page-number]').length ?? 0
    const scanned = !preview || !Array.from(preview.querySelectorAll('.page[data-loaded]')).some(textLayerShown)
    const type = PDF_TYPES[target.ext] ?? 'PDF'
    const count = pages > 0 ? '（共 ' + pages + ' 页）' : ''
    if (scanned) return type + count + '：尚无可用文字层（可能是扫描页），请拖框框选区域'
    return type + count + '：选中文字可跨页标注，点选文本或拖框框选区域'
  },
  canCapture(target) {
    // Capture only a painted bitmap, never the surrounding DOM; a zeroed canvas left by a redraw is none.
    const preview = pdfPreview(target)
    return !!preview && Array.from(preview.querySelectorAll('.page[data-loaded]')).some(page => liveCanvas(page) !== undefined)
  },
  // Changes on zoom, scroll, page load, rotation or page failure. Only pages near the viewport are
  // inspected, so lazy loading of far pages never invalidates a capture in progress.
  stamp(target) {
    const preview = pdfPreview(target)
    const port = scrollportOf(target.root)
    if (!preview || !port) return 'none'
    const frame = port.closest('[data-document-zoom-frame]')
    const view = port.getBoundingClientRect()
    const parts = []
    for (const page of preview.querySelectorAll('.page[data-loaded]')) {
      const r = page.getBoundingClientRect()
      if (r.bottom < view.top - 200 || r.top > view.bottom + 200) continue
      const layer = page.querySelector(':scope > .textLayer')
      const canvas = liveCanvas(page)
      // A failed page keeps data-loaded (markPageFailed only adds its own attribute), so test failure first.
      // Rotation (data-main-rotation) and the live bitmap size change what a crop would show.
      parts.push(pageNumber(page) + ':' + (page.hasAttribute('data-pdf-page-failed') ? 'f' : page.hasAttribute('data-loaded') ? 'l' : 'p') +
        ':' + Math.round(r.left) + ',' + Math.round(r.top) + ',' + Math.round(r.width) + 'x' + Math.round(r.height) +
        ':' + (rotationOf(page) ?? '-') + ':' + (layer?.hidden ? 'h' : 's') + ':' + (canvas ? canvas.width + 'x' + canvas.height : '-'))
    }
    return [port.scrollLeft, port.scrollTop, frame?.getAttribute('data-document-zoom-mode') ?? '', scaleOf(frame) ?? '',
      Math.round(view.width) + 'x' + Math.round(view.height), parts.join('|')].join('/')
  },
  select(target, gesture, options = {}) {
    const preview = pdfPreview(target)
    const port = scrollportOf(target.root)
    const kind = gesture?.kind
    if (!preview || !port) return {kind, warning:'PDF 预览尚未就绪'}
    const portRect = port.getBoundingClientRect()
    if (!(portRect.width > 0) || !(portRect.height > 0)) return {kind, warning:'PDF 预览不可见'}
    const selection = {kind, space:'client'}
    const extract = options.extractText !== false
    const pages = Array.from(preview.querySelectorAll('.page[data-page-number]'))
    const fail = warning => ({kind, warning})
    let box = null

    if (kind === 'text') {
      // A native text selection across one or more pages. The gesture range wins; otherwise the current
      // document selection, but only when it lives inside this preview.
      let range = gesture.range
      const view = target.root?.ownerDocument?.defaultView
      if (!view || !(range instanceof view.Range) || !preview.contains(range.commonAncestorContainer)) {
        const current = view?.getSelection?.()
        range = current && current.rangeCount && preview.contains(current.getRangeAt(0).commonAncestorContainer) ? current.getRangeAt(0) : undefined
      }
      const parts = rangeSegments(range,preview,target.root?.ownerDocument,extract,portRect)
      if (!parts.length && parts.partial) return fail('所选文字不在可见范围内，请滚动后再试')
      if (!parts.length) return fail(extract ? '请先在 PDF 中选中文字' : '请先在 PDF 中选中文字（已关闭文字提取，仅记录位置）')
      const hiddenLayers=parts.hiddenLayers ?? []
      box = unionRect(parts.map(s => s.clipped))
      if (!box) return fail('所选文字不在可见范围内，请滚动后再试')
      // Page texts are already cleaned per segment; join them after cleaning so the page break survives.
      if (extract && parts.some(s=>s.text)) selection.text = parts.map(s=>s.text).filter(Boolean).join('\n').slice(0,PDF_MAX_TEXT)
      const pageNumbers = new Set(parts.map(s => s.page))
      const warnings = []
      if (pageNumbers.size > 1) warnings.push('选区跨越 ' + pageNumbers.size + ' 页，各页分别定位')
      const hiddenPages = hiddenLayers.filter(n => !pageNumbers.has(n))
      if (hiddenPages.length) warnings.push('第 ' + hiddenPages.join('、') + ' 页的文字层正在重排，暂未定位该页文字，请稍后重试')
      if (parts.partial) warnings.push('部分选区在可见范围外，仅保留可见位置和完整文字项')
      if (!extract) warnings.push('已关闭文字提取，仅记录位置')
      // Each page keeps its own text part as its picture and location; the union box is only the overall rect.
      const rect = clientRect(box.left, box.top, box.width, box.height)
      if (!rect) return fail('所选文字不在可见范围内，请滚动后再试')
      selection.rect = rect
      selection.page = parts[0].page
      selection.position = localRect(parts[0].clipped, parts[0].box)
      selection.normalized = normalizedRect(parts[0].clipped, parts[0].box)
      selection.details = parts.map(s => ({页:s.page, 位置:localRect(s.clipped, s.box), 归一化:normalizedRect(s.clipped, s.box),
        ...(s.rotation ? {旋转:s.rotation} : {})}))
      const context=!parts.partial && !hiddenPages.length && pdfContext(parts[0].firstItem,parts.at(-1).lastItem,options,portRect)
      if (context) selection.context=context
      const runs=parts.flatMap(s=>s.rects.map(part=>({canvas:s.canvas,bounds:s.box,part})))
      selection.sources = sourcesOf(runs)
      if (target.ext && target.ext !== 'pdf') selection.details.push({来源:'由 ' + (PDF_TYPES[target.ext] ?? target.ext) + ' 转换的 PDF 预览'})
      if (target.ext === 'ppt' || target.ext === 'pptx') selection.slide = selection.page
      if (warnings.length) selection.warning = warnings.join('；')
      return selection
    }

    if (kind === 'cell') return fail('PDF 无单元格，请使用文字选区或框选区域')

    if (kind === 'region') {
      if (!gesture.rect) return fail('未识别的选择手势')
      box = clipTo({left:gesture.rect.x, top:gesture.rect.y, width:gesture.rect.width, height:gesture.rect.height}, portRect)
      if (!box || box.width < 2 || box.height < 2) return fail('框选区域过小或超出可见范围')
    } else if (kind === 'element') {
      const el = gesture.element
      const page = pageOf(el, preview)
      if (!page || !port.contains(el)) return fail('请点选 PDF 页面内的文本或图形')
      const pageRect = pageBox(page)
      if (!pageRect) return fail('该页尚未渲染完成')
      if (el.closest('[aria-hidden="true"]')) return fail('此处没有可标注的可见内容')
      if (el.matches('span[role="presentation"]') && el.closest('.textLayer') && page.contains(el)) {
        if (!textLayerShown(page) || !visibleTextItem(el)) return fail('此处没有可标注的可见内容')
        const {shown,partial}=visibleRuns(el.getClientRects(),clipTo(pageRect,portRect))
        box=unionRect(shown)
        if (partial) selection.warning='部分文字在可见范围外，仅记录可见位置'
        else if (extract) {
          selection.text=cleanText(el.textContent).slice(0,PDF_MAX_TEXT)
          const context=pdfContext(el,el,options,portRect)
          if (context) selection.context=context
        }
      } else if (el === page || el.matches('.canvasWrapper, canvas, .textLayer')) {
        box = clipTo(pageRect, portRect)
      } else {
        return fail('请点选 PDF 页面内的文本或图形')
      }
      if (!box) return fail('所选内容不在可见范围内，请滚动后再试')
    } else {
      return fail('不支持的标注方式')
    }

    return finish(target, selection, pages, portRect, box, kind)
  }
}
