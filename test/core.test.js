import test from 'node:test'
import assert from 'node:assert/strict'
import {resolvePreview,pickAnnotation,checkedNotes,detectCapabilities} from '../src/core.js'
import {fileIdentity,previewType,samePreview} from '../src/resolver.js'
import {labels,panelControls,makePanel} from '../src/ui.js'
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
const uri='dsh-resource://file/session/a/%E4%B8%AD%20A.html?host=h'
function preview(){
  const doc=new Bus(), win=Object.assign(new Bus(),{innerWidth:800,innerHeight:600})
  doc.defaultView=win
  const layers=new Set();doc.body={append:n=>layers.add(n)};doc.createElement=()=>({setAttribute(){},style:{},append(){},remove(){layers.delete(this)}})
  function node(dataset={},tagName='DIV') {
    return Object.assign(new Bus(),{dataset,tagName,ownerDocument:doc,isConnected:true,scrollLeft:0,scrollTop:0,scrollWidth:300,scrollHeight:200,
      checkVisibility(){return !this.hide},getBoundingClientRect(){return {left:10,top:20,width:300,height:200,right:310,bottom:220}},
      contains(el) { return this===el || !!(el?.parent && this.contains(el.parent)) },
      closest(sel){
        if (sel.includes('sidebar-right-session')) return side
        if (sel.includes('dockkit-content')) return body
        if (sel.includes('textpreview-state')) return frame
        return null
      },querySelector(){return null}})
  }
  const side=node({sidebarRightSession:'a'}), body=node({dockkitContent:'doc'})
  const frame=node({textpreviewUrl:uri,documentPreview:'@deepseek-ai/dsh-client-ui-sidebar-documentpreview/html'})
  const root=node(), surface=node({},'IFRAME')
  frame.parent=body; root.parent=frame; surface.parent=root; root.firstElementChild=surface
  root.querySelector=s=>s.includes('iframe[')?root.firstElementChild:null
  frame.querySelector=s=>s.includes('textpreview-body')?root:s.includes('changed')&&frame.changed?{}:null
  doc.querySelectorAll=()=>[frame];doc.elementFromPoint=()=>surface
  const tab={kind:'text',tabId:'doc',sessionId:'a',contentId:uri}
  const meta={status:'live',value:{absolutePath:'/example/中 A.html',version:'v1'}}
  const listeners=new Set()
  const store=getSnapshot=>({getSnapshot,subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn)}})
  const state={mounted:'a',current:'doc',visible:true}
  const ctx={sidebarRight:{openTabs:store(()=>[tab]),mounted:store(()=>state.mounted),active:()=>({id:state.current,kind:'text',contentId:uri}),isShowingIn:()=>state.visible},get:()=>({source:()=>store(()=>meta)})}
  const resolve=()=>resolvePreview(ctx,'a',doc),signal=new AbortController()
  const pick=()=>pickAnnotation(ctx,resolve(),'region','框选',{timeoutSeconds:1,withImage:true,includePath:false},signal.signal)
  function finish(){win.emit('pointerdown',{target:[...layers][0]});win.emit('pointerup',{clientX:130,clientY:120})}
  const clean=()=>assert.equal(layers.size+listeners.size+win.count()+doc.count()+root.count(),0)
  return {state,tab,meta,body,frame,root,surface,side,doc,win,ctx,signal,pick,finish,clean,resolve,listeners}
}
test('resource parsing rejects a foreign session, missing file and malformed path',()=>{
  assert.deepEqual(fileIdentity(uri,'a'),{path:'中 A.html',name:'中 A.html',ext:'html'})
  for (const bad of [uri.replace('/a/','/b/'),uri.replace('session','absolute'),uri.replace('%E4','%ZZ'),'dsh-resource://file/session/a/']) assert.throws(()=>fileIdentity(bad,'a'))
})
test('office, rendered vs plain Markdown and delimited formats keep their identity',()=>{
  for (const [renderer,ext,type] of [['office','docx','Word'],['office','ppt','PowerPoint'],['office','xlsx','Excel'],['text','md','Markdown 源码'],['markdown','md','Markdown'],['excel','csv','CSV'],['excel','tsv','TSV']]) assert.equal(previewType(renderer,ext),type)
})
test('the shared code viewer preserves plain text and Markdown source identities',()=>{
  for (const renderer of ['text','code']) {
    for (const ext of ['md','markdown']) assert.equal(previewType(renderer,ext),'Markdown 源码')
    for (const ext of ['txt','log','text']) assert.equal(previewType(renderer,ext),'文本')
  }
  assert.equal(previewType('code','js'),'代码')
  assert.equal(previewType('markdown','md'),'Markdown')
})
test('a failed code viewer is not a pending load or a selectable error paragraph',()=>{
  const f=preview();f.frame.dataset.documentPreview='@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code'
  f.root.querySelector=s=>s.includes('data-code-viewer-loading')?{}:null
  assert.throws(f.resolve,/notReady/)
  f.root.querySelector=s=>s.includes('role="alert"')?{}:null
  assert.throws(f.resolve,/viewerFailed/)
  assert.match(labels.viewerFailed,/代码查看器/)
  f.frame.dataset.documentPreview='@deepseek-ai/dsh-client-ui-sidebar-documentpreview/pdf'
  assert.throws(f.resolve,/notReady/)
})

