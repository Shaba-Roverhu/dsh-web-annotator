import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import * as guest from '../src/picker.js'

const {picker} = guest
const url = 'https://example.test/fixture'
const key = 'run-1'
const options = {mode:'element', label:'点选 · Esc 取消', timeoutMs:90000}

test('the guest entrypoint serializes as a standalone script, not an ES module', () => {
  assert.deepEqual(Object.keys(guest), ['picker'])
  assert.equal(picker.length, 4)
  const args = [url, key, 'start', options].map(value => JSON.stringify(value)).join(',')
  const script = '(' + picker.toString() + ')(' + args + ')'
  const result = spawnSync(process.execPath, ['--input-type=commonjs', '--check'], {input:script, encoding:'utf8', timeout:5000})
  assert.equal(result.status, 0, result.stderr)
})

test('guest source has no code loading, network, storage, or form value access', () => {
  // Static regression checks only; the real input and paint path needs a desktop WebView.
  const source = picker.toString()
  assert.doesNotMatch(source, /\b(?:eval|Function|import|require|fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage)\b/u)
  assert.doesNotMatch(source, /\.(?:value|defaultValue|checked|selectedOptions|cookie|innerHTML|outerHTML)\b/u)
})

test('invalid requests fail before installing any page state', () => {
  for (const bad of ['', null, 0, 'x'.repeat(129)]) {
    assert.throws(() => picker(url, bad, 'start', options), /Invalid picker key/)
  }
  assert.throws(() => picker(url, key, 'get'), /Invalid picker action/)
  for (const bad of [null, {mode:'element'}, {...options,mode:'page'}, {...options,label:42}, {...options,timeoutMs:0}, {...options,timeoutMs:NaN}]) {
    assert.throws(() => picker(url, key, 'start', bad), /Invalid picker options/)
  }
})

test('all supported operations require a browser document', () => {
  for (const mode of ['element', 'region']) {
    assert.throws(() => picker(url, key, 'start', {...options, mode}), /Wrong document/)
  }
  assert.throws(() => picker(url, key, 'poll'), /Wrong document/)
  assert.throws(() => picker(url, key, 'stop'), /Wrong document/)
})
