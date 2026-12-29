// Spreadsheet preview adapter. The host draws cells with FortuneSheet on a canvas; only the
// native selection boxes, name box, formula bar and scrollbars are DOM. The cell mode reads a
// selection the user made natively in the sheet, so nothing here guesses cells from pixels.

const SHEET_A1 = /^\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?$/
const SHEET_MAX_ROWS = 1048576
const SHEET_MAX_COLS = 16384
const SHEET_TEXT_LIMIT = 160

function sheetPreview(target) {
  const root = target?.root
  if (!root || typeof root.querySelector !== 'function' || root.isConnected === false) return null
  const section = typeof root.matches === 'function' && root.matches('[data-excel-preview]') ? root : root.querySelector('[data-excel-preview]')
  const container = section?.querySelector('.fortune-container')
  if (!container || container.closest?.('[hidden],[inert],[aria-hidden="true"]')) return null
  if (container.clientWidth === 0 || container.clientHeight === 0) return null
  return container
}

function sheetClean(node, max) {
  return typeof node?.textContent === 'string'
    ? node.textContent.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, ' ').trim().slice(0, max) : ''
}

function sheetShown(node) {
  if (!node || node.isConnected === false) return false
  const style = getComputedStyle(node)
  const r=node.getBoundingClientRect()
  return node.checkVisibility?.({opacityProperty:true,visibilityProperty:true})!==false && !node.closest?.('[hidden],[inert]') &&
    style.display !== 'none' && style.visibility !== 'hidden' && style.opacity!=='0' && r.width>0 && r.height>0
}

// Box of a node in client coordinates, clipped to a clip element and rounded inwards.
function sheetClipRect(node, clip) {
  const r = node.getBoundingClientRect(), o = clip.getBoundingClientRect()
  const x = Math.max(0, Math.ceil(r.left), Math.ceil(o.left)), y = Math.max(0, Math.ceil(r.top), Math.ceil(o.top))
  const width = Math.floor(Math.min(r.right, o.right)) - x
  const height = Math.floor(Math.min(r.bottom, o.bottom)) - y
  return width > 0 && height > 0 ? {x, y, width, height} : null
}

