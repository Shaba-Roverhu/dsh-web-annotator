import test from 'node:test'
import assert from 'node:assert/strict'
import {selectPreview,dragRect,nativeGesture} from '../src/overlay.js'

class Bus {
  listeners=new Map()
  addEventListener(key,fn,options={}) {
    const set=this.listeners.get(key) || new Set()
    set.add(fn); this.listeners.set(key,set)
    options.signal?.addEventListener('abort',()=>set.delete(fn),{once:true})
  }
  removeEventListener(key,fn) { this.listeners.get(key)?.delete(fn) }
  emit(key,props={}) {
    const event={button:0,pointerId:1,clientX:70,clientY:80,preventDefault(){this.stopped=true},stopImmediatePropagation(){},...props}
    this.listeners.get(key)?.forEach(fn=>fn(event))
    return event
  }
  count(){return [...this.listeners.values()].reduce((n,s)=>n+s.size,0)}
}
function fixture(mode='region',seconds=1) {
  const win=Object.assign(new Bus(),{innerWidth:400,innerHeight:300})
  const layers=new Set(), doc=Object.assign(new Bus(),{defaultView:win,body:{append:node=>layers.add(node)}})
  doc.createElement=()=>({style:{},setAttribute(){},append(){},remove(){layers.delete(this)}})
  const r={left:50,top:60,right:210,bottom:230}
  const root={ownerDocument:doc,getBoundingClientRect:()=>r,contains:n=>n===root || n?.parentElement===root}
  const target={root,surface:root}, child={parentElement:root}, signal=new AbortController()
  doc.elementFromPoint=()=>child
  let valid=true
  function pick() {
    return selectPreview(target,mode,'标注',{timeoutSeconds:seconds},signal.signal,()=>{if(!valid) throw Error('inactive')})
  }
  const assertClean=()=>{assert.equal(layers.size,0);assert.equal(win.count()+doc.count(),0)}
  return {win,doc,child,layers,target,r,signal,pick,assertClean,change:()=>{valid=false}}
}
test('drag is inward bounded, direction independent and intercepts taps',async()=>{
  const f=fixture(), ready=f.pick()
  assert.equal(f.win.emit('pointerdown',{target:f.child,clientX:160,clientY:191}).stopped,true)
  f.win.emit('pointermove'); f.win.emit('pointerup')
  assert.deepEqual((await ready).rect,{x:70,y:80,width:90,height:111})
  assert.deepEqual(dragRect({x:1,y:40},{x:300,y:400},f.r),{x:50,y:60,width:160,height:170})
  f.assertClean()
})
test('click returns the actual preview element and not the shield',async()=>{
  const f=fixture('element'), ready=f.pick()
  f.win.emit('pointerdown',{target:f.child}); f.win.emit('pointerup')
  assert.equal((await ready).element,f.child);f.assertClean()
})
test('iframe gestures never enter a sandbox or fire through the shield',async()=>{
  const f=fixture()
  f.target.surface={parentElement:f.target.root,tagName:'IFRAME',getBoundingClientRect:()=>f.r,get contentDocument(){throw Error('must not read')}}
  f.doc.elementFromPoint=()=>f.target.surface
  const ready=f.pick()
  f.win.emit('pointerdown',{target:[...f.layers][0]}); f.win.emit('pointerup',{clientX:115,clientY:104})
  assert.equal((await ready).element,f.target.surface); f.assertClean()
})
test('a text gesture on a Markdown link blocks navigation until the selection settles', async()=>{
  const f=fixture('text'), ready=f.pick()
  f.doc.getSelection=()=>({isCollapsed:true})
  f.win.emit('pointerdown',{target:f.child});f.win.emit('pointerup')
  assert.equal(f.win.emit('click',{target:f.child}).stopped,true)
  assert.ok(!f.win.emit('click',{target:{}}).stopped)
  await assert.rejects(ready,/noSelection/);f.assertClean()
})
test('native text must have both boundaries in this root and be visible',async()=>{
  const f=fixture('text'), range={startContainer:f.child,endContainer:f.child,getBoundingClientRect:()=>f.r,cloneRange(){return this}}
  f.doc.getSelection=()=>({isCollapsed:false,rangeCount:1,getRangeAt:()=>range})
  const ready=f.pick()
  f.win.emit('pointerdown',{target:f.child}); f.win.emit('pointerup')
  assert.equal((await ready).range,range); f.assertClean()
  range.endContainer={};assert.equal(nativeGesture(f.target),null)
})
for (const name of ['escape','abort','hidden','pagehide','timeout','pointercancel','reload','scroll','resize','exception']) {
  test(name+' tears down timers, listeners and the visual layer',async()=>{
    const f=fixture('region',name==='timeout'?0.001:1), ready=f.pick()
    f.win.emit('pointerdown',{target:f.child})
    switch(name) {
      case 'escape':f.win.emit('keydown',{key:'Escape'});break
      case 'abort':f.signal.abort();break
      case 'hidden':f.doc.hidden=true; f.doc.emit('visibilitychange');break
      case 'reload':f.change(); f.win.emit('pointermove');break
      case 'scroll':f.win.emit('scroll',{target:f.child});break
      case 'resize':f.r.left+=5;f.win.emit('resize');break
      case 'exception':f.doc.elementFromPoint=()=>{throw Error('lost')};f.win.emit('pointerup',{clientX:100,clientY:110});break
      case 'timeout':break
      default:f.win.emit(name)
    }
    await assert.rejects(ready,name==='scroll'?/scrolled/:/cancelled|timeout|inactive|lost/);f.assertClean()
  })
}

