// Run with the target DSH runtime (Node 24 or Electron in Node mode). No profile writes.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {realpathSync} from 'node:fs'
import {createRequire, registerHooks} from 'node:module'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {fileIdentity} from '../src/resolver.js'

const [dshDir, pluginDir = fileURLToPath(new URL('../',import.meta.url))] = process.argv.slice(2)
assert.ok(dshDir, 'Usage: node scripts/check-dsh.mjs <DSH package directory> [plugin directory]')
const host = createRequire(resolve(dshDir, 'package.json'))
const cli = host('./package.json')
assert.equal(cli.name, '@deepseek-ai/dsh')
const {getDshRuntimeVersion, evaluatePluginCompatibility} = host('@deepseek-ai/dsh-app-boot')
const {Context} = host('@deepseek-ai/cordis')
const {SettingsForms} = host('@deepseek-ai/dsh-settings')
const {fileAddressFor, parseFileAddress} = host('@deepseek-ai/dsh-util-workspace-path')
const manifest = host(resolve(pluginDir, 'package.json'))
assert.equal(manifest.name, '@shabahu/dsh-web-annotator')
assert.equal(getDshRuntimeVersion(), cli.version)
assert.equal(evaluatePluginCompatibility(manifest), undefined)
const address = fileAddressFor('example session', undefined, '目录/my note.txt', 'local')
const file = fileIdentity(address, 'example session')
assert.equal(file.path, parseFileAddress(address).path)
assert.equal(file.name, 'my note.txt')
assert.throws(() => fileIdentity(address, 'other'), /inactive/)

// Supply only the host's schema peer, which is not bundled in the standalone tarball.
const entry = realpathSync(resolve(pluginDir, 'index.js'))
const entryURL = pathToFileURL(entry).href
const peer = '@deepseek-ai/schemastery'
const schema = host.resolve(peer)
const ctx = new Context()
const use = (plugin, config) => ctx.use ? ctx.use(plugin, config) : ctx.plugin(plugin, config)
const hooks = registerHooks({resolve(specifier, context, next) {
  return next(specifier === peer && context.parentURL === entryURL ? schema : specifier, context)
}})
try {
  const plugin = host(entry)
  assert.ok(plugin.Config, 'Host schema unavailable')
  // Fixture boundaries: no profile loader, no configuration store, no UI.
  let entries = []
  ctx.provide('loader', {await: () => Promise.resolve()})
  ctx.provide('profileContext', {home:join(tmpdir(), randomUUID()), name:'test'})
  ctx.provide('configEditor', {configuration: () => entries})
  await use(SettingsForms)
  const id = 'shaba-web-annotator'
  const config = {maxNotes:9, defaultMode:'region'}
  const fiber = use(plugin, config)
  await fiber
  entries = [{entry:{id, options:{id, config}, fiber}, inherited:{}, override:config}]
  const [form] = ctx.settings.describe()
  assert.equal(form.ns, id)
  assert.equal(form.autoGenerate, false)
  assert.equal(form.applies, 'live')
  assert.equal(Object.keys(form.value).length, 13)
  assert.equal(form.value.maxNotes, 9)
  assert.equal(form.value.defaultMode, 'region')
  assert.equal(form.base.screenshotByDefault, false)
  await fiber.dispose()
  assert.deepEqual(ctx.settings.describe(), [])
  console.log(`DSH ${cli.version} / ${manifest.name}@${manifest.version}: manifest, session address, 13 live fields and disposal OK`)
} finally {
  hooks.deregister()
  await ctx.fiber.dispose()
}
