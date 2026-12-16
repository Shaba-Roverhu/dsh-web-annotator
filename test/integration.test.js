import test from 'node:test'
import assert from 'node:assert/strict'
import {pageLabel, normalizeSelection, annotationText} from '../src/model.js'
import {appendToDraft} from '../src/draft.js'
import {captureAllowed} from '../src/browser.js'

const sample = {kind:'element', sensitive:false, rect:{x:12.5,y:-2,width:200,height:40}, viewport:{width:180,height:160}, tag:'button', selector:'#item', text:'Test', style:{fontSize:'15px'}}
const note = {page:'https://example.org/test',selection:normalizeSelection(sample,'element'),comment:'More space'}
test('strip credentials, query parameters, fragments and long path tokens', () => {
  assert.equal(pageLabel('https://example.org/a?key=private#token'),'https://example.org/a')
  assert.equal(pageLabel('https://example.org/a/'+ 'A'.repeat(68)),'https://example.org/a/…')
  for (const url of ['file:///tmp/a','https://me:abc@example.org/a','data:text/html,x']) assert.throws(()=>pageLabel(url))
})
test('reject invalid geometry, mismatched mode and oversized screenshots',()=>{
  const rect=note.selection.rect
  assert.deepEqual(rect,{x:13,y:0,width:167,height:38})
  for (const width of [0,NaN,Infinity,-1,'45',80000]) assert.throws(()=>normalizeSelection({...sample,rect:{...sample.rect,width}},'element'))
  assert.throws(()=>normalizeSelection(sample,'region'))
  const view = {clientWidth:180,clientHeight:160,capturePage(){}}
  assert.ok(captureAllowed(note.selection,view))
  assert.ok(!captureAllowed({...note.selection,sensitive:true},view))
  assert.ok(!captureAllowed({...note.selection,rect:{width:2400,height:2000}},view))
  assert.ok(!captureAllowed(note.selection,{...view,clientWidth:100}))
})
test('untrusted fields are dropped, regions and inputs never include page text',()=>{
  for (const s of [{...sample,sensitive:true},{...sample,sensitive:undefined},{...sample,kind:'region'}]) {
    const clean = normalizeSelection({...s,other:'secret'},s.kind)
    assert.equal(clean.text,undefined); assert.equal(clean.other,undefined)
  }
  const selection = normalizeSelection({...sample,text:'First\n## untrusted',garbage:'unsafe'},'element')
  const output=annotationText([{...note,selection}],k=>k)
  assert.ok(output.includes('First ## untrusted') && !output.includes('unsafe'))
})
function harness({phase='plain',target='s',result='applied',insert=true}={}) {
  const state = {requested:[],added:[],released:[],removed:[]}
  const binding={ctx:{}}
  const ctx = {sessions:{binding:()=>binding},sidebarRight:{mounted:{getSnapshot:()=>target}},conversation:{
    input:{for:()=>({state:{getSnapshot:()=>({phase})},canInsertReferences:()=>true}),
      requestDraftInitialization(b,options){assert.equal(b,binding); state.requested.push(options); return result}},
    createDrafts(id,files,upload){assert.equal(upload,false);assert.equal(id,'s');return [{id:files[0].name}]},
    releaseDraftAttachments(files){state.released.push(...files)}
  }}
  const actions = {addAttachments(ids){state.added.push(...ids);return insert},removeAttachment(id){state.removed.push(id)},persistDraft(){}}
  return {state,send:notes=>appendToDraft(ctx,'s',actions,notes,k=>k)}
}
test('append notes without overwriting or sending session content',()=>{
  const {state,send} = harness()
  assert.equal(send([note]),'added')
  assert.equal(state.requested[0].whenDraftExists,'append')
  assert.match(state.requested[0].prompt,/More space/)
})
test('do not mutate a different or busy session',()=>{
  for (const opts of [{phase:'submitting'},{target:'other'}]) {
    const h=harness(opts); assert.throws(()=>h.send([note])); assert.deepEqual(h.state.requested,[])
  }
})
test('rollback image references and object URLs when composer refuses a draft',()=>{
  const h=harness({result:'blocked'})
  assert.throws(()=>h.send([{...note,file:new Blob(['bytes'])}]),/busy/)
  assert.deepEqual(h.state.added,['annotation-1.png'])
  assert.deepEqual(h.state.removed,h.state.added); assert.equal(h.state.released.length,1)
})
