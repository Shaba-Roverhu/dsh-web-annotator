// Code, plain-text and rendered Markdown selection adapter for the document preview sidebar.
// Selectors follow the installed documentpreview, code-viewer and markdown primitives
// (0.4.0 RCs and 0.4.1-alpha.1): legacy [data-textpreview-plain] rows, the CodeMirror 6 .cm-* structure that
// mounts .cm-editor inside the viewer's editor div, and [data-document-markdown]. The
// adapter reads only what the connected DOM exposes; it never reaches editor state,
// Markdown source offsets or host internals.

// Chrome that must never be selected or read. The CodeMirror line-number gutter is
// deliberately absent: it carries aria-hidden=true but its number cells stay clickable.
const textExcludeSelector = [
  '[data-textpreview-path]', '[data-document-viewer-menu]', '[data-textpreview-tool]',
  '[data-textpreview-reload-now]', '[data-textpreview-retry]', '[data-textpreview-more]',
  '[data-textpreview-mark]', '[data-document-loading]',
  '.cm-panels', '.cm-announced', '.cm-cursorLayer', '.cm-selectionLayer', '.cm-focusGap', '.cm-widgetBuffer',
  '[data-code-block-banner]', '[data-text-interaction-exclude]', 'button', 'input', 'textarea',
  'select', 'a[href]', '[hidden]', '[inert]', '.sr-only', '.katex-mathml'
].join(',')

const textMaxChars = 4000
const textMaxNodes = 4000

function textIsElement(node) {
  return node !== null && typeof node === 'object' && node.nodeType === 1
}

function textUnionRect(rects) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const r of rects) {
    if (!r) continue
    left = Math.min(left, r.left); top = Math.min(top, r.top)
    right = Math.max(right, r.right); bottom = Math.max(bottom, r.bottom)
  }
  return right > left && bottom > top ? {left, top, right, bottom, width:right - left, height:bottom - top} : null
}

function textClampRect(rect, bounds) {
  if (!rect || !bounds) return rect
  const left = Math.max(rect.left, bounds.left), top = Math.max(rect.top, bounds.top)
  const right = Math.min(rect.right, bounds.right), bottom = Math.min(rect.bottom, bounds.bottom)
  return right > left && bottom > top ? {left, top, right, bottom, width:right - left, height:bottom - top} : null
}

function textClean(value, limit) {
  return value.replace(/\u0000/gu, '').replace(/[\u00ad\u200b\u200c\u200d\u2060\ufeff]/gu, '')
    .replace(/[\u202a-\u202e\u2066-\u2069]/gu, '').slice(0, limit)
}

function textInView(node) {
  const doc = node.ownerDocument || (typeof document !== 'undefined' ? document : null)
  const view = doc && doc.defaultView
  if (view && typeof view.getComputedStyle === 'function') {
    const style = view.getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
  }
  if (typeof node.checkVisibility === 'function') return node.checkVisibility({opacityProperty:true, visibilityProperty:true})
  return true
}

function textExcluded(el, root) {
  if (!textIsElement(el) || el === root) return false
  if (typeof el.closest === 'function') {
    const hit = el.closest(textExcludeSelector)
    if (hit && hit !== root && root.contains(hit)) return true
  }
  // aria-hidden marks decorative spans and the editor gutter; only the gutter is allowed.
  if (el.closest('[aria-hidden=true]') && !el.closest('.cm-gutters')) return true
  if (el.hasAttribute && el.hasAttribute('hidden')) return true
  return false
}

function textInGutter(el) {
  return textIsElement(el) && typeof el.closest === 'function' && el.closest('.cm-gutters') !== null
}

// Walk text nodes inside root in document order, bounded, skipping excluded chrome
// and hidden nodes. Detached copies are never inspected because they report hidden.
function textNodes(root, limit) {
  const doc = root.ownerDocument
  if (!doc || typeof doc.createTreeWalker !== 'function') return []
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */, {
    acceptNode(node) {
      const parent = node.parentElement
      if (!parent) return 2 /* REJECT */
      if (textExcluded(parent, root) || !textInView(parent)) return 2
      return 1 /* ACCEPT */
    }
  })
  const out = []
  const cap = limit || textMaxNodes
  for (let node = walker.nextNode(); node && out.length < cap; node = walker.nextNode()) out.push(node)
  return out
}

