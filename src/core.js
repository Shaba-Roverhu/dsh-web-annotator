import {activeGuest, pickPage} from './browser.js'
import {pageLabel} from './model.js'
import {previewRecord, previewMeta, previewVisible, samePreview} from './resolver.js'
import {selectPreview, nativeGesture, overlayBounds} from './overlay.js'
import {officeAdapter} from './office.js'
import {sheetAdapter} from './sheet.js'
import {pdfAdapter} from './pdf.js'
import {imageAdapter} from './image.js'
import {textAdapter} from './text.js'
import {captureSelection} from './capture.js'
import {MIB} from './config.js'
import {rememberPreview} from './locator.js'

const browserAdapter = {id:'browser', modes:()=>['element','region'],
  canCapture:t=>typeof t.instance.capturePage==='function',
  hint:()=> '点选网页元素，或拖动框选可见区域。', pick:pickPage}

// Unknown document renderers can only contribute visible geometry. In particular,
// an HTML sandbox is never entered and its scroll position is not inferred.
const regionAdapter = {
  id:'region', match:()=>true, modes:()=>['region'], canCapture:()=>false,
  surface:t=>t.root.querySelector('iframe[data-html-preview]') || t.root,
  hint:()=> '此预览仅支持在可见区域框选，不读取内部文字或截图。',
  select(t,{rect}) {
    const node=t.surface, r=node.getBoundingClientRect()
    const frame=node.tagName==='IFRAME'
    const x=rect.x-r.left+(frame?0:node.scrollLeft), y=rect.y-r.top+(frame?0:node.scrollTop)
    const w=frame?r.width:node.scrollWidth, h=frame?r.height:node.scrollHeight
    return {kind:'region',rect,position:{x,y,width:rect.width,height:rect.height},
      normalized:{x:x/w,y:y/h,width:rect.width/w,height:rect.height/h},
      space:frame?'内嵌预览可见窗口（像素）':'预览容器（像素）',
      warning:'仅记录选区位置，无法确定内部滚动偏移、原文或截图。'}
  }
}

const documentAdapters = [officeAdapter,pdfAdapter,sheetAdapter,imageAdapter,textAdapter]
const renderers = new Map([
  // OfficeBody keeps its renderer ID when it falls back to PDF.js or FortuneSheet.
  ['office',[officeAdapter,pdfAdapter,sheetAdapter]], ['pdf',[pdfAdapter]], ['excel',[sheetAdapter]], ['image',[imageAdapter]],
  ['code',[textAdapter]], ['text',[textAdapter]], ['markdown',[textAdapter]]
])

export function detectCapabilities(target, adapters=documentAdapters) {
  // Treat an unrecognized renderer as geometry only, even if its content mimics another renderer.
  const allowed=target.kind==='text' ? renderers.get(target.renderer) ?? [] : adapters
  const candidates = target.kind==='browser' ? [browserAdapter] : [...allowed,regionAdapter]
  for (const adapter of candidates) {
    try {
      if (adapter.match && !adapter.match(target)) continue
      const modes=adapter.modes(target)
      if (!modes.length) continue
      const surface=adapter.surface?.(target) || target.root
      if (!previewVisible(surface)) continue
      return {...target,adapter,surface,modes,hint:adapter.hint?.(target),canCapture:!!adapter.canCapture?.(target)}
    } catch { /* A renderer can disappear while a native view switches to fallback. */ }
  }
  throw Error('choosePreview')
}

const instanceSelectors = {
  office:'[data-office-viewport]', pdf:'[data-pdf-preview]', sheet:'[data-excel-preview] .fortune-container',
  image:'[data-image-preview] img', text:'[data-textpreview-plain], [data-document-markdown], .cm-editor',
  region:'iframe[data-html-preview]'
}

function instanceOf(target, adapter) {
  return target.kind==='browser' ? target.instance : target.root.querySelector(instanceSelectors[adapter.id]) || target.surface || target.root
}

