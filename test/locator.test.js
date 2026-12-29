import test from 'node:test'
import assert from 'node:assert/strict'
import {rememberPreview,recalledRect,flashPreview} from '../src/locator.js'

function fixture(id='image') {
  const box={left:10,top:20,width:200,height:100,right:210,bottom:120}
  const instance={getBoundingClientRect:()=>box,complete:true,naturalWidth:800,naturalHeight:400,closest:()=>null,isConnected:true}
  const root={contains:n=>n===instance}
  const target={instance,root,adapter:{id},tabId:12,sessionId:'local',contentId:'file://test',rendererId:id,version:'rev',verified:true}
  const selection={rect:{x:30,y:40,width:100,height:25},kind:'region'}
  function record(g={}) {return {selection,version:target.version,address:target.contentId,link:rememberPreview(target,selection,g)}}
  return {target,selection,record,box,instance,root}
}
test('reproject only within the original live image occurrence and version',()=>{
  const {target:t,selection,record,box,instance}=fixture(), n=record()
  assert.deepEqual(recalledRect(t,n),selection.rect)
  box.left=-30; box.width=400; box.height=200
  assert.deepEqual(recalledRect(t,n),{x:10,y:60,width:200,height:50})
  for (const k of ['sessionId','tabId','rendererId','contentId','verified','instance','version']) assert.equal(recalledRect({...t,[k]:null},n),undefined,k)
  for (const k of ['stale','unverified']) assert.equal(recalledRect(t,{...n,[k]:true}),undefined)
  instance.naturalWidth=801; assert.equal(recalledRect(t,n),undefined)
  instance.isConnected=false; instance.naturalWidth=800; assert.equal(recalledRect(t,n),undefined)
  assert.doesNotMatch(JSON.stringify(n.link),/naturalWidth|file:|ownerDocument/)
})
test('sandbox, sensitive, unverifiable and detached anchors never scroll',()=>{
  const {target:t,record,selection}=fixture('region')
  assert.equal(record().link,undefined); t.adapter.id='image'; t.verified=false; assert.equal(record().link,undefined)
  t.verified=true; selection.sensitive=true; assert.equal(record().link,undefined)
  t.root.ownerDocument={}; assert.throws(()=>flashPreview(()=>t,record(),1),/noAnchor/)
})
test('spreadsheet recall requires the same active tab and exact address, never cell text',()=>{
  const {target:t,selection:s,record}=fixture('sheet'); s.cells='A3:C8';s.sheet='current';s.kind='cell'
  const n=record(); let active={...s}; t.adapter.select=(_,g,o)=>{assert.equal(o.extractText,false);return active}
  assert.deepEqual(recalledRect(t,n),s.rect);active.sheet='other';assert.equal(recalledRect(t,n),undefined)
  active.sheet=s.sheet;active.cells='C3';assert.equal(recalledRect(t,n),undefined)
})
test('PDF recall refuses rotation, multi-page unions and unloaded layers',()=>{
  const {target:t,selection:s,record,instance}=fixture('pdf');let rotation='0'
  const layer={getAttribute:()=>rotation}; const page={dataset:{pageNumber:'2'},hasAttribute:k=>k==='data-loaded',querySelector:k=>k.includes('textLayer')?layer:instance}
  instance.closest=k=>k.startsWith('.page')?page:null;instance.querySelectorAll=()=>[page]
  s.page=2;s.details=[{页:2}];const n=record();assert.deepEqual(recalledRect(t,n),s.rect)
  rotation='90';assert.equal(recalledRect(t,n),undefined);rotation='0';layer.hidden=true;assert.equal(recalledRect(t,n),undefined)
  layer.hidden=false;s.details.push({页:3});assert.equal(record().link,undefined)
})
test('flash removes its pointer-transparent marker on escape and dispose',()=>{
  const {target:t,record,box,root}=fixture();const win=Object.assign(new EventTarget(),{innerWidth:640,innerHeight:480})
  let active,removed=0;root.getBoundingClientRect=()=>box
  root.ownerDocument=Object.assign(new EventTarget(),{defaultView:win,body:{append(n){active=n}},createElement:()=>({style:{},setAttribute(){},append(n){this.tag=n},remove(){removed++}})})
  const end=flashPreview(()=>t,record(),2);assert.equal(active.style.pointerEvents,'none');assert.equal(active.tag.textContent,'2')
  win.dispatchEvent(Object.assign(new Event('keydown'),{key:'Escape'}));assert.equal(removed,1);end()
})
