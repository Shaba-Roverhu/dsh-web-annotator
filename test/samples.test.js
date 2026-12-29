import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {bmp, code, crc32, csv, docx, html, markdown, pdf, png, pptx, samples, tsv, xlsx, zip} from '../scripts/samples.mjs'

// ---------- Minimal independent readers (no third-party code) ----------
/** Parse a ZIP central directory: names, sizes and CRC32 of every entry. */
function readZip(bytes) {
  let end = -1
  for (let i = bytes.length - 22; i >= 0; i--) if (bytes.readUInt32LE(i) === 0x06054b50) { end = i; break }
  assert.ok(end >= 0, 'end of central directory')
  const count = bytes.readUInt16LE(end + 10), entries = []
  let p = bytes.readUInt32LE(end + 16)
  for (let i = 0; i < count; i++) {
    assert.equal(bytes.readUInt32LE(p), 0x02014b50)
    const size = bytes.readUInt32LE(p + 24), nameLen = bytes.readUInt16LE(p + 28), extraLen = bytes.readUInt16LE(p + 30), commentLen = bytes.readUInt16LE(p + 32),
      local = bytes.readUInt32LE(p + 42), method = bytes.readUInt16LE(p + 10)
    const name = bytes.toString('utf8', p + 46, p + 46 + nameLen)
    assert.equal(method, 0, name + ' uses store method')
    assert.equal(bytes.readUInt32LE(local), 0x04034b50, name + ' local header')
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)
    const data = bytes.subarray(start, start + size)
    entries.push({name, data, crc: bytes.readUInt32LE(p + 16), dataOffset: start, local})
    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}