test('active tab, owner, pane, metadata and single visible occurrence must all agree',()=>{
  for (const change of [f=>f.state.current='other',f=>f.state.mounted='b',f=>f.state.visible=false,f=>f.tab.sessionId='b',f=>f.body.dataset.dockkitContent='other',f=>f.side.dataset.sidebarRightSession='b',f=>f.doc.querySelectorAll=()=>[f.frame,f.frame],f=>f.frame.hide=true,f=>f.frame.changed=true,f=>f.meta.status='failed',f=>f.surface.isConnected=false,f=>f.root.isConnected=false]) {
    const f=preview();change(f);assert.throws(f.resolve,undefined,String(change))
  }
})
test('a sandbox provides local geometry only, never a document, source path or fabricated image',async()=>{
  const f=preview()
  Object.defineProperty(f.surface,'contentDocument',{get:()=>assert.fail('entered iframe')})
  const t=f.resolve();assert.equal(t.type,'HTML');assert.deepEqual(t.modes,['region']);assert.equal(t.canCapture,false)
  const p=f.pick();f.finish();const result=await p;f.clean()
  assert.deepEqual(result.selection.position,{x:60,y:60,width:60,height:40});assert.equal(result.selection.normalized.x,.2)
  assert.equal(result.path,undefined);assert.equal(result.file,null);assert.equal(result.selection.sources,undefined)
  f.meta.value.version='v2';assert.equal(checkedNotes(f.ctx,'a',[result])[0].stale,true);assert.equal(samePreview(t,f.resolve()),false)
})
for (const name of ['hidden','switch-back','reload','version','replacement','close','abort']) test(name+' invalidates a pending annotation and releases all subscriptions',async()=>{
  const f=preview(),p=f.pick()
  if(name==='hidden') f.doc.hidden=true
  if(name==='switch-back'){f.state.mounted='b';for(const notify of f.listeners)notify();f.state.mounted='a'}
  if(name==='reload') f.root.emit('load')
  if(name==='version') f.meta.value.version='v2'
  if(name==='replacement') f.root.firstElementChild={}
  if(name==='close') f.root.isConnected=false
  if(name==='abort') f.signal.abort()
  f.finish();await assert.rejects(p,/inactive|cancelled|choosePreview/);f.clean()
})
test('missing metadata or a closed source is not a verified or a known stale snapshot',()=>{
  const f=preview(),n={address:uri,version:'v1'}
  const check=()=>checkedNotes(f.ctx,'a',[n])[0]
  assert.equal(check(),n);assert.ok(checkedNotes(f.ctx,'a',[{address:uri}])[0].unverified)
  f.meta.status='failed';assert.ok(check().stale)
  f.meta.status='live';f.tab.sessionId='b';assert.ok(check().unverified);assert.ok(!check().stale)
  f.tab.sessionId='a';f.ctx.get=()=>{throw Error('missing')};assert.ok(check().unverified)
})
test('an unknown renderer cannot opt in by embedding the DOM of a known adapter',()=>{
  const f=preview(),fake={id:'text',match:()=>true,modes:()=>['text']}
  const target=detectCapabilities({kind:'text',root:f.root,renderer:'custom'},[fake])
  assert.deepEqual(target.modes,['region']);assert.equal(target.canCapture,false)
})
test('adapter errors do not cross into a hidden preview',()=>{
  const f=preview()
  const t=detectCapabilities({root:f.root},[{match(){throw Error('loading')}}]);assert.equal(t.adapter.id,'region')
  f.frame.dataset.documentPreview='@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office'; assert.throws(f.resolve,/notReady/)
})

