import {imageContentRect} from './image.js'
import {overlayBounds} from './overlay.js'

// Only a live, versioned occurrence qualifies. Keep no Range, Document, host service or text copy.
const block='[data-textpreview-line],.cm-line,span.line,td,th,h1,h2,h3,h4,h5,h6,p,li,pre'
function ratio(r,b) {
  if (!b?.width || !b.height || r.x<b.left-1 || r.y<b.top-1 || r.x+r.width>b.right+1 || r.y+r.height>b.bottom+1) return
  return {x:(r.x-b.left)/b.width,y:(r.y-b.top)/b.height,width:r.width/b.width,height:r.height/b.height}
}
function status(t,node) {
  switch (t.adapter.id) {
    case 'image': return node.complete && node.naturalWidth && [node.naturalWidth,node.naturalHeight].join(':')
    case 'pdf': {
      const page=node.closest('.page[data-page-number]')
      if (!page?.hasAttribute('data-loaded') || page.hasAttribute('data-pdf-page-failed')) return
      const layer=page.querySelector(':scope > .textLayer')
      if (!layer || layer.hidden) return
      return [page.dataset.pageNumber,layer.getAttribute('data-main-rotation') || '0'].join(':')
    }
    case 'office': {
      const area=t.root.querySelector('[data-office-document-area]')
      if (!area || area.parentElement?.getAttribute('aria-modal')==='true') return
      if (node.dataset.officePagePreview!=null) return 'page:'+node.dataset.officePagePreview
      const id=area.getAttribute('aria-labelledby')
      const selected=area.parentElement.querySelectorAll('[role=tablist] [role=tab][aria-selected=true]')
      if (id && selected.length===1 && selected[0].id===id) return id+':'+selected[0].textContent
      return
    }
    case 'text': {
      // CodeMirror recycles line nodes. A rendered line is not a stable source offset.
      if (node.closest('.cm-editor')) return
      const b=node.getBoundingClientRect()
      return [node.dataset.textpreviewLine,b.width,b.height,node.ownerDocument.defaultView.getComputedStyle(node).font].join(':')
    }
  }
}
function bounds(t,node) { return t.adapter.id==='image' ? imageContentRect(node) : node.getBoundingClientRect() }

export function rememberPreview(t,s,g) {
  if (typeof WeakRef==='undefined' || !t.verified || !t.version || s.sensitive) return
  const id=t.adapter.id, link={id,session:t.sessionId,tab:t.tabId,renderer:t.rendererId,instance:new WeakRef(t.instance)}
  if (id==='sheet') return s.sheet && s.cells ? link : undefined
  let node, rect=s.rect
  if (id==='image') node=t.instance
  if (id==='pdf' && s.page && !s.details?.some(d=>d.页 && d.页!==s.page)) {
    const pages=t.instance.querySelectorAll('.page[data-page-number="'+s.page+'"]')
    if (pages.length===1) node=pages[0].querySelector(':scope > .canvasWrapper')
  }
  if (id==='office') {
    if (s.page) {
      const pages=t.instance.querySelectorAll('canvas[data-office-page-preview="'+(s.page-1)+'"]')
      if (pages.length===1) node=pages[0]
    } else if (s.slide) node=t.instance.firstElementChild
  }
  if (id==='text' && s.kind!=='region') {
    node=g.element?.closest(block)
    if (g.range && !node?.contains(g.range.endContainer)) return
  }
  if (!node || !t.root.contains(node)) return
  const key=status(t,node), box=ratio(rect,bounds(t,node))
  if (key && box) return {...link,key,box,node:new WeakRef(node)}
}

export function recalledRect(t,n) {
  const link=n.link
  if (!link || !t.verified || !t.version || n.version!==t.version || n.stale || n.unverified || t.contentId!==n.address ||
      t.tabId!==link.tab || t.sessionId!==link.session || t.rendererId!==link.renderer || t.adapter.id!==link.id ||
      link.instance.deref()!==t.instance || !t.root.contains(t.instance)) return
  if (link.id==='sheet') {
    const s=t.adapter.select(t,{kind:'cell'},{extractText:false})
    if (s?.cells===n.selection.cells && s?.sheet===n.selection.sheet) return s.rect
    return
  }
  const node=link.node.deref()
  if (!node?.isConnected || !t.root.contains(node) || node.closest('[hidden],[inert]') || status(t,node)!==link.key) return
  const b=bounds(t,node), p=link.box
  if (!b?.width || !b.height) return
  return {x:b.left+p.x*b.width,y:b.top+p.y*b.height,width:p.width*b.width,height:p.height*b.height}
}

// Never scroll the application or activate another tab. Revalidate geometry while the marker is visible.
export function flashPreview(resolve,n,number,finished) {
  const t=resolve(), doc=t.root.ownerDocument, win=doc.defaultView
  const original=recalledRect(t,n)
  if (!original) throw Error('noAnchor')
  if (t.adapter.id!=='sheet') {
    for (let port=n.link.node.deref()?.parentElement; port && t.root.contains(port); port=port.parentElement) {
      const css=win.getComputedStyle(port), b=port.getBoundingClientRect(), r=recalledRect(t,n)
      if (!r) throw Error('noAnchor')
      if (/auto|scroll/.test(css.overflowY) && (r.y<b.top || r.y+r.height>b.bottom)) port.scrollTop+=r.y-b.top+(r.height-b.height)/2
      if (/auto|scroll/.test(css.overflowX) && (r.x<b.left || r.x+r.width>b.right)) port.scrollLeft+=r.x-b.left+(r.width-b.width)/2
    }
  }
  const r=recalledRect(resolve(),n), b=overlayBounds(t)
  if (!r) throw Error('noAnchor')
  const left=Math.max(r.x,b.left), top=Math.max(r.y,b.top)
  const width=Math.min(b.right,r.x+r.width)-left, height=Math.min(b.bottom,r.y+r.height)-top
  if (!(width>0 && height>0)) throw Error('noAnchor')
  const mark=doc.createElement('div'), tag=doc.createElement('span')
  mark.setAttribute('aria-hidden','true'); tag.textContent=String(number); mark.append(tag)
  Object.assign(mark.style,{position:'fixed',pointerEvents:'none',zIndex:'2147483646',left:left+'px',top:top+'px',
    width:width+'px',height:height+'px',boxSizing:'border-box',border:'2px solid var(--dsw-alias-state-business-primary)',
    background:'color-mix(in srgb,var(--dsw-alias-state-business-primary) 18%,transparent)'})
  Object.assign(tag.style,{position:'absolute',top:top>b.top+24?'-23px':'0',left:'0',padding:'0 5px',borderRadius:'5px',
    font:'bold 13px/21px system-ui',color:'var(--dsw-alias-label-primary-foreground)',background:'var(--dsw-alias-button-primary-fill)'})
  doc.body.append(mark)
  const sub=new AbortController(), events={signal:sub.signal,capture:true}
  function stop() {
    if (sub.signal.aborted) return
    clearTimeout(timer); clearInterval(watch); sub.abort(); mark.remove(); finished?.()
  }
  function check() {
    try {
      const now=recalledRect(resolve(),n)
      if (!now || Object.keys(r).some(k=>Math.abs(r[k]-now[k])>0.5)) stop()
    } catch { stop() }
  }
  const timer=setTimeout(stop,2600), watch=setInterval(check,120)
  win.addEventListener('scroll',check,events); win.addEventListener('resize',stop,events)
  win.addEventListener('keydown',e=>{if (e.key==='Escape') stop()},events)
  doc.addEventListener('visibilitychange',stop,events)
  return stop
}