/** Inflate a stored-deflate zlib stream (the only mode the generator emits). */
function inflateStored(bytes) {
  assert.equal(bytes[0], 0x78); assert.equal(bytes[1], 1)
  const out = []
  let i = 2
  for (;;) {
    const last = bytes[i] & 1, len = bytes.readUInt16LE(i + 1), inv = bytes.readUInt16LE(i + 3)
    assert.equal(len ^ inv, 0xffff, 'stored block length check')
    out.push(bytes.subarray(i + 5, i + 5 + len)); i += 5 + len
    if (last) break
  }
  return {data: Buffer.concat(out), adler: bytes.readUInt32BE(i)}
}
function adler32(bytes) { let a = 1, b = 0; for (const v of bytes) { a = (a + v) % 65521; b = (b + a) % 65521 } return ((b << 16) | a) >>> 0 }
/** Decode PNG to raw RGB rows (filter 0 only) plus IHDR fields. */
function readPng(bytes) {
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
  let p = 8, ihdr, idat = [], ended = false
  while (p < bytes.length) {
    const len = bytes.readUInt32BE(p), type = bytes.toString('ascii', p + 4, p + 8), data = bytes.subarray(p + 8, p + 8 + len)
    assert.equal(bytes.readUInt32BE(p + 8 + len), crc32(bytes.subarray(p + 4, p + 8 + len)), type + ' chunk crc')
    if (type === 'IHDR') ihdr = {width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], color: data[9]}
    else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') ended = true
    p += 12 + len
  }
  assert.ok(ended, 'IEND present')
  const {data: raw, adler} = inflateStored(Buffer.concat(idat))
  assert.equal(adler, adler32(raw), 'zlib adler32')
  const stride = ihdr.width * 3 + 1, rows = []
  for (let y = 0; y < ihdr.height; y++) { assert.equal(raw[y * stride], 0, 'filter byte'); rows.push(raw.subarray(y * stride + 1, (y + 1) * stride)) }
  return {...ihdr, rgb: Buffer.concat(rows)}
}
const entry = (list, name) => { const e = list.find(x => x.name === name); assert.ok(e, name + ' present'); return e.data.toString('utf8') }
// Tiny well-formedness probe: every opened element closes in order and attributes are quoted.
function wellFormed(text) {
  const stack = [], re = /<\/?([A-Za-z0-9:_-]+)([^<>]*?)(\/?)>/g
  let m
  while ((m = re.exec(text))) {
    const [, name, attrs, selfClose] = m
    if (m[0][1] === '/') { if (stack.pop() !== name) return false }
    else if (!selfClose) stack.push(name)
    const quotes = (attrs.match(/"/g) || []).length
    if (quotes % 2) return false
  }
  return stack.length === 0
}

// ---------- Tests ----------
test('crc32 matches known vectors', () => {
  assert.equal(crc32(Buffer.alloc(0)), 0)
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926)
  assert.equal(crc32(Buffer.from('hello')), 0x3610a686)
})

test('zip archives have consistent local and central records with valid CRC', () => {
  const bytes = zip([['a.txt', 'alpha'], ['dir/b.bin', Buffer.from([0, 1, 2, 255])]])
  const entries = readZip(bytes)
  assert.deepEqual(entries.map(e => e.name), ['a.txt', 'dir/b.bin'])
  assert.equal(entries[0].data.toString(), 'alpha')
  assert.equal(entries[1].crc, crc32(Buffer.from([0, 1, 2, 255])))
  const first = entries[0]
  assert.equal(entries[1].local, first.local + 30 + first.name.length + first.data.length, 'second local header follows the first entry')
})

test('PNG and BMP decode to the same deterministic RGB pattern', () => {
  const w = 48, h = 32, decoded = readPng(png(w, h))
  assert.deepEqual([decoded.width, decoded.height, decoded.depth, decoded.color], [w, h, 8, 2])
  const expected = png(w, h)
  assert.ok(expected.equals(png(w, h)), 'png is deterministic')
  assert.deepEqual([...decoded.rgb.subarray(0, 3)], [40, 60, 120], 'border pixel')
  const inside = (20 * w + 20) * 3
  assert.deepEqual([...decoded.rgb.subarray(inside, inside + 3)], [220, 230, 250], 'checkerboard light cell')
  // BMP: bottom-up rows, padded to 4 bytes, BGR order.
  const b = bmp(w, h), rowSize = Math.ceil(w * 3 / 4) * 4
  assert.equal(b.toString('ascii', 0, 2), 'BM'); assert.equal(b.readUInt32LE(10), 54); assert.equal(b.readInt32LE(18), w); assert.equal(b.readInt32LE(22), h); assert.equal(b.readUInt16LE(28), 24)
  const at = (x, y) => [...decoded.rgb.subarray((y * w + x) * 3, (y * w + x) * 3 + 3)]
  for (const [x, y] of [[0, 0], [20, 20], [47, 31], [5, 5]]) {
    const p = 54 + (h - 1 - y) * rowSize + x * 3
    assert.deepEqual([b[p + 2], b[p + 1], b[p]], at(x, y), `BMP pixel ${x},${y}`)
  }
})

test('every OOXML package is a valid ZIP with a resolvable relationship graph', () => {
  for (const [label, bytes] of [['docx', docx()], ['pptx', pptx()], ['xlsx', xlsx()]]) {
    const entries = readZip(bytes), names = new Set(entries.map(e => e.name))
    for (const e of entries) assert.equal(crc32(e.data), e.crc, label + ' ' + e.name + ' crc')
    for (const e of entries) if (e.name.endsWith('.xml') || e.name.endsWith('.rels')) assert.ok(wellFormed(e.data.toString()), label + ' ' + e.name + ' is well-formed XML')
    const types = entry(entries, '[Content_Types].xml')
    for (const part of names) {
      if (part === '[Content_Types].xml') continue
      const ext = part.slice(part.lastIndexOf('.') + 1)
      assert.ok(types.includes('PartName="/' + part + '"') || types.includes('Extension="' + ext + '"'), label + ' content type for ' + part)
    }
    // Every relationship target must exist inside the package.
    for (const e of entries) if (e.name.endsWith('.rels')) {
      const base = e.name.replace(/_rels\/.+$/, '').replace(/[^/]*\.rels$/, ''),
        dir = e.name.includes('/') ? e.name.slice(0, e.name.lastIndexOf('/')) : ''
      const folder = dir.replace(/_rels$/, '').replace(/\/$/, '')
      for (const m of e.data.toString().matchAll(/Target="([^"]+)"/g)) {
        const target = m[1].startsWith('/') ? m[1].slice(1) : resolve('/', folder, m[1]).slice(1)
        assert.ok(names.has(target), label + ' relationship target exists: ' + m[1])
      }
    }
  }
})