function textVisibleText(el, root, limit) {
  if (!textIsElement(el)) return ''
  let text = ''
  for (const node of textNodes(el, limit)) {
    text += node.data
    if (text.length > textMaxChars) break
  }
  return textClean(text, textMaxChars)
}

// Read the text of a connected DOM range by walking the live nodes between its ends,
// clipped to the range offsets. Nothing is cloned, and the walk is bounded.
function textRangeText(range, root) {
  if (!range || range.collapsed) return ''
  const start = range.startContainer, end = range.endContainer
  if (start.nodeType !== 3 || end.nodeType !== 3) return ''
  let text = ''
  if (start === end) return textClean(start.data.slice(range.startOffset, range.endOffset), textMaxChars)
  text = start.data.slice(range.startOffset)
  let count = 0
  // Advance to the next text node in document order inside root.
  const doc = start.ownerDocument
  if (!doc || typeof doc.createTreeWalker !== 'function') return ''
  const walker = doc.createTreeWalker(root, 4, {
    acceptNode(candidate) {
      const parent = candidate.parentElement
      if (!parent) return 2
      if (textExcluded(parent, root) || !textInView(parent)) return 2
      return 1
    }
  })
  let reached = false
  if ('currentNode' in walker) { walker.currentNode=start; reached=true }
  let row = start.parentElement.closest(textRowSelector)
  for (let candidate = walker.nextNode(); candidate; candidate = walker.nextNode()) {
    if (count++ > textMaxNodes) break
    if (!reached) { if (candidate === start) reached = true; continue }
    // DOM blocks do not always carry a newline. Keep neighbouring blocks distinct, not inline styles.
    const nextRow = candidate.parentElement.closest(textRowSelector)
    if (nextRow && row && nextRow!==row && !row.contains(nextRow) && !nextRow.contains(row)) {
      // Empty CodeMirror lines have no text node. Count their mounted blocks, not gutter numbers.
      if (row.matches('.cm-line') && nextRow.matches('.cm-line')) {
        let line = row
        do {
          text += '\n'
          line = line.nextElementSibling
          if (!line?.matches('.cm-line') || !textInView(line) || textExcluded(line, root)) return ''
          if (text.length >= textMaxChars) return textClean(text, textMaxChars)
        } while (line !== nextRow)
      } else if (!text.endsWith('\n')) text += '\n'
      row = nextRow
    }
    if (candidate === end) { text += end.data.slice(0, range.endOffset); break }
    text += candidate.data
    if (text.length > textMaxChars) break
  }
  return textClean(text, textMaxChars)
}

// A DOM Range is usable only when both ends are text nodes inside the root and
// outside excluded chrome; a selection must not cross into hidden or chrome regions.
function textRangeInRoot(range, root) {
  if (!range || range.collapsed) return null
  const start = range.startContainer, end = range.endContainer
  if (!start || !end || start.nodeType !== 3 || end.nodeType !== 3) return null
  const startEl = start.parentElement, endEl = end.parentElement
  if (!startEl || !endEl || !root.contains(startEl) || !root.contains(endEl)) return null
  if (textExcluded(startEl, root) || textExcluded(endEl, root) || !textInView(startEl) || !textInView(endEl)) return null
  return range
}

function textCmCellForLine(cmLine, editor) {
  // CodeMirror numbers gutter cells by their own text; match a rendered line to the
  // cell that shares its top band: a wrapped (lineWrapping) line is taller than one
  // cell, so the line's first visual row names it, never its middle.
  if (!cmLine || !editor) return null
  const numberGutter = editor.querySelector('.cm-lineNumbers')
  if (!numberGutter) return null
  const gutters = numberGutter.querySelectorAll('.cm-gutterElement')
  if (!gutters.length) return null
  const lineRect = cmLine.getBoundingClientRect()
  if (!(lineRect.height > 0)) return null
  let best = null, bestDistance = Infinity
  for (const cell of gutters) {
    const r = cell.getBoundingClientRect()
    if (!(r.height > 0)) continue
    // The cell must cover the line's top edge; a cell lower down belongs to a
    // later line, however close its middle is.
    if (r.top > lineRect.top + 1 || r.bottom < lineRect.top) continue
    const distance = Math.abs(r.top - lineRect.top)
    // CodeMirror keeps an invisible width spacer in the number gutter.
    if (distance <= 1 && distance < bestDistance && textInView(cell)) { bestDistance = distance; best = cell }
  }
  return best
}

