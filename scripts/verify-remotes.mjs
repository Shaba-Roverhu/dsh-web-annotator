import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const git = (...args) => execFileSync('git', args, {cwd, encoding:'utf8',env:{...process.env,GIT_TERMINAL_PROMPT:'0'}}).trim()
const {version} = JSON.parse(readFileSync(new URL('../package.json',import.meta.url)))
const refs = ['refs/heads/main', 'refs/tags/v'+version]
const expected = new Map(refs.map(ref => [ref,git('rev-parse','--verify',ref)]))
const github = 'https://github.com/Shaba-Roverhu/dsh-web-annotator.git'
const mirror = process.env.MIRROR_REMOTE_URL
if (!mirror) throw Error('Set MIRROR_REMOTE_URL to the private mirror repository URL. See README.')
if (git('remote','get-url','origin') !== github || git('remote','get-url','nas') !== mirror ||
    git('remote','get-url','--push','--all','origin') !== [github,mirror].join('\n')) {
  throw Error('Expected GitHub fetch and two push URLs. See README.')
}
for (const remote of ['origin','nas']) {
  const lines = git('ls-remote','--refs',remote,...refs).split('\n')
  const actual = new Map(lines.map(row => row.split('\t').reverse()))
  for (const [ref,sha] of expected) {
    if (actual.get(ref)!==sha) throw Error(remote+' differs from the local '+ref)
    console.log(remote,ref,sha)
  }
}