export function resolvePreview(ctx,sessionId,doc=document) {
  const base=previewRecord(ctx,sessionId,doc)
  if (base.kind==='browser') {
    base.instance=base.root=activeGuest(ctx.sidebarRight,sessionId)
    base.url=base.instance.getURL()
    base.name=pageLabel(base.url)
  } else {
    if (!base.root.firstElementChild || base.root.querySelector('[data-document-loading]')) throw Error('notReady')
  }
  const target=detectCapabilities(base)
  if (target.adapter===regionAdapter && target.renderer==='code' && target.root.querySelector(':scope > p[role="alert"]')) throw Error('viewerFailed')
  if (target.adapter===regionAdapter && ['pdf','office','image','excel','code','markdown','text'].includes(target.renderer)) throw Error('notReady')
  if (target.renderer==='html' && target.surface.tagName!=='IFRAME') throw Error('notReady')
  target.instance=instanceOf(target,target.adapter)
  return target
}

export function captureBudget(notes,options) {
  const used=notes.reduce((sum,n)=>sum+(n.file?.size || 0),0)
  return Math.min(options.maxImageMiB*MIB,options.maxTotalMiB*MIB-used)
}

export function checkedNotes(ctx,sessionId,notes) {
  const open=ctx.sidebarRight.openTabs.getSnapshot()
  return notes.map(n=>{
    if (!n.address) return n
    const found=open.some(t=>t.sessionId===sessionId && t.contentId===n.address)
    const meta=found && previewMeta(ctx,n.address)
    if (meta?.status==='failed' || (n.version && meta?.value?.version && n.version!==meta.value.version)) return {...n,stale:true}
    return (!n.version || !meta?.value?.version || meta.status!=='live') ? {...n,unverified:true} : n
  })
}

function cropStamp(target,options) {
  const r=target.surface.getBoundingClientRect()
  return [r.left,r.top,r.width,r.height,target.root.scrollTop,target.root.scrollLeft,
    target.adapter.stamp?.(target,options)].join('|')
}

function visibleCrop(target,selected) {
  const b=overlayBounds(target), r=selected.rect
  const left=Math.max(r.x,b.left), top=Math.max(r.y,b.top)
  const width=Math.min(r.x+r.width,b.right)-left, height=Math.min(r.y+r.height,b.bottom)-top
  if (!(width>0 && height>0)) throw Error('invalid')
  return {...selected,rect:{x:left,y:top,width,height}}
}

function verifyRect(r) {
  return r && [r.x,r.y,r.width,r.height].every(Number.isFinite) && r.width>0 && r.height>0
}