function textCmLineNumber(cmLine, editor) {
  const value = Number(textCmCellForLine(cmLine, editor)?.textContent)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

// Resolve the visible CodeMirror line that a gutter cell numbers.
function textCmLineForCell(cell, editor) {
  const r = cell.getBoundingClientRect()
  if (!(r.height > 0)) return null
  const lines = editor.querySelectorAll('.cm-line')
  for (const line of lines) {
    const lr = line.getBoundingClientRect()
    if (Math.abs(lr.top - r.top) <= 1 && textInView(line) && textCmCellForLine(line, editor) === cell) return line
  }
  return null
}

function textMdCodeBlockOf(node) {
  const el = textIsElement(node) ? node : node.parentElement
  return el && el.closest ? el.closest('.md-code-block, [data-code-block-content]') : null
}

function textMdLineNumber(node, block) {
  // Markdown fences render lines as span.line siblings separated by newline text nodes.
  const el = textIsElement(node) ? node : node.parentElement
  if (!el || !block) return null
  const line = el.closest('span.line')
  if (!line || !block.contains(line)) return null
  const content = block.matches('[data-code-block-content]') ? block : block.querySelector('[data-code-block-content]')
  if (!content) return null
  const lines = content.querySelectorAll('span.line')
  const index = Array.prototype.indexOf.call(lines, line)
  return index >= 0 ? index + 1 : null
}

// KaTeX containers are rows too (range-to-markdown.ts:126 treats .katex-display as a
// block boundary), so a formula can be hit and located like a paragraph.
const textRowSelector = '[data-textpreview-line], .cm-line, span.line, p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, .katex-display, .katex'

// Markdown block containers the installed primitives emit (0.4.0-rc.1 render.tsx:
// createElement(`h${depth}`) for headings, div.tableScroll|md-table-wide > table >
// thead/tbody > tr > th/td for tables, CodeBlock.tsx `.md-code-block` for fences).
// KaTeX (katex.tsx) emits `.katex-display` (block) or `.katex` (inline) holding a
// `.katex-mathml` (aria-hidden, with annotation[encoding="application/x-tex"])
// and a `.katex-html` visual copy. The adapter reads only what the DOM exposes.
const textMdBlockSelector = 'h1, h2, h3, h4, h5, h6, table, .md-code-block, .katex-display, [data-code-block-content], pre'
const textMdTableContainer = 'table'
const textMathSelector = '.katex-display, .katex'

// The scope whose rows share one numbering: the plain renderer may load several
// pages (`[data-textpreview-page]` siblings under `[data-textpreview-plain]`,
// TextBody.tsx:15-31), so totals and context must span pages, not one page.
function textNumberedScope(row, root) {
  if (!row) return null
  const plain = row.closest('[data-textpreview-plain]')
  if (plain && root.contains(plain)) return plain
  return row.closest('.cm-content, [data-code-block-content], [data-document-markdown]') || root
}

// Heading depth from the tag name only; never from text content.
function textHeadingDepth(el) {
  if (!textIsElement(el) || !/^h[1-6]$/i.test(el.localName || el.tagName || '')) return null
  return Number((el.localName || el.tagName).slice(1))
}

// Table coordinates: 1-based row index within the table (header rows first) and
// 1-based column index among the row's th/td cells. Both come from DOM order.
function textTableCell(cell) {
  if (!textIsElement(cell)) return null
  const row = cell.parentElement && cell.parentElement.closest('tr')
  if (!row) return null
  const table = row.closest(textMdTableContainer)
  if (!table) return null
  const rows = table.querySelectorAll('tr')
  const rowIndex = Array.prototype.indexOf.call(rows, row)
  const cells = Array.prototype.filter.call(row.children, c => textIsElement(c) && /^(td|th)$/i.test(c.localName || c.tagName || ''))
  const colIndex = cells.indexOf(cell)
  if (rowIndex < 0 || colIndex < 0) return null
  const head = row.parentElement && row.parentElement.closest('thead') !== null
  return {row:rowIndex + 1, column:colIndex + 1, head}
}

// Formula location. The TeX source is read only from KaTeX's own annotation and
// cleaned; the visual .katex-html copy is never quoted as the formula.
function textMathInfo(node,read=false) {
  const el = textIsElement(node) ? node : node && node.parentElement
  const math = el && el.closest ? el.closest(textMathSelector) : null
  if (!math) return null
  const display = math.classList && math.classList.contains('katex-display') || !!math.closest('.katex-display')
  const annotation = read && math.querySelector?.('annotation[encoding="application/x-tex"]')
  const tex = annotation && typeof annotation.textContent === 'string' ? textClean(annotation.textContent, 400) : ''
  return {display, tex}
}

// Semantic Markdown location for a row: heading depth, table cell, code fence or
// formula. Prose numbering describes rendered paragraphs, not Markdown source lines.
function textMdSemantic(row, root) {
  if (!row || !root || !root.contains(row)) return null
  const heading = row.closest && row.closest('h1, h2, h3, h4, h5, h6')
  if (heading && root.contains(heading)) return {位置:'Markdown 标题', 标题层级:textHeadingDepth(heading)}
  const cell = row.closest && row.closest('td, th')
  if (cell && root.contains(cell)) {
    const at = textTableCell(cell)
    if (at) return {位置:'Markdown 表格', 表格行:at.row, 表格列:at.column, 表头:at.head}
  }
  const block = textMdCodeBlockOf(row)
  if (block && root.contains(block)) return {位置:'Markdown 代码块'}
  const math = textMathInfo(row)
  if (math) return {位置:math.display ? 'Markdown 块级公式' : 'Markdown 行内公式'}
  const p=row.closest?.('p'), md=p?.closest('[data-document-markdown]')
  if (md && root.contains(md)) {
    const index=Array.from(md.querySelectorAll('p')).filter(el=>!textExcluded(el,root)).indexOf(p)
    if (index>=0) return {渲染段落:index+1}
  }
  return null
}

// Merge semantic location into details without overriding an existing value.
function textApplySemantic(details, row, root) {
  const semantic = textMdSemantic(row, root)
  if (!semantic) return details
  for (const key of Object.keys(semantic)) if (details[key] === undefined) details[key] = semantic[key]
  return details
}

// The formula text, only when the whole formula is the hit: TeX from the
// annotation, never the rendered glyph copy.
function textMathText(row) {
  const info = textMathInfo(row,true)
  return info && info.tex ? info.tex : ''
}

function textRowNumber(row, root) {
  if (!row) return null
  const line = row.closest('[data-textpreview-line]')
  if (line) return Number(line.getAttribute('data-textpreview-line')) || null
  if (row.matches('.cm-line')) return textCmLineNumber(row, row.closest('.cm-editor'))
  const block = textMdCodeBlockOf(row)
  if (block) return textMdLineNumber(row, block)
  return null
}

function textDetailsLine(line, column, total) {
  const details = {}
  if (Number.isFinite(line)) details.行 = line
  if (Number.isFinite(column)) details.列 = column
  if (Number.isFinite(total)) details.总行数 = total
  return details
}

function textTotalLines(scope) {
  if (!scope) return null
  if (scope.matches('[data-textpreview-plain]')) return null // the host may have loaded only some pages
  if (scope.matches('.cm-content')) return null // virtualized: rendered lines are not the document
  // Several pages may be loaded under one plain container; only a single fenced
  // block or Markdown document exposes a countable set of rows.
  if (scope.querySelectorAll('[data-textpreview-page]').length > 1) return null
  if (scope.matches('[data-document-markdown]')) return null
  const lines = scope.querySelectorAll('span.line')
  return lines.length || null
}

// Column is the 1-based code-unit offset inside the row's visible text; null when the
// container is not a text node of that row.
function textColumnOf(container, offset, root) {
  if (!container || container.nodeType !== 3) return null
  const row = container.parentElement && container.parentElement.closest(textRowSelector)
  if (!row || !root.contains(row)) return null
  let column = 1
  for (const node of textNodes(row)) {
    if (node === container) return column + offset
    column += node.length ?? node.data.length
  }
  return null
}

// Rows touched by a range: the row holding its start and, when the range spans rows,
// the last row holding text before its end.
function textRangeRows(range, root) {
  const startRow = range.startContainer.parentElement.closest(textRowSelector)
  const endRow = range.endContainer.parentElement.closest(textRowSelector)
  if (!startRow || !root.contains(startRow)) return null
  return {startRow, endRow: endRow && root.contains(endRow) ? endRow : startRow}
}

function textScopeOf(node, root) {
  const el = textIsElement(node) ? node : node && node.parentElement
  if (!el) return null
  return textNumberedScope(el, root) || el.closest('.cm-content, [data-code-block-content], [data-document-markdown]') || root
}

// Collect up to maxLines visible rows of context around an anchor row, bounded by length.
function textContextLines(anchor, root, length, maxLines) {
  if (!anchor || !root.contains(anchor)) return null
  // Context spans every loaded page of the plain renderer, so a row at a page
  // boundary keeps its neighbours; other scopes are single blocks.
  const scope = textNumberedScope(anchor, root) || anchor.closest('.cm-content, [data-code-block-content], [data-document-markdown]') || root
  // Search structural rows, not the first 400 lines' text. Read only neighbours of the anchor.
  const lines = Array.from(scope.querySelectorAll(textRowSelector)).filter(el=>!textExcluded(el,root))
  const index = lines.indexOf(anchor)
  if (index < 0) return null
  const start = Math.max(0, index - maxLines), end = Math.min(lines.length, index + maxLines + 1)
  const parts = []
  let total = 0
  for (const line of lines.slice(start, end)) {
    const text = textVisibleText(line, root).replace(/\n+$/u, '')
    if (text) { parts.push(text); total += text.length + 1 }
    if (total > length) break
  }
  return textClean(parts.join('\n'), length) || null
}

function textKindOf(root) {
  if (root.querySelector('.cm-editor')) return 'code'
  if (root.querySelector('[data-textpreview-plain]')) return 'text'
  if (root.querySelector('[data-document-markdown]')) return 'markdown'
  return null
}

// Rows that intersect a client rect, bounded to the rows the surface renders.
function textRegionRows(root, client) {
  const rows = root.querySelectorAll('[data-textpreview-line], .cm-line, span.line')
  const hits = []
  let count = 0
  for (const row of rows) {
    if (count++ > textMaxNodes) break
    if (textExcluded(row, root)) continue
    const r = row.getBoundingClientRect()
    if (!(r.width > 0) || !(r.height > 0)) continue
    if (r.left < client.right && r.right > client.left && r.top < client.bottom && r.bottom > client.top) hits.push(row)
  }
  return hits
}

// A region is geometric: never quote text outside it, even on a partially covered line.
function textRegionText(root, client, rows) {
  const parts=[]
  let previous
  let remaining=textMaxChars
  for (const row of rows.slice(0,400)) {
    const box=row.getBoundingClientRect()
    if (box.left<client.left || box.top<client.top || box.bottom>client.bottom || box.right>client.right) continue
    // Unlike the legacy plain-text renderer, CodeMirror does not append a newline to rows.
    if (parts.length && row.matches('.cm-line')) {
      if (previous.nextElementSibling !== row) return undefined
      parts.push('\n'); remaining--
    }
    previous=row
    const text=textVisibleText(row,root).slice(0,remaining)
    parts.push(text); remaining-=text.length
    if (remaining<=0) break
  }
  return parts.join('') || undefined
}

function textRegionLines(root, rows) {
  const numbers = []
  for (const row of rows) {
    const number = textRowNumber(row, root)
    if (number !== null && !numbers.includes(number)) numbers.push(number)
  }
  if (!numbers.length) return null
  numbers.sort((a, b) => a - b)
  return {行:numbers[0], 结束行:numbers[numbers.length - 1]}
}

function textSelectionRect(client, rootRect) {
  return {
    rect:{x:client.left, y:client.top, width:client.width, height:client.height},
    position:{x:client.left - rootRect.left, y:client.top - rootRect.top, width:client.width, height:client.height}
  }
}

export const textAdapter = {
  id:'text',
  // The selectable surface inside the preview body: the CodeMirror scroller (gutter
  // included), the plain rows or the Markdown container. Copy buttons, toolbars and
  // panels are excluded by textExcludeSelector. Returns null when the body holds no surface.
  surface(target) {
    const root = target && target.root
    if (!textIsElement(root)) return null
    if (typeof root.querySelector !== 'function') return null
    return root.querySelector('.cm-scroller') || root.querySelector('[data-textpreview-plain]') ||
      root.querySelector('[data-document-markdown]') || null
  },
  match(target) {
    const root = target && target.root
    if (!textIsElement(root) || typeof root.querySelector !== 'function') return false
    return textKindOf(root) !== null
  },
  modes() {
    return ['element', 'region', 'text']
  },
  hint(target) {
    const kind = target && textIsElement(target.root) ? textKindOf(target.root) : null
    if (kind === 'code') return (target.type || '代码')+'：点选行或行号、拖选文字，或框选区域；行号来自代码查看器。'
    if (kind === 'markdown') return 'Markdown：点选段落或代码块，拖选渲染后的文字；不还原 Markdown 源格式'
    return '文本：点选行或拖选文字，行号为真实源行'
  },
  canCapture() {
    // Text surfaces expose no canvas, img or video source.
    return false
  },
  stamp(target) {
    const root = target && target.root
    if (!textIsElement(root)) return null
    const body = root.closest('[data-dockkit-content]') || root
    const self = selector => root.matches && root.matches(selector) ? root : null
    const preview = root.querySelector('[data-document-preview]') || self('[data-document-preview]')
    const state = root.querySelector('[data-textpreview-state]') || self('[data-textpreview-state]')
    const parts = [body.getAttribute && body.getAttribute('data-dockkit-content'), preview && preview.getAttribute('data-document-preview'), state && state.getAttribute('data-textpreview-state')]
    return parts.filter(Boolean).join('|') || null
  },
  select(target, gesture, options) {
    const body = target?.root
    // Status paragraphs, find controls and the copy toolbar are not part of the file.
    const root = body?.querySelector?.('.cm-scroller') || body
    if (!textIsElement(root) || !gesture || typeof gesture !== 'object') return null
    const mode = gesture.kind
    if (!['element', 'region', 'text'].includes(mode)) return null
    const rootRect = root.getBoundingClientRect()
    const bounds = textClampRect(rootRect, rootRect)
    if (!bounds) return null
    const renderer = textKindOf(body) || target.renderer || 'text'
    const extract = !(options && options.extractText === false)
    let selection = null
    if (mode === 'region') selection = textSelectRegion(root, rootRect, bounds, gesture, renderer, options, extract)
    else if (mode === 'element') selection = textSelectElement(root, rootRect, bounds, gesture, renderer, options, extract)
    else selection = textSelectText(root, rootRect, bounds, gesture, renderer, options, extract)
    if (selection) {
      selection.space = 'client'
      const port=root.querySelector('.cm-scroller') || root
      const base=port.getBoundingClientRect()
      const p=selection.position
      p.x=selection.rect.x-base.left+(port.scrollLeft||0)
      p.y=selection.rect.y-base.top+(port.scrollTop||0)
      const w=port.scrollWidth, h=port.scrollHeight
      if (w>0 && h>0 && p.x>=0 && p.y>=0 && p.x+p.width<=w && p.y+p.height<=h)
        selection.normalized={x:p.x/w,y:p.y/h,width:p.width/w,height:p.height/h}
    }
    return selection
  }
}

function textSelectRegion(root, rootRect, bounds, gesture, renderer, options, extract) {
  const rect = gesture.rect
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null
  const client = textClampRect({left:rect.x, top:rect.y, right:rect.x + rect.width, bottom:rect.y + rect.height}, bounds)
  if (!client) return null
  const selection = {kind:'region', ...textSelectionRect(client, rootRect)}
  const rows = textRegionRows(root, client)
  const lines = textRegionLines(root, rows)
  if (lines) selection.details = lines
  if (renderer) selection.details = {...(selection.details || {}), 渲染:renderer}
  if (!rows.length) {
    selection.warning = '区域内没有可定位的文本行，仅记录位置'
    return selection
  }
  if (extract) {
    selection.text = textRegionText(root, client, rows)
    if (!selection.text) selection.warning='只记录位置；如需原文，请使用文本标注。'
  }
  return selection
}

// Resolve the hit element to the closest meaningful row: a text row, a code line, a
// Markdown block or paragraph. Falls back to the element itself.
function textHitRow(el, root) {
  if (el.matches('.cm-gutterElement')) return el
  const row = el.closest(textRowSelector + ', pre, [data-code-block-content]')
  if (row && root.contains(row) && !textExcluded(row, root)) return row
  return null
}

function textSelectElement(root, rootRect, bounds, gesture, renderer, options, extract) {
  const el = gesture.element
  if (!textIsElement(el) || !root.contains(el)) return null
  if (textInGutter(el)) {
    // Line-number gutter: map the clicked cell to the visible code line it numbers.
    const client = textClampRect(el.getBoundingClientRect(), bounds)
    if (!client) return null
    const editor = el.closest('.cm-editor')
    const cell = el.matches('.cm-gutterElement') ? el : null
    const line = cell && editor ? textCmLineForCell(cell, editor) : null
    if (!line) return null
    const details = textDetailsLine(textCmLineNumber(line, editor), null, null)
    details.编辑器 = 'CodeMirror'
    if (renderer) details.渲染 = renderer
    const selection = {kind:'element', ...textSelectionRect(client, rootRect), details,
      warning:'点选的是行号栏，按可见正文行定位'}
    if (extract) {
      const text = textVisibleText(line, root)
      if (text) selection.text = text
    }
    return selection
  }
  if (textExcluded(el, root)) return null
  const hit = textHitRow(el, root)
  if (!hit) return null
  const client = textClampRect(hit.getBoundingClientRect(), bounds)
  if (!client) return null
  const selection = {kind:'element', ...textSelectionRect(client, rootRect)}
  const number = textRowNumber(hit, root)
  const total = textTotalLines(textScopeOf(hit, root))
  const details = textDetailsLine(number, null, total)
  if (hit.matches('.cm-line')) details.编辑器 = 'CodeMirror'
  textApplySemantic(details, hit, root)
  if (renderer) details.渲染 = renderer
  selection.details = details
  if (extract) {
    // A formula reports its TeX source from the KaTeX annotation, never the glyph copy.
    const text = textMathText(hit) || textVisibleText(hit, root)
    if (text) selection.text = text
  }
  if (extract && options && options.includeContext) {
    const context = textContextLines(hit, root, options.contextLength || 400, 2)
    if (context) selection.context = context
  }
  if (hit.matches('.cm-line') && number === null) selection.warning = '编辑器未显示行号，无法给出真实行号'
  return selection
}

function textSelectText(root, rootRect, bounds, gesture, renderer, options, extract) {
  const range = textRangeInRoot(gesture.range, root)
  if (!range) return null
  const rects = typeof range.getClientRects === 'function' ? Array.from(range.getClientRects()) : []
  const client = textClampRect(textUnionRect(rects), bounds)
  if (!client) return null
  const selection = {kind:'text', ...textSelectionRect(client, rootRect)}
  // Text is read only when asked for; geometry and line numbers never need it.
  if (extract) {
    const text = textRangeText(range, root)
    if (!text) return null
    selection.text = text
  }
  const rows = textRangeRows(range, root)
  if (!rows) return selection
  const startLine = textRowNumber(rows.startRow, root)
  const endLine = textRowNumber(rows.endRow, root)
  const column = textColumnOf(range.startContainer, range.startOffset, root)
  const endColumn = textColumnOf(range.endContainer, range.endOffset, root)
  const details = textDetailsLine(startLine, column, textTotalLines(textScopeOf(rows.startRow, root)))
  if (rows.endRow !== rows.startRow) {
    // A multi-line selection: report the end line, and its column only when it is known.
    if (endLine !== null) details.结束行 = endLine
    if (Number.isFinite(endColumn)) details.结束列 = endColumn
  } else if (Number.isFinite(column) && Number.isFinite(endColumn)) {
    details.结束列 = endColumn
  }
  if (rows.startRow.matches('.cm-line')) details.编辑器 = 'CodeMirror'
  textApplySemantic(details, rows.startRow, root)
  if (renderer) details.渲染 = renderer
  selection.details = details
  if (extract && options && options.includeContext) {
    const context = textContextLines(rows.startRow, root, options.contextLength || 400, 2)
    if (context) selection.context = context
  }
  if (rows.startRow.matches('.cm-line') && startLine === null) selection.warning = '编辑器未显示行号，无法给出真实行号'
  return selection
}