test('docx contains a heading, paragraphs, a bold run and a three-row table', () => {
  const doc = entry(readZip(docx()), 'word/document.xml')
  assert.match(doc, /<w:pStyle w:val="Heading1"\/>/)
  assert.match(doc, /First paragraph of plain sample text\./)
  assert.match(doc, /<w:r><w:rPr><w:b\/><\/w:rPr><w:t>bold run<\/w:t><\/w:r>/)
  assert.match(doc, /<w:p><w:r><w:t xml:space="preserve">First paragraph of plain sample text\.<\/w:t><\/w:r><\/w:p>/)
  assert.equal((doc.match(/<w:tr>/g) || []).length, 3)
  assert.equal((doc.match(/<w:tc>/g) || []).length, 6)
  assert.match(entry(readZip(docx()), 'word/styles.xml'), /w:styleId="Heading1"/)
})

test('pptx has two slides referenced from the presentation in order', () => {
  const entries = readZip(pptx()), pres = entry(entries, 'ppt/presentation.xml')
  assert.match(pres, /<p:sldId id="256" r:id="rId2"\/><p:sldId id="257" r:id="rId3"\/>/)
  const rels = entry(entries, 'ppt/_rels/presentation.xml.rels')
  assert.match(rels, /Id="rId2"[^>]*Target="slides\/slide1\.xml"/); assert.match(rels, /Id="rId3"[^>]*Target="slides\/slide2\.xml"/)
  assert.match(entry(entries, 'ppt/slides/slide1.xml'), /<a:t>Slide 1<\/a:t>/); assert.match(entry(entries, 'ppt/slides/slide2.xml'), /<a:t>Slide 2<\/a:t>/)
})

test('xlsx keeps the frozen pane, merged range, formulas and sheet list', () => {
  const entries = readZip(xlsx()), sheet = entry(entries, 'xl/worksheets/sheet1.xml')
  assert.match(sheet, /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/)
  assert.match(sheet, /<mergeCell ref="A5:B5"\/>/)
  assert.match(sheet, /<c r="E2"[^>]*><f>C2\*D2<\/f><v>25<\/v><\/c>/)
  assert.match(sheet, /<c r="C5"[^>]*><f>SUM\(C2:C4\)<\/f><v>21<\/v><\/c>/)
  assert.match(entry(entries, 'xl/worksheets/sheet2.xml'), /Second sheet/)
  assert.match(entry(entries, 'xl/workbook.xml'), /<sheet name="Sheet1" sheetId="1" r:id="rId1"\/><sheet name="Sheet2" sheetId="2" r:id="rId2"\/>/)
})

test('PDF has a correct xref table, two pages, extractable text and an embedded image', () => {
  const bytes = pdf(), text = bytes.toString('binary')
  assert.ok(text.startsWith('%PDF-1.4\n')); assert.ok(text.endsWith('%%EOF\n'))
  const xref = Number(text.slice(text.lastIndexOf('startxref') + 9).trim().split('\n')[0])
  assert.equal(text.slice(xref, xref + 4), 'xref')
  const lines = text.slice(xref).trim().split('\n')
  assert.equal(lines[1], '0 9')
  for (let n = 1; n <= 8; n++) {
    const offset = Number(lines[2 + n].slice(0, 10))
    assert.equal(text.slice(offset, offset + (n + ' 0 obj').length), n + ' 0 obj', 'xref entry ' + n)
  }
  assert.match(text, /\/Type \/Pages \/Kids \[3 0 R 4 0 R\] \/Count 2/)
  assert.match(text, /\(Sample PDF page one\)/); assert.match(text, /\(Page two: embedded scan image\)/)
  assert.match(text, /\/Subtype \/Image \/Width 96 \/Height 64 \/ColorSpace \/DeviceRGB \/BitsPerComponent 8 \/Filter \/ASCIIHexDecode/)
  const hex = text.match(/\/Length (\d+) >>\nstream\n([0-9a-f\n]+)>\nendstream/)
  assert.equal(hex[2].length + 1, Number(hex[1]), 'declared stream length includes the > EOD marker')
  assert.equal(hex[2].replace(/\n/g, '').length, 96 * 64 * 6, 'hex covers every RGB byte')
  // Every stream declares exactly its data bytes; EOD/LF before endstream are not data.
  for (const m of text.matchAll(/\/Length (\d+) >>\nstream\n/g)) {
    const start = m.index + m[0].length, data = text.slice(start, start + Number(m[1]))
    assert.equal(text.slice(start + Number(m[1])).match(/^\n?endstream/) !== null, true, 'endstream follows /Length bytes')
    if (!data.endsWith('>')) assert.equal(Buffer.byteLength(data), Number(m[1]), 'content stream /Length')
  }
})

