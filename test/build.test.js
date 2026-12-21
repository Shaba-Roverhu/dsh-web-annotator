import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('build emits LF and --check ignores only line ending differences', t => {
  const root = join(import.meta.dirname, '..')
  const dir = mkdtempSync(join(tmpdir(), '网页标注 '))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  mkdirSync(join(dir, 'scripts'))
  mkdirSync(join(dir, 'src'))
  for (const file of ['scripts/build.mjs', 'package.json']) {
    copyFileSync(join(root, file), join(dir, file))
  }
  const client = join(dir, 'client.js')
  const run = (...args) => spawnSync(process.execPath, ['scripts/build.mjs', ...args], {cwd:dir, encoding:'utf8'})
  function build(eol) {
    for (const file of readdirSync(join(root, 'src'))) {
      if (!/\.(js|css)$/.test(file)) continue
      const source = readFileSync(join(root, 'src', file), 'utf8')
      writeFileSync(join(dir, 'src', file), source.replace(/\r?\n/g, eol))
    }
    const result = run()
    assert.equal(result.status, 0, result.stderr)
    return readFileSync(client, 'utf8')
  }

  const lf = build('\n')
  assert.ok(!lf.includes('\r'), 'client.js should contain only LF line endings')
  assert.ok(build('\r\n') === lf, 'CRLF sources should produce the same client.js as LF sources')
  const crlf = lf.replace(/\n/g, '\r\n')
  writeFileSync(client, crlf)
  const check = run('--check')
  assert.equal(check.status, 0, check.stderr)
  assert.ok(readFileSync(client, 'utf8') === crlf, '--check should not rewrite client.js')

  writeFileSync(client, crlf + '// stale\r\n')
  const stale = run('--check')
  assert.notEqual(stale.status, 0)
  assert.match(stale.stderr, /refresh client\.js/)
})
