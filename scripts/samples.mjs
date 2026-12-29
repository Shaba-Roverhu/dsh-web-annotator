#!/usr/bin/env node
// Generate privacy-free sample documents for adapter verification.
// Pure Node, no dependencies, no network, deterministic bytes.
// Usage: node scripts/samples.mjs <new-directory>   (the directory must not exist yet)
import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

// ---------- ZIP: store method, UTF-8 names, fixed timestamp ----------
const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
export function crc32(bytes) {
  let c = 0xffffffff
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const TIME = 12 << 11, DATE = (2026 - 1980) << 9 | 1 << 5 | 1

/** Build a ZIP archive from [name, data] pairs using the store method. */
export function zip(entries) {
  const local = [], central = []
  let offset = 0
  for (const [name, data] of entries) {
    const nameBytes = Buffer.from(name, 'utf8'), bytes = Buffer.from(data), crc = crc32(bytes)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x0800, 6)
    header.writeUInt16LE(0, 8); header.writeUInt16LE(TIME, 10); header.writeUInt16LE(DATE, 12)
    header.writeUInt32LE(crc, 14); header.writeUInt32LE(bytes.length, 18); header.writeUInt32LE(bytes.length, 22)
    header.writeUInt16LE(nameBytes.length, 26)
    local.push(header, nameBytes, bytes)
    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(0x0800, 8)
    dir.writeUInt16LE(0, 10); dir.writeUInt16LE(TIME, 12); dir.writeUInt16LE(DATE, 14)
    dir.writeUInt32LE(crc, 16); dir.writeUInt32LE(bytes.length, 20); dir.writeUInt32LE(bytes.length, 24)
    dir.writeUInt16LE(nameBytes.length, 28); dir.writeUInt32LE(offset, 42)
    central.push(dir, nameBytes)
    offset += header.length + nameBytes.length + bytes.length
  }
  const centralBytes = Buffer.concat(central), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBytes.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, centralBytes, end])
}

// ---------- Images ----------
const adler = bytes => {
  let a = 1, b = 0
  for (const v of bytes) { a = (a + v) % 65521; b = (b + a) % 65521 }
  return ((b << 16) | a) >>> 0
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type, 'ascii'), data]), crc = Buffer.alloc(4)
  len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