// Synchronous hook/DOM double: exercise the real panel handlers, not a visual or Electron test.
function panelHarness(t,setup) {
  const f=preview(), hooks=[], layouts=[], effects=[], cleanup=[], controls=panelControls(), drafts=new Map()
  setup?.(f)
  let i=0, shown=false, tree, inserted=[]
  const react={createElement:(type,props,...children)=>({type,props:props||{},children:children.flat()}),
    useState(initial){const j=i++;if (!(j in hooks)) hooks[j]=initial;return [hooks[j],v=>{hooks[j]=v}]},
    useRef(value){const j=i++;return hooks[j]??={current:value}},useSyncExternalStore:(_,read)=>read(),
    useEffect(fn){effects.push(fn)},useLayoutEffect(fn){layouts.push(fn)}}
  const binding={ctx:{}},input={canInsertReferences:()=>true,state:{getSnapshot:()=>({phase:'plain'})}}
  f.ctx.sessions={binding:()=>binding}; f.ctx.conversation={input:{for:()=>input,requestDraftInitialization:(_,p)=>{inserted.push(p.prompt);return 'applied'}}}
  class Element extends Bus {
    isConnected=true; style={}; offsetWidth=340; offsetHeight=300
    showPopover(){shown=true} hidePopover(){shown=false} matches(){return shown} focus(){} querySelector(){return null}
    getBoundingClientRect(){return {left:2,top:500,bottom:510}}
  }
  const env={HTMLElement:Element,window:f.win,document:f.doc,innerWidth:800,innerHeight:600,ResizeObserver:class {observe(){} disconnect(){}}}
  const saved=Object.getOwnPropertyDescriptors(globalThis)
  Object.assign(globalThis,env);f.doc.getSelection=()=>null
  t.after(()=>{for (const fn of cleanup.reverse()) fn();for (const k of Object.keys(env)){if(saved[k]) Object.defineProperty(globalThis,k,saved[k]);else delete globalThis[k]}})
  const session=makePanel(react,f.ctx,'',drafts,{},controls,x=>x)
  const element=session({sessionId:'a',inputActions:{persistDraft(){}},t:(k,p)=>labels[k]?.replace('{count}',p?.count)})
  const nodes=n=>n && typeof n==='object' ? [n,...n.children.flatMap(nodes)] : []
  function render(){
    i=layouts.length=effects.length=0;tree=element.type(element.props)
    for(const n of nodes(tree))if(n.props.ref)n.props.ref.current??=new Element()
    for(const fn of layouts) {const off=fn();if(typeof off==='function'&&!cleanup.length)cleanup.push(off)}
  }
  render();for(const fn of effects){const off=fn();if(typeof off==='function')cleanup.push(off)}
  controls.get('a').handle(null);render()
  const button=(label,index=0)=>{const match=nodes(tree).filter(n=>n.type==='button' && n.children[0]===label)[index];assert.ok(match,'missing '+label);return match.props}
  const change=(type,value)=>{nodes(tree).find(n=>n.type===type && (type!=='input'||n.props.type==='text')).props.onChange({target:{value}});render()}
  const click=(label,index)=>{const b=button(label,index);assert.ok(!b.disabled);const v=b.onClick();render();return v}
  const check=label=>{const box=nodes(tree).find(n=>n.type==='label' && n.children.includes(label)).children[0];box.props.onChange({target:{checked:true}});render()}
  async function finish(p) { f.finish();f.win.emit('keydown',{key:'Enter'});await p;await new Promise(resolve=>setImmediate(resolve));render() }
  return {f,drafts,render,button,change,click,check,finish,inserted,notes:()=>drafts.get('a')?.notes,edit:()=>drafts.get('a')?.editing}
}
test('checking a failed viewer again uses the same document, not a new browser tab',t=>{
  const p=panelHarness(t,f=>{
    f.frame.dataset.documentPreview='@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code'
    f.root.querySelector=s=>s.includes('role="alert"')?{}:null
  })
  assert.throws(()=>p.button(labels.open),/missing/)
  p.f.frame.dataset.documentPreview='@deepseek-ai/dsh-client-ui-sidebar-documentpreview/html'
  p.f.root.querySelector=s=>s.includes('iframe[')?p.f.surface:null
  p.click('重新检查预览');assert.ok(p.button(labels.region));assert.deepEqual(p.inserted,[])
})
test('panel continuous selection uses fresh items; ordering and edit survive cancelled reselection',async t=>{
  const p=panelHarness(t);p.check(labels.repeat);await p.finish(p.click(labels.region))
  p.change('input','右下角');p.change('textarea','甲');p.click(labels.save)
  assert.equal(p.notes().length,1);await p.finish();p.change('textarea','乙');p.click(labels.save)
  p.f.win.emit('keydown',{key:'Escape'});await new Promise(resolve=>setImmediate(resolve));p.render()
  assert.deepEqual(p.notes().map(n=>n.comment),['甲','乙']);p.click(labels.later);assert.equal(p.notes()[0].comment,'乙')
  p.click(labels.edit,1);const op=p.click(labels.reselect);p.f.win.emit('keydown',{key:'Escape'});await op;p.render()
  assert.equal(p.edit().comment,'甲');assert.equal(p.edit().manualLocation,'右下角');p.change('textarea','修改');p.click(labels.save)
  assert.deepEqual(p.notes().map(n=>n.comment),['乙','修改']);assert.equal(p.button(labels.later,1).disabled,true)
  const add=p.button('加入当前草稿 · 2').onClick;add();add();assert.equal(p.inserted.length,1);assert.equal(p.notes(),undefined)
  assert.match(p.inserted[0],/用户批注：乙[\s\S]*补充定位："右下角"[\s\S]*用户批注：修改/)
})
test('panel keeps the old saved entry until a re-pick is saved, then requires confirmation to clear',async t=>{
  const p=panelHarness(t);await p.finish(p.click(labels.region));p.change('textarea','原批注');p.click(labels.save)
  const saved=p.notes()[0];p.click(labels.edit);await p.finish(p.click(labels.reselect));assert.equal(p.edit().id,saved.id)
  p.change('textarea','待保存');p.click(labels.cancel);assert.equal(p.notes()[0],saved)
  p.click(labels.clear);assert.equal(p.notes().length,1);p.click(labels.confirm);assert.equal(p.notes(),undefined)
})
test('loss of live metadata with the same cached version cancels a pending crop',async()=>{
  const f=preview(), result=f.pick(); f.meta.status='none';f.finish();await assert.rejects(result,/inactive/);f.clean()
})

test('a changed source disables retry with an explanation and preserves the pending comment',async t=>{
  const p=panelHarness(t);await p.finish(p.click(labels.region));p.change('textarea','待核对')
  p.f.meta.value.version='v2';await p.click(labels.reselect);p.render()
  const b=p.button(labels.reselect);assert.equal(b.disabled,true);assert.equal(b.title,labels.retryUnavailable)
  assert.match(b.title,/原预览/);assert.equal(p.edit().comment,'待核对');assert.equal(p.edit().version,'v1')
})
