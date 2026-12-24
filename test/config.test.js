import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fields, configChanges, pickOptions} from '../src/config.js'
import {plugin} from '../src/plugin.js'

const defaults = {screenshotByDefault:false, timeoutSeconds:90, maxNotes:20, maxCommentLength:1200, maxImageMiB:2, maxTotalMiB:8}

test('new picks read live limits; invalid or missing references fall back safely', () => {
  assert.deepEqual(pickOptions({}), defaults)
  const values = {screenshotByDefault:true,timeoutSeconds:180,maxNotes:3,maxCommentLength:300,maxImageMiB:1,maxTotalMiB:4}
  const refs = Object.fromEntries(Object.keys(values).map(key => [key, {get:()=>values[key]}]))
  const initial = pickOptions(refs)
  assert.deepEqual(initial, values)
  values.maxNotes = 10
  assert.equal(pickOptions(refs).maxNotes,10)
  assert.equal(initial.maxNotes,3)
  Object.assign(values,{screenshotByDefault:'true',timeoutSeconds:0,maxNotes:21,maxCommentLength:1.5,maxImageMiB:3,maxTotalMiB:Infinity})
  assert.deepEqual(pickOptions(refs),defaults)
})

test('only changed fields are submitted and reset removes overrides',()=>{
  const state = {value:{...defaults, maxNotes:3, timeoutSeconds:180}, base:{...defaults, maxNotes:12}}
  assert.deepEqual(configChanges(state,state.value),[])
  assert.deepEqual(configChanges(state,{...state.value, screenshotByDefault:true, maxNotes:12}),[
    {op:'set',path:['screenshotByDefault'],value:true}, {op:'unset',path:['maxNotes']}
  ])
  assert.deepEqual(configChanges(state,state.base),[
    {op:'unset',path:['timeoutSeconds']}, {op:'unset',path:['maxNotes']}
  ])
})

test('invalid input blocks the whole save, including mixed edits',()=>{
  for (const [key,field] of Object.entries(fields)) {
    const invalid = key === 'screenshotByDefault' ? [1, 'false'] : ['', NaN, field.min-1, field.min+0.5, field.max+1]
    for (const value of invalid) {
      assert.equal(configChanges({value:defaults},{...defaults,timeoutSeconds:120,[key]:value}),null,key)
    }
  }
})

test('settings key matches the installed row and conversation labels stay Chinese',()=>{
  const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8')
  const pkg = JSON.parse(read('package.json'))
  const row = read(pkg.dsh.bundle.patch).match(/- id: (\S+)/)[1]
  const slots = new Map()
  const dictionaries = new Map()
  plugin({},'').apply({
    effect:setup=>setup(),
    locale:{register:(name,messages)=>dictionaries.set(name,messages)},
    slots:{inject:(name,register)=>register(), register:options=>slots.set(options.name,options)}
  })
  const settings = slots.get('plugins.row.config')
  assert.equal(settings.key,pkg.name+'#'+row)
  const conversation = slots.get('conversation.input.left')
  assert.equal(conversation.id,row)
  const {zh,en} = dictionaries.get(conversation.locale)
  assert.equal(zh.title,'网页标注')
  assert.equal(zh.add,'加入当前草稿')
  assert.deepEqual(en,zh)
  for (const text of Object.values(zh)) assert.match(text,/\p{Script=Han}/u)
  for (const key of Object.keys(fields)) assert.ok(dictionaries.get(settings.locale).zh[key])
})