function adjusted(f) {
  return selectPreview(f.target,'region','框选',{timeoutSeconds:2,adjustRegion:true},f.signal.signal,()=>{})
}
function dragBox(f,x=120) {
  f.win.emit('pointerdown',{target:f.child}); f.win.emit('pointermove',{clientX:x,clientY:130});f.win.emit('pointerup',{clientX:x,clientY:130})
}
test('release waits for confirmation; move, resize, then Enter commits exactly once',async()=>{
  const f=fixture(), ready=adjusted(f);dragBox(f);assert.equal(f.layers.size,1)
  f.win.emit('keydown',{key:'ArrowRight'});f.win.emit('keydown',{key:'ArrowDown',shiftKey:true})
  f.win.emit('keydown',{key:'Enter'});assert.deepEqual((await ready).rect,{x:71,y:80,width:50,height:51});f.assertClean()
})
test('redrag replaces the tentative crop; click inside confirms it',async()=>{
  const f=fixture(), ready=adjusted(f);dragBox(f);dragBox(f,170)
  f.win.emit('pointerdown',{target:f.child,clientX:145,clientY:92});f.win.emit('pointerup',{clientX:145,clientY:92})
  assert.equal((await ready).rect.width,100);f.assertClean()
})
test('stale native crop cannot pass manual confirmation',async()=>{
  const f=fixture();let part=0;f.target.adapter={stamp:()=>part};const ready=adjusted(f);dragBox(f)
  part++;f.win.emit('keydown',{key:'Enter'});await assert.rejects(ready,/inactive/);f.assertClean()
})
test('element hover is throttled and asks only for geometry, never text',async()=>{
  const f=fixture('element');let next,reads=0;f.win.requestAnimationFrame=fn=>{next=fn;return 1}
  f.target.adapter={select(t,g,o){reads++;assert.equal(o.extractText,false);return {rect:{x:70,y:80,width:25,height:25}}}}
  const ready=f.pick();for(let i=0;i<5;i++) f.win.emit('pointermove',{target:f.child});next();assert.equal(reads,1)
  f.win.emit('keydown',{key:'Escape'});await assert.rejects(ready,/cancelled/);f.assertClean()
})

test('outside tap resets the document guide, allowing a fresh drag without losing the session',async()=>{
  const f=fixture(),ready=adjusted(f);dragBox(f)
  f.win.emit('pointerdown',{target:f.child,clientX:169});f.win.emit('pointerup',{clientX:169});f.win.emit('keydown',{key:'Enter'})
  assert.equal(f.layers.size,1);dragBox(f,140);f.win.emit('keydown',{key:'Enter'});assert.equal((await ready).rect.width,70);f.assertClean()
})

test('adjusting a box does not intercept typing, input navigation or IME confirmation',async()=>{
  const f=fixture(),ready=adjusted(f);dragBox(f)
  for (const props of [{target:{closest:()=>({})}},{target:{isContentEditable:true}},{isComposing:true}]) {
    for (const key of ['ArrowRight','Enter']) assert.ok(!f.win.emit('keydown',{...props,key}).stopped)
  }
  assert.equal(f.layers.size,1);f.win.emit('keydown',{key:'Enter'})
  assert.equal((await ready).rect.x,70);f.assertClean()
})
test('scrolling a pending selection reports movement, not a session switch',async()=>{
  const f=fixture(),ready=adjusted(f); dragBox(f)
  f.win.emit('scroll',{target:f.child});await assert.rejects(ready,/scrolled/);f.assertClean()
})
test('unconfirmed drags and point picks reject a changed frame at release',async()=>{
  for (const mode of ['region','element']) {
    const f=fixture(mode);let frame=1;f.target.adapter={stamp:()=>frame}
    const ready=f.pick();f.win.emit('pointerdown',{target:f.child});frame++
    f.win.emit('pointerup',mode==='element'?{}:{clientX:110,clientY:120})
    await assert.rejects(ready,/inactive/);f.assertClean()
  }
})
test('point pick cannot silently return an element covered by another preview child',async()=>{
  const f=fixture('element'),ready=f.pick();f.win.emit('pointerdown',{target:f.child})
  f.doc.elementFromPoint=()=>({parentElement:f.target.root});f.win.emit('pointerup')
  await assert.rejects(ready,/inactive/);f.assertClean()
})