export async function pickAnnotation(ctx, target, mode, label, options, signal) {
  const {adapter,sessionId,root,instance,surface}=target
  const doc=root.ownerDocument
  if (signal.aborted || !target.modes.includes(mode)) throw Error('cancelled')
  if (adapter.pick) {
    if (activeGuest(ctx.sidebarRight,sessionId)!==instance || instance.getURL()!==target.url) throw Error('inactive')
    const note=await adapter.pick(ctx.sidebarRight,sessionId,mode,label,options,signal)
    return {...note,type:'网页'}
  }
  let invalid=false
  const invalidate=()=>{ invalid=true }
  const guard=()=>{
    if (signal.aborted || doc.hidden) throw Error('cancelled')
    const next=previewRecord(ctx,sessionId,doc)
    if (invalid || !previewVisible(surface) || !root.contains(instance) || !root.contains(surface) ||
        (target.verified && !next.verified) || !samePreview(target,{...next,instance:instanceOf({...next,surface},adapter)})) throw Error('inactive')
  }
  const onReload=e=>{
    if (target.frame.contains(e.target) && e.target.closest?.('[data-textpreview-tool=reload],[data-textpreview-reload-now]')) invalidate()
  }
  const onTab=()=>{try {guard()} catch {invalidate()}}
  const clean=[]
  try {
    guard()
    doc.addEventListener('click',onReload,true); clean.push(()=>doc.removeEventListener('click',onReload,true))
    root.addEventListener('load',invalidate,true); clean.push(()=>root.removeEventListener('load',invalidate,true))
    for (const observable of [ctx.sidebarRight.mounted,ctx.sidebarRight.openTabs]) {
      if (observable.subscribe) clean.push(observable.subscribe(onTab))
    }
    doc.addEventListener('visibilitychange',onTab); clean.push(()=>doc.removeEventListener('visibilitychange',onTab))
    if (target.version) {
      const metadata=(ctx.get?.('resources') ?? ctx.resources)?.source?.(target.contentId)
      if (metadata?.subscribe) clean.push(metadata.subscribe(onTab))
    }
    if (typeof MutationObserver!=='undefined') {
      const observer=new MutationObserver(records=>{
        for (const change of records) {
          if (change.type==='attributes' || Array.from(change.removedNodes).some(node=>node===instance || node.contains(instance))) return invalidate()
        }
      })
      observer.observe(target.body,{attributes:true,attributeFilter:['aria-hidden','inert','hidden']})
      observer.observe(target.frame,{attributes:true,attributeFilter:['data-textpreview-url','data-document-preview','data-textpreview-state']})
      observer.observe(root,{childList:true,subtree:true})
      clean.push(()=>observer.disconnect())
    }
    const native = mode==='cell' || (adapter.id==='office' && mode==='text')
    const existing=!options.fresh && !native && mode==='text' && nativeGesture(target)
    const gesture=native ? {kind:mode,element:surface} : existing || await selectPreview(target,mode,label,options,signal,guard)
    guard()
    const s=adapter.select(target,gesture,{...options,includeContext:options.extractText && options.includeContext && options.contextLength>0})
    if (!verifyRect(s?.rect)) {
      const error=Error(native?'noSelection':'invalid')
      if (s?.warning) error.notice=s.warning
      throw error
    }
    if (!s.space || s.space==='client') s.space=({office:'原生文档',image:'原始图片',pdf:'页面',sheet:'表格视口',text:'预览内容'})[adapter.id]+'（像素）'
    if (!options.extractText || s.sensitive) { delete s.text; delete s.context }
    if (s.details?.渲染) s.details.渲染=({code:'代码查看器',text:'文本',markdown:'渲染后的 Markdown'})[s.details.渲染] || target.type
    if (adapter.id==='sheet' && !s.normalized && s.position) {
      const b=surface.getBoundingClientRect(),p=s.position
      if (b.width>0 && b.height>0) s.normalized={x:p.x/b.width,y:p.y/b.height,width:p.width/b.width,height:p.height/b.height}
    }
    if (!options.includeContext || !options.contextLength) delete s.context
    if (typeof s.context==='string') s.context=s.context.slice(0,options.contextLength)
    let file=null
    if (options.withImage && !s.sensitive && s.sources?.length) {
      try {
        const stamp=cropStamp(target,options)
        const stable=()=>{
          guard()
          if (cropStamp(target,options)!==stamp || s.sources.some(o=>!root.contains(o.node))) { invalidate(); throw Error('inactive') }
        }
        file=await captureSelection(target,visibleCrop(target,s),options,stable)
        stable()
      } catch { file=null }
    }
    guard()
    // Do not retain the Range, frame, guest, source bitmaps or host services in session state.
    let link
    try { link=rememberPreview(target,s,gesture) } catch { /* optional, never guess an anchor */ }
    const source=({office:'原生 Office 可见标记',sheet:'FortuneSheet 可见表格',pdf:target.ext==='pdf'?'PDF 预览':'转换后的 PDF 预览',
      image:'原图像素',text:'已渲染的可见内容',region:'可见窗口位置'})[adapter.id]
    delete s.sources
    return {type:target.type,name:target.name,path:options.includePath?target.path:undefined,source,link,
      address:target.contentId,version:target.version,selection:s,file,skipped:!!options.withImage && !file}
  } finally { for (const dispose of clean.reverse()) dispose?.() }
}