function zlibStore(raw) {
  const parts = [Buffer.from([0x78, 0x01])]
  for (let i = 0; i < raw.length; i += 65535) {
    const slice = raw.subarray(i, i + 65535), head = Buffer.alloc(5)
    head[0] = i + 65535 >= raw.length ? 1 : 0
    head.writeUInt16LE(slice.length, 1); head.writeUInt16LE(slice.length ^ 0xffff, 3)
    parts.push(head, slice)
  }
  const sum = Buffer.alloc(4); sum.writeUInt32BE(adler(raw))
  parts.push(sum)
  return Buffer.concat(parts)
}
/** Deterministic test pattern: RGB checkerboard with a dark border. */
export function pattern(width, height) {
  const out = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const edge = x < 4 || y < 4 || x >= width - 4 || y >= height - 4
    const cell = ((x >> 4) + (y >> 4)) & 1, i = (y * width + x) * 3
    out[i] = edge ? 40 : cell ? 90 : 220
    out[i + 1] = edge ? 60 : cell ? 140 : 230
    out[i + 2] = edge ? 120 : cell ? 200 : 250
  }
  return out
}
/** 8-bit RGB PNG, no filtering. */
export function png(width, height) {
  const rgb = pattern(width, height), raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1)
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlibStore(raw)), pngChunk('IEND', Buffer.alloc(0))])
}
/** 24-bit uncompressed BMP. */
export function bmp(width, height) {
  const rowSize = Math.ceil(width * 3 / 4) * 4, pixelOffset = 54, size = pixelOffset + rowSize * height
  const head = Buffer.alloc(54)
  head.write('BM'); head.writeUInt32LE(size, 2); head.writeUInt32LE(pixelOffset, 10); head.writeUInt32LE(40, 14)
  head.writeInt32LE(width, 18); head.writeInt32LE(height, 22); head.writeUInt16LE(1, 26); head.writeUInt16LE(24, 28)
  head.writeUInt32LE(size - pixelOffset, 34); head.writeInt32LE(2835, 38); head.writeInt32LE(2835, 42)
  const rgb = pattern(width, height), rows = Buffer.alloc(rowSize * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const src = ((height - 1 - y) * width + x) * 3, dst = y * rowSize + x * 3
    rows[dst] = rgb[src + 2]; rows[dst + 1] = rgb[src + 1]; rows[dst + 2] = rgb[src]
  }
  return Buffer.concat([head, rows])
}
// ---------- PDF 1.4 ----------
const pdfText = s => '(' + s.replace(/[\\()]/g, '\\$&') + ')'
/** Two pages: a text page, then a page embedding the test pattern as a "scan". */
export function pdf() {
  const w = 96, h = 64, rgb = pattern(w, h)
  const hex = rgb.toString('hex').match(/.{1,64}/g).join('\n')
  const content1 = 'BT /F1 24 Tf 72 760 Td ' + pdfText('Sample PDF page one') + ' Tj 0 -36 Td /F1 12 Tf ' +
    pdfText('Generated by scripts/samples.mjs') + ' Tj ET\n'
  const content2 = 'q 451 0 0 301 72 500 cm /Im1 Do Q\nBT /F1 12 Tf 72 460 Td ' + pdfText('Page two: embedded scan image') + ' Tj ET\n'
  const objects = []
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>'
  objects[2] = '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'
  objects[3] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>'
  objects[4] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 6 0 R >> /Font << /F1 5 0 R >> >> /Contents 8 0 R >>'
  objects[5] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  objects[6] = '<< /Type /XObject /Subtype /Image /Width ' + w + ' /Height ' + h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 ' +
    '/Filter /ASCIIHexDecode /Length ' + (hex.length + 1) + ' >>\nstream\n' + hex + '>\nendstream'
  const stream = text => '<< /Length ' + Buffer.byteLength(text) + ' >>\nstream\n' + text + 'endstream'
  objects[7] = stream(content1)
  objects[8] = stream(content2)
  let out = '%PDF-1.4\n', offsets = [0]
  for (let n = 1; n < objects.length; n++) { offsets[n] = Buffer.byteLength(out); out += n + ' 0 obj\n' + objects[n] + '\nendobj\n' }
  const xref = Buffer.byteLength(out)
  out += 'xref\n0 ' + objects.length + '\n0000000000 65535 f \n'
  for (let n = 1; n < objects.length; n++) out += String(offsets[n]).padStart(10, '0') + ' 00000 n \n'
  out += 'trailer\n<< /Size ' + objects.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n'
  return Buffer.from(out, 'binary')
}
// ---------- OOXML ----------
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]))
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const rels = list => XML_HEAD + '<Relationships xmlns="' + PKG_NS + '">' + list.map(([id, type, target]) =>
  '<Relationship Id="' + id + '" Type="' + REL_NS + '/' + type + '" Target="' + target + '"/>').join('') + '</Relationships>'
const contentTypes = (defaults, overrides) => XML_HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  defaults.map(([ext, type]) => '<Default Extension="' + ext + '" ContentType="' + type + '"/>').join('') +
  overrides.map(([part, type]) => '<Override PartName="' + part + '" ContentType="' + type + '"/>').join('') + '</Types>'
const DOC = 'application/vnd.openxmlformats-officedocument.'