test('text samples cover the formats and stay free of names, emails and secrets', () => {
  for (const [name, data] of samples()) {
    const s = Buffer.isBuffer(data) ? data.toString('latin1') : data
    assert.doesNotMatch(s, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, name + ' has no email')
    assert.doesNotMatch(s, /(?:password|passwd|secret|token|api[_-]?key)\s*[:=]/i, name + ' has no credentials')
  }
  assert.match(markdown, /\| Key \| Value \|\n\| --- \| --- \|\n\| A \| 1 \|/); assert.match(markdown, /```js\nconst answer = 42\n```/)
  assert.match(html, /<!doctype html>/i); assert.match(html, /<!-- comment -->/); assert.match(html, /line1\nline2/)
  assert.match(code, /module\.exports = \{ total \}/)
  assert.deepEqual(samples().map(s => s[0]), ['docx/sample.docx', 'pptx/sample.pptx', 'xlsx/sample.xlsx', 'pdf/two-pages.pdf', 'markdown/sample.md',
    'csv/sample.csv', 'tsv/sample.tsv', 'code/sample.js', 'html/sample.html', 'text/sample.txt', 'image/pattern.png', 'image/pattern.bmp'])
  for (const s of samples()) assert.ok(s[1].length > 0, s[0] + ' is not empty')
})

test('every sample is byte-for-byte deterministic', () => {
  const first = samples()
  for (const [name, data] of samples()) assert.ok(Buffer.from(data).equals(Buffer.from(first.find(s => s[0] === name)[1])), name)
})

test('the CLI writes a new directory tree and refuses to overwrite an existing one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-samples-'))
  try {
    const script = resolve('scripts/samples.mjs'), out = join(dir, 'set')
    const run = (...args) => spawnSync(process.execPath, [script, ...args], {encoding: 'utf8'})
    const ok = run(out)
    assert.equal(ok.status, 0, ok.stderr)
    assert.equal(ok.stdout.trim(), out)
    const list = async (p, prefix = '') => (await Promise.all((await readdir(p, {withFileTypes: true})).map(e => e.isDirectory() ? list(join(p, e.name), prefix + e.name + '/') : [prefix + e.name]))).flat().sort()
    assert.deepEqual(await list(out), samples().map(s => s[0]).sort())
    for (const [name, data] of samples()) assert.ok((await readFile(join(out, name))).equals(Buffer.from(data)), name)
    const again = run(out)
    assert.equal(again.status, 1); assert.match(again.stderr, /Refusing to overwrite/)
    assert.deepEqual(await list(out), samples().map(s => s[0]).sort(), 'nothing changed')
    const missing = run(); assert.equal(missing.status, 2); assert.match(missing.stderr, /Usage/)
    const extra = run(join(dir, 'x'), 'y'); assert.equal(extra.status, 2)
    await writeFile(join(dir, 'file.txt'), 'x')
    const file = run(join(dir, 'file.txt')); assert.equal(file.status, 1)
    assert.equal(await readFile(join(dir, 'file.txt'), 'utf8'), 'x')
  } finally { await rm(dir, {recursive: true, force: true}) }
})

test('blank slide layout has explicit text box positions, sizes and contrast',()=>{
  const files=readZip(pptx())
  for (const i of [1,2]) {
    const xml=entry(files,'ppt/slides/slide'+i+'.xml')
    assert.equal(xml.match(/<a:off x="[1-9]\d+" y="[1-9]\d+"/g).length,2)
    assert.equal(xml.match(/<a:ext cx="[1-9]\d+" cy="[1-9]\d+"/g).length,2)
    assert.match(xml,/srgbClr/)
  }
})
