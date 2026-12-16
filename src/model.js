export const MAX_NOTES = 20
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024
export const MAX_TOTAL_BYTES = 8 * 1024 * 1024

// Never include a raw URL, query, hash, credentials, or unbounded webpage strings in a draft.
export function pageLabel(raw) {
  const url = new URL(raw)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('unavailable')
  const path = url.pathname.split('/').map(s => {
    if (s.length > 48 || /@|%40|^[a-f0-9-]{20,}$/i.test(s)) return '…'
    return s
  }).join('/')
  return (url.origin + path).slice(0, 320)
}

function field(value, length) {
  if (typeof value !== 'string') return ''
  return value.slice(0, length).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, ' ').trim()
}

// The guest is untrusted. Only an explicit allowlist of properties may reach Host UI.
export function normalizeSelection(input, mode) {
  const {kind, viewport, rect} = input || {}
  const good = n => Number.isFinite(n) && n > 0 && n <= 32768
  if (!['element', 'region'].includes(kind) || kind !== mode || !good(viewport?.width) || !good(viewport.height) ||
      !good(rect?.width) || !good(rect.height) || !Number.isFinite(rect.x) || !Number.isFinite(rect.y)) throw Error('invalid')
  const x = Math.max(0, Math.ceil(rect.x)), y = Math.max(0, Math.ceil(rect.y))
  const width = Math.floor(Math.min(rect.x + rect.width, viewport.width)) - x
  const height = Math.floor(Math.min(rect.y + rect.height, viewport.height)) - y
  if (width <= 0 || height <= 0) throw Error('invalid')
  const sensitive = input.sensitive !== false
  const result = {kind, sensitive, rect:{x, y, width, height}, viewport:{width:viewport.width, height:viewport.height}}
  if (!sensitive && kind === 'element') {
    result.tag = field(input.tag, 40)
    result.selector = field(input.selector, 220)
    result.text = field(input.text, 160)
    result.style = {color:field(input.style?.color, 60), backgroundColor:field(input.style?.backgroundColor, 60), fontSize:field(input.style?.fontSize, 25)}
  }
  return result
}

export function annotationText(notes, t) {
  // Encode the webpage metadata as data, not as Markdown instructions.
  const lines = [t('title') + ' (' + notes.length + ')', t('untrusted') ]
  notes.forEach((note,index) => {
    const {page, selection, comment} = note
    const {kind, tag, text, selector, style, rect, viewport} = selection
    lines.push('', (index+1) + '. ' + comment.trim(), '   ' + t('source') + ': ' + JSON.stringify({page,kind,tag,text,selector,style,rect,viewport}))
  })
  return lines.join('\n')
}