/** Word: heading, two paragraphs and a two-column table. */
export function docx() {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const p = (text, props = '') => '<w:p>' + (props ? '<w:pPr>' + props + '</w:pPr>' : '') + '<w:r><w:t xml:space="preserve">' + esc(text) + '</w:t></w:r></w:p>'
  const cell = text => '<w:tc><w:tcPr><w:tcW w:w="2500" w:type="pct"/></w:tcPr>' + p(text) + '</w:tc>'
  const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side => '<w:' + side + ' w:val="single" w:sz="4"/>').join('')
  const document = XML_HEAD + '<w:document ' + W + '><w:body>' +
    p('Sample Document', '<w:pStyle w:val="Heading1"/>') +
    p('First paragraph of plain sample text.') +
    '<w:p><w:r><w:t xml:space="preserve">Second paragraph with a </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold run</w:t></w:r><w:r><w:t>.</w:t></w:r></w:p>' +
    '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>' + border + '</w:tblBorders></w:tblPr>' +
    '<w:tr>' + cell('Item') + cell('Value') + '</w:tr><w:tr>' + cell('Alpha') + cell('1') + '</w:tr><w:tr>' + cell('Beta') + cell('2') + '</w:tr></w:tbl>' +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>'
  const styles = XML_HEAD + '<w:styles ' + W + '><w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style></w:styles>'
  return zip([
    ['[Content_Types].xml', contentTypes([], [['/word/document.xml', DOC + 'wordprocessingml.document.main+xml'], ['/word/styles.xml', DOC + 'wordprocessingml.styles+xml']])],
    ['_rels/.rels', rels([['rId1', 'officeDocument', 'word/document.xml']])],
    ['word/_rels/document.xml.rels', rels([['rId1', 'styles', 'styles.xml']])],
    ['word/document.xml', document], ['word/styles.xml', styles],
  ])
}

/** PowerPoint: two slides with a title and body text. */
export function pptx() {
  const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"', P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
  // A blank master supplies no placeholder geometry: give every text box an explicit frame.
  const shape = (id, name, type, text) => {
    const title=type==='title'
    return '<p:sp><p:nvSpPr><p:cNvPr id="'+id+'" name="'+name+'"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="914400" y="'+(title?914400:2286000)+'"/><a:ext cx="10363200" cy="1143000"/></a:xfrm>' +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>' +
      '<a:p><a:r><a:rPr lang="en-US" sz="'+(title?3800:2400)+'"><a:solidFill><a:srgbClr val="'+(title?'183B65':'36475A')+'"/></a:solidFill></a:rPr>' +
      '<a:t>'+esc(text)+'</a:t></a:r></a:p></p:txBody></p:sp>'
  }
  const tree = inner => '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' + inner + '</p:spTree></p:cSld>'
  const slide = n => XML_HEAD + '<p:sld ' + A + ' ' + P + ' xmlns:r="' + REL_NS + '">' + tree(shape(2, 'Title', 'title', 'Slide ' + n) + shape(3, 'Body', 'body', 'Sample bullet on slide ' + n)) + '</p:sld>'
  const pres = XML_HEAD + '<p:presentation ' + A + ' ' + P + ' xmlns:r="' + REL_NS + '"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>'
  const layout = XML_HEAD + '<p:sldLayout ' + A + ' ' + P + ' xmlns:r="' + REL_NS + '" type="blank">' + tree('') + '</p:sldLayout>'
  const master = XML_HEAD + '<p:sldMaster ' + A + ' ' + P + ' xmlns:r="' + REL_NS + '"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>' +
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
    '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>'
  const PRE = 'application/vnd.openxmlformats-officedocument.presentationml.'
  return zip([
    ['[Content_Types].xml', contentTypes([], [['/ppt/presentation.xml', PRE + 'presentation.main+xml'], ['/ppt/slideMasters/slideMaster1.xml', PRE + 'slideMaster+xml'],
      ['/ppt/slideLayouts/slideLayout1.xml', PRE + 'slideLayout+xml'], ['/ppt/slides/slide1.xml', PRE + 'slide+xml'], ['/ppt/slides/slide2.xml', PRE + 'slide+xml']])],
    ['_rels/.rels', rels([['rId1', 'officeDocument', 'ppt/presentation.xml'], ['rId2', 'slideMaster', 'ppt/slideMasters/slideMaster1.xml']])],
    ['ppt/presentation.xml', pres],
    ['ppt/_rels/presentation.xml.rels', rels([['rId2', 'slide', 'slides/slide1.xml'], ['rId3', 'slide', 'slides/slide2.xml'], ['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml']])],
    ['ppt/slideMasters/slideMaster1.xml', master],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']])],
    ['ppt/slideLayouts/slideLayout1.xml', layout],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['rId1','slideMaster','../slideMasters/slideMaster1.xml']])],
    ...[1,2].map(n=>['ppt/slides/_rels/slide'+n+'.xml.rels',rels([['rId1','slideLayout','../slideLayouts/slideLayout1.xml']])]),
    ['ppt/slides/slide1.xml', slide(1)], ['ppt/slides/slide2.xml', slide(2)],
  ])
}