function sheetColumnLabel(index) {
  let s = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

function sheetColumnIndex(label) {
  return label.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
}

// Mirror FortuneSheet getRangetxt: "A1", "A1:B2", optionally prefixed with a quoted sheet name.
function sheetParseA1(text) {
  const m = SHEET_A1.exec(text)
  if (m && (m[2][0]==='0' || m[4]?.[0]==='0')) return null
  if (!m) return null
  const c1 = sheetColumnIndex(m[1]), r1 = Number(m[2]) - 1
  const c2 = m[3] ? sheetColumnIndex(m[3]) : c1, r2 = m[4] ? Number(m[4]) - 1 : r1
  if (c1 < 0 || r1 < 0 || c2 < c1 || r2 < r1 || c2 >= SHEET_MAX_COLS || r2 >= SHEET_MAX_ROWS) return null
  return {r1, c1, r2, c2}
}

function sheetNameBox(container) {
  const box = container.querySelector('.fortune-name-box')
  if (!box || box.checkVisibility?.({opacityProperty:true,visibilityProperty:true})===false || box.closest?.('[hidden],[inert]')) return {text:'',missing:true}
  const text=box.textContent?.trim() || ''
  return {text:text.length<=96 && sheetClean(box,96)===text ? text : '',missing:false}
}

function sheetAddress(text) {
  const m=/^(?:(?:'((?:[^']|'')+)'|([^'!]+))!)?([^'!]+)$/.exec(text)
  if (!m) return null
  const prefix=m[1]?.replace(/''/g,"'") ?? m[2]
  if (prefix && (prefix.trim()!==prefix || prefix.length>60)) return null
  const range=sheetParseA1(m[3])
  return range && {...range,prefix}
}

function sheetActiveName(container) {
  const tabs=container.querySelectorAll('#fortune-sheettab-container .luckysheet-sheets-item-active .luckysheet-sheets-item-name')
  return tabs.length===1 && tabs[0].textContent?.length<=60 ? sheetClean(tabs[0],60) : ''
}

// A handle resting at the scroll offset is not a frozen split.
function sheetFrozen(container) {
  const split=(selector,axis,scroll)=>{
    const offset=parseFloat(container.querySelector(selector)?.style?.[axis])
    return Number.isFinite(offset) && offset>(scroll||0)+2
  }
  return {columns:split('.fortune-cols-freeze-handle','left',container.querySelector('.luckysheet-scrollbar-x')?.scrollLeft),
    rows:split('.fortune-rows-freeze-handle','top',container.querySelector('.luckysheet-scrollbar-y')?.scrollTop)}
}

// The read-only editor shows cell.f or a formatted value, not both. A literal beginning
// with = is also possible, so quote exactly what is shown without classifying or evaluating it.
function sheetFocus(container,options) {
  if (!options?.extractText) return ''
  const node=container.querySelector('#luckysheet-functionbox-cell')
  if (!node || node.closest?.('[hidden],[inert],[aria-hidden="true"]') || node.checkVisibility?.({opacityProperty:true,visibilityProperty:true})===false) return ''
  return sheetClean(node,SHEET_TEXT_LIMIT)
}

// The canvas the cells are painted on; its client box is the capture source.
function sheetSource(container, clipRect) {
  const canvas = container.querySelector('canvas.fortune-sheet-canvas')
  if (!canvas || !clipRect || !sheetShown(canvas)) return []
  const {left:x,top:y,width,height}=canvas.getBoundingClientRect()
  const bounds={x,y,width,height}
  const rect = {
    x: Math.max(bounds.x, clipRect.x), y: Math.max(bounds.y, clipRect.y),
    width: Math.min(bounds.x + bounds.width, clipRect.x + clipRect.width) - Math.max(bounds.x, clipRect.x),
    height: Math.min(bounds.y + bounds.height, clipRect.y + clipRect.height) - Math.max(bounds.y, clipRect.y)
  }
  return rect.width===clipRect.width && rect.height===clipRect.height ? [{node:canvas,rect,bounds}] : []
}

function sheetWithSources(container, rect) {
  const sources = sheetSource(container, rect)
  return sources.length ? {sources} : {}
}

// Everything a user may change between selection and capture.
function sheetStampState(container,options) {
  const area = container.querySelector('.fortune-cell-area')
  const x = container.querySelector('.luckysheet-scrollbar-x')
  const y = container.querySelector('.luckysheet-scrollbar-y')
  const frozen=sheetFrozen(container)
  return [
    sheetNameBox(container).text, x?.scrollLeft ?? '', y?.scrollTop ?? '',
    area?.clientWidth ?? '', area?.clientHeight ?? '', container.querySelectorAll('.luckysheet-sheets-item').length,sheetActiveName(container),
    ...(frozen.columns || frozen.rows ? [JSON.stringify(frozen)] : []),...(options?.extractText ? [sheetFocus(container,options)] : [])
  ].join('|')
}

export const sheetAdapter = {
  id: 'sheet',
  match(target) {
    // Only a mounted, visible FortuneSheet preview matches; the renderer id alone proves nothing.
    return sheetPreview(target) !== null
  },
  modes() { return ['cell', 'region'] },
  hint(target) {
    const container = sheetPreview(target)
    if (!container) return '当前预览不是可识别的电子表格。'
    if (sheetNameBox(container).missing) return '此表格预览未显示名称框，无法读取单元格地址。'
    const {columns, rows} = sheetFrozen(container)
    const frozen = columns && rows ? '已冻结行列' : columns ? '已冻结列' : rows ? '已冻结行' : ''
    return '先在表格中拖选单元格，再点“标注当前单元格”。' + (frozen ? '当前' + frozen + '，选区框按可见部分裁剪。' : '')
  },
  surface(target) {
    return sheetPreview(target)?.querySelector('.fortune-cell-area') ?? null
  },
  canCapture(target) {
    return sheetShown(sheetPreview(target)?.querySelector('canvas.fortune-sheet-canvas'))
  },
  stamp(target,options) {
    const container = sheetPreview(target)
    return container ? sheetStampState(container,options) : ''
  },
  select(target, gesture, options) {
    const container = sheetPreview(target)
    if (!container || !gesture) return null
    if (gesture.kind === 'region') return sheetRegion(target, container, gesture, options)
    if (gesture.kind === 'cell' || gesture.kind === 'element') return sheetCells(target, container, options)
    return null
  }
}

// Pixel fallback over the gesture rectangle. The grid lives on a canvas, so cell addresses
// are unknown here and never guessed.
function sheetRegion(target, container, gesture, options) {
  const area = container.querySelector('.fortune-cell-area')
  const g = gesture.rect
  if (!area || !g || !(g.width > 0 && g.height > 0)) return null
  const base = area.getBoundingClientRect()
  // Clip the gesture to the cell area on all four sides, rounding inwards.
  const x = Math.max(0, Math.ceil(g.x), Math.ceil(base.left)), y = Math.max(0, Math.ceil(g.y), Math.ceil(base.top))
  const rect = {
    x, y,
    width: Math.floor(Math.min(g.x + g.width, base.right)) - x,
    height: Math.floor(Math.min(g.y + g.height, base.bottom)) - y
  }
  if (rect.width <= 0 || rect.height <= 0) return null
  return {
    kind: 'region', space: 'client', rect,
    sheet:sheetActiveName(container) || undefined,
    position: {x: x - base.left, y: y - base.top, width: rect.width, height: rect.height},
    warning: '表格按像素框选，未解析单元格地址；需要精确单元格请在表格中直接拖选后再标注。',
    ...sheetWithSources(container, rect)
  }
}

// Read the native selection FortuneSheet drew: name box text plus the selection box geometry.
function sheetCells(target, container, options) {
  const area = container.querySelector('.fortune-cell-area')
  if (!area) return null
  const box = sheetNameBox(container)
  if (box.missing) return null
  const parsed = sheetAddress(box.text)
  if (!parsed) return null
  const active=sheetActiveName(container)
  if (active && parsed.prefix && active!==parsed.prefix) return {kind:'cell',warning:'名称框与当前工作表不一致，请重新选取。'}
  // The dashed copy outline may point to an earlier selection. Never use it.
  const boxes = Array.from(area.querySelectorAll('#luckysheet-cell-selected-boxs .luckysheet-cell-selected')).filter(sheetShown)
  if (boxes.length>1) return {kind:'cell',warning:'请只选择一个连续区域，或改用框选。'}
  const focus = container.querySelector('.luckysheet-cell-selected-focus')
  const single = parsed.r1===parsed.r2 && parsed.c1===parsed.c2
  const nodes = boxes.length ? boxes : (single && sheetShown(focus) ? [focus] : [])
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const node of nodes) {
    const r = sheetClipRect(node, area)
    if (!r) continue
    left = Math.min(left, r.x); top = Math.min(top, r.y)
    right = Math.max(right, r.x + r.width); bottom = Math.max(bottom, r.y + r.height)
  }
  if (!(right > left && bottom > top)) return null
  const base = area.getBoundingClientRect()
  const rect = {x: left, y: top, width: right - left, height: bottom - top}
  const {r1, c1, r2, c2} = parsed
  const cells = r1 === r2 && c1 === c2 ? sheetColumnLabel(c1) + (r1 + 1)
    : sheetColumnLabel(c1) + (r1 + 1) + ':' + sheetColumnLabel(c2) + (r2 + 1)
  const sheet = active || parsed.prefix
  const {columns, rows} = sheetFrozen(container)
  const details = {行数: r2 - r1 + 1, 列数: c2 - c1 + 1}
  if (r1 === r2 && c1 === c2) { details.行 = r1 + 1; details.列 = sheetColumnLabel(c1) }
  // Only a single-cell selection may carry the focus cell's displayed text, and only when asked.
  const value = single ? sheetFocus(container, options) : ''
  if (value.startsWith('=')) details.公式栏原文=value
  const warnings = []
  if (container.closest?.('[data-excel-preview]')?.querySelector('[data-excel-formula-warning]')) warnings.push('工作簿含公式，显示的是保存时的结果，未重新计算。')
  if (columns || rows) warnings.push('表格含冻结窗格，选区框按可见部分裁剪。')
  return {
    kind: 'cell', space: 'client', rect,
    position: {x: left - base.left, y: top - base.top, width: rect.width, height: rect.height},
    cells, ...(sheet ? {sheet} : {}), details,
    ...(value ? {valueSource:'单格公式栏所示内容（未计算）'} : {}),
    ...(value && !value.startsWith('=') ? {text:value} : {}),
    ...(single && options?.extractText && options.includeContext && value && !value.startsWith('=')
      ? {context:('选区 '+cells+'；焦点格 '+value).slice(0,options.contextLength ?? 100)} : {}),
    ...(warnings.length ? {warning: warnings.join(' ')} : {}),
    ...sheetWithSources(container, rect)
  }
}
