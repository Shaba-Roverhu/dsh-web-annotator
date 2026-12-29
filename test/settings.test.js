import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {annotationFields,annotationOptions,configChanges,validSetting} from '../src/config.js'
import {panelControls} from '../src/ui.js'

test('13 live fields retain legacy values and safely reject invalid choices and bounds',()=>{
  const live={timeoutSeconds:60,maxNotes:12,screenshotByDefault:true,defaultMode:'text',extractText:false}
  const refs=Object.fromEntries(Object.keys(live).map(k=>[k,{get:()=>live[k]}]))
  const selected=annotationOptions(refs)
  assert.equal(Object.keys(selected).length,13)
  for(const [key,value] of Object.entries(live)) assert.equal(selected[key],value)
  assert.equal(selected.includeContext,false);assert.equal(selected.showToolbar,true)
  live.defaultMode='__proto__';live.timeoutSeconds=1;live.extractText='false'
  assert.equal(annotationOptions(refs).defaultMode,'auto');assert.equal(annotationOptions(refs).timeoutSeconds,90)
  assert.equal(annotationOptions(refs).extractText,true)
  for(const field of Object.values(annotationFields)){
    assert.ok(validSetting(field,field.default))
    if(field.min!==undefined)for(const invalid of [NaN,field.min-1,field.max+1,field.min+0.1])assert.ok(!validSetting(field,invalid))
  }
})
test('restoring inherited settings unsets only changed keys, no row replacement',()=>{
  const base={...annotationOptions(),defaultMode:'region',includePath:false}
  const value={...base,defaultMode:'cell',includePath:true,maxNotes:7}
  const ops=configChanges({base,value},base)
  assert.deepEqual(ops.map(x=>x.path[0]),['maxNotes','defaultMode','includePath']);assert.ok(ops.every(x=>x.op==='unset'))
  assert.equal(configChanges({base,value},{...base,contextLength:999}),null)
})
test('generated client resolves aliases, registers two session controls and all 13 settings; disposes each contribution',()=>{
  let module,labels;const slots=new Map(),clean=[]
  const source=readFileSync(new URL('../client.js',import.meta.url),'utf8')
  runInNewContext(source,{window:{__ModuleLoader__:{load(entry){module=entry}}}})
  assert.equal(module.id,'@shabahu/dsh-web-annotator')
  const React={createElement:(type,props,...children)=>({type,props,children}),useState:init=>[init,()=>{}],useRef:()=>({}),
    useSyncExternalStore:(_,snapshot)=>snapshot(),useLayoutEffect(){},useEffect(){}}
  const client=module.factory(name=>{if(name==='react')return React;if(name==='react-dom')return {createPortal(){}};assert.fail(name)})
  const ctx={effect(fn){clean.push(fn())},locale:{register(_,dict){labels=dict.zh;return ()=>{labels=null}}},
    slots:{inject:(_,fn)=>fn(),register({name},fn){slots.set(name,fn);return ()=>slots.delete(name)}}}
  let show=true;client.apply(ctx,{showToolbar:{getSnapshot:()=>show}})
  assert.ok(slots.has('conversation.input.left'))
  const button=slots.get('sidebar.right.tab.document.actions'),props={sessionId:'a',t:k=>labels[k]}
  assert.equal(button(props).children[1].props.title,'智能标注');show=false;assert.equal(button(props),null)
  const form=slots.get('plugins.row.config')({...props,form:{state:{status:'ready',revision:1,value:{},writable:false}}})
  const fields=form.children.filter(c=>c?.type==='label');assert.equal(fields.length,13)
  assert.equal(fields.filter(c=>c.children[1].type==='select').length,1)
  assert.ok(fields.every(c=>c.children[1].props.disabled))
  clean.reverse().forEach(fn=>fn());assert.equal(slots.size,0);assert.equal(labels,null)
})
test('one session never dispatches another session’s toolbar action',()=>{
  const hub=panelControls();const events=[]
  const dispose=hub.subscribe(()=>events.push(hub.get('a')?.count))
  hub.publish('a',{count:2});hub.publish('b',{count:4});hub.publish('a',null)
  assert.deepEqual(events,[2,2,undefined]);assert.equal(hub.get('b').count,4)
  dispose();hub.clear();assert.equal(hub.get('b'),undefined)
})