/** Excel workbook: merged cells, a frozen pane and formulas on Sheet1; a plain Sheet2. */
export function xlsx() {
  const col = n => { let s = ''; for (let v = n + 1; v > 0; v = Math.floor((v - 1) / 26)) s = String.fromCharCode(65 + (v - 1) % 26) + s; return s }
  const cell = (r, c, value, style) => {
    const ref = col(c) + (r + 1), attrs = style ? ' s="' + style + '"' : ''
    if (typeof value === 'number') return '<c r="' + ref + '"' + attrs + '><v>' + value + '</v></c>'
    if (value && typeof value === 'object') return '<c r="' + ref + '"' + attrs + '><f>' + esc(value.f) + '</f><v>' + value.v + '</v></c>'
    return '<c r="' + ref + '" t="inlineStr"' + attrs + '><is><t>' + esc(value) + '</t></is></c>'
  }
  const row = (r, cells) => '<row r="' + (r + 1) + '">' + cells.join('') + '</row>'
  const rows = [
    row(0, [cell(0, 0, 'Quarter'), cell(0, 1, 'Region'), cell(0, 2, 'Units'), cell(0, 3, 'Price'), cell(0, 4, 'Total')]),
    row(1, [cell(1, 0, 'Q1'), cell(1, 1, 'North'), cell(1, 2, 10), cell(1, 3, 2.5, 1), cell(1, 4, {f: 'C2*D2', v: 25}, 1)]),
    row(2, [cell(2, 0, 'Q1'), cell(2, 1, 'South'), cell(2, 2, 4), cell(2, 3, 2.5, 1), cell(2, 4, {f: 'C3*D3', v: 10}, 1)]),
    row(3, [cell(3, 0, 'Q2'), cell(3, 1, 'North'), cell(3, 2, 7), cell(3, 3, 3, 1), cell(3, 4, {f: 'C4*D4', v: 21}, 1)]),
    row(4, [cell(4, 0, 'Total', 2), cell(4, 1, ''), cell(4, 2, {f: 'SUM(C2:C4)', v: 21}, 2), cell(4, 3, ''), cell(4, 4, {f: 'SUM(E2:E4)', v: 56}, 2)]),
  ].join('')
  const sheet1 = XML_HEAD + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    '<cols><col min="1" max="1" width="12" customWidth="1"/></cols><sheetData>' + rows + '</sheetData>' +
    '<mergeCells count="1"><mergeCell ref="A5:B5"/></mergeCells></worksheet>'
  const sheet2 = XML_HEAD + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    row(0, [cell(0, 0, 'Notes')]) + row(1, [cell(1, 0, 'Second sheet')]) + '</sheetData></worksheet>'
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', SHE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
  const workbook = XML_HEAD + '<workbook xmlns="' + NS + '" xmlns:r="' + REL_NS + '"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/><sheet name="Sheet2" sheetId="2" r:id="rId2"/></sheets></workbook>'
  const styles = XML_HEAD + '<styleSheet xmlns="' + NS + '"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.00"/></numFmts>' +
    '<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/><xf applyFont="1"><alignment horizontal="center"/></xf></cellXfs></styleSheet>'
  return zip([
    ['[Content_Types].xml', contentTypes([], [['/xl/workbook.xml', SHE + 'sheet.main+xml'], ['/xl/worksheets/sheet1.xml', SHE + 'worksheet+xml'],
      ['/xl/worksheets/sheet2.xml', SHE + 'worksheet+xml'], ['/xl/styles.xml', SHE + 'styles+xml']])],
    ['_rels/.rels', rels([['rId1', 'officeDocument', 'xl/workbook.xml']])],
    ['xl/workbook.xml', workbook],
    ['xl/_rels/workbook.xml.rels', rels([['rId1', 'worksheet', 'worksheets/sheet1.xml'], ['rId2', 'worksheet', 'worksheets/sheet2.xml'], ['rId3', 'styles', 'styles.xml']])],
    ['xl/worksheets/sheet1.xml', sheet1], ['xl/worksheets/sheet2.xml', sheet2], ['xl/styles.xml', styles],
  ])
}

// ---------- Text documents ----------
export const markdown = [
  '# Sample Markdown', '',
  'First paragraph with **bold** and [a link](https://example.com).', '',
  '## Section', '',
  '- Item one', '- Item two', '',
  '| Key | Value |', '| --- | --- |', '| A | 1 |', '',
  '```js', 'const answer = 42', '```', '',
  '> Quote line.', ''].join('\n')
export const html = [
  '<!doctype html>', '<html lang="en"><head><meta charset="utf-8"><title>Sample HTML</title>',
  '<style>body{font-family:system-ui;margin:2rem}table{border-collapse:collapse}td,th{border:1px solid #999;padding:4px 8px}</style></head>',
  '<body><h1>Sample HTML</h1><p>Paragraph with <b>bold</b> text.</p>',
  '<table><tr><th>Key</th><th>Value</th></tr><tr><td>A</td><td>1</td></tr></table>',
  '<!-- comment --><pre><code>line1', 'line2</code></pre></body></html>', ''].join('\n')
export const code = [
  'function total(items) {', '  // Sum every price', '  return items.reduce((sum, item) => sum + item.price, 0)', '}', '',
  'module.exports = { total }', ''].join('\n')
export const csv = 'Name,Amount,Note\nAlpha,1,"quoted, comma"\nBeta,2,plain\n'
export const tsv = 'Name\tAmount\tNote\nAlpha\t1\t"quoted, comma"\nBeta\t2\tplain\n'
export const text = 'Plain text sample.\nSecond line.\n'

/** All samples as [relative path, bytes]; exported for verification tooling. */
export function samples() {
  return [
    ['docx/sample.docx', docx()], ['pptx/sample.pptx', pptx()], ['xlsx/sample.xlsx', xlsx()],
    ['pdf/two-pages.pdf', pdf()],
    ['markdown/sample.md', markdown], ['csv/sample.csv', csv], ['tsv/sample.tsv', tsv],
    ['code/sample.js', code], ['html/sample.html', html], ['text/sample.txt', text],
    ['image/pattern.png', png(160, 120)], ['image/pattern.bmp', bmp(160, 120)],
  ]
}

const usage = 'Usage: node scripts/samples.mjs <new-directory>'
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] ? resolve(process.argv[2]) : ''
  if (!out || process.argv.length > 3) { console.error(usage); process.exit(2) }
  // Exclusive creation: mkdir without recursive fails when the directory already exists.
  await mkdir(out).catch(error => { console.error(error.code === 'EEXIST' ? 'Refusing to overwrite: ' + out : error.message); process.exit(1) })
  for (const [name, data] of samples()) {
    await mkdir(dirname(join(out, name)), {recursive: true})
    await writeFile(join(out, name), data, {flag: 'wx'})
  }
  console.log(out)
}
