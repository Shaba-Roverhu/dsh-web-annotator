// Coordinates always stay in CSS client pixels until the individual adapter maps them.
export function overlayBounds(target) {
  const doc = target.root.ownerDocument, win = doc.defaultView
  let left=0, top=0, right=win.innerWidth, bottom=win.innerHeight
  for (const node of new Set([target.root, target.surface || target.root])) {
    const r = node.getBoundingClientRect()
    left=Math.max(left,r.left); top=Math.max(top,r.top)
    right=Math.min(right,r.right); bottom=Math.min(bottom,r.bottom)
  }
  if (!(right > left && bottom > top)) throw Error('inactive')
  return {left,top,right,bottom}
}

export function dragRect(a,b,bounds) {
  const x = Math.max(bounds.left,Math.min(a.x,b.x)), y = Math.max(bounds.top,Math.min(a.y,b.y))
  return {x,y, width:Math.max(0,Math.min(bounds.right,Math.max(a.x,b.x))-x),
    height:Math.max(0,Math.min(bounds.bottom,Math.max(a.y,b.y))-y)}
}

function overlayContains(b,p) {
  return p.x>=b.left && p.y>=b.top && p.x<b.right && p.y<b.bottom
}

export function nativeGesture(target) {
  const root = target.root, selected = root.ownerDocument.getSelection()
  if (!selected || selected.isCollapsed || selected.rangeCount !== 1) return null
  const range = selected.getRangeAt(0).cloneRange()
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  const r = range.getBoundingClientRect(), b = overlayBounds(target)
  const rect = dragRect({x:r.left,y:r.top},{x:r.right,y:r.bottom},b)
  if (rect.width<=0 || rect.height<=0) return null
  const start = {x:rect.x,y:rect.y}, end={x:rect.x+rect.width,y:rect.y+rect.height}
  const el = range.startContainer
  return {kind:'text',rect,start,end,element:el.nodeType===1?el:el.parentElement,range}
}

export function selectPreview(target, mode, label, options, signal, guard) {
  return new Promise((resolve,reject)=>{
    const root=target.root, doc=root.ownerDocument, win=doc.defaultView
    const text = mode === 'text', frame = target.surface?.tagName === 'IFRAME'
    const subscriptions = new AbortController()
    const layer=doc.createElement('div'), box=doc.createElement('div'), hint=doc.createElement('span')
    let pointer, start, element, originalBounds, expires, check, timer, settled=false
    const finish = (value, error) => {
      if (settled) return
      settled = true
      clearTimeout(expires); clearInterval(check); clearTimeout(timer)
      if (hoverFrame!=null) win.cancelAnimationFrame(hoverFrame)
      subscriptions.abort(); layer.remove()
      if (error) reject(error); else resolve(value)
    }
    const fail = (reason='cancelled') => finish(null,Error(reason))
    const safe = fn => event => {
      if (settled) return
      try { guard(); fn(event) } catch (err) { finish(null,err) }
    }
    const on = (node,type,fn) => node.addEventListener(type,fn,{capture:true,signal:subscriptions.signal})
    const point = e=>({x:e.clientX,y:e.clientY})
    const suppress = e=>{e.stopImmediatePropagation(); e.preventDefault()}
    const align = () => {
      const b=overlayBounds(target)
      if (start && !text && Object.keys(b).some(k=>Math.abs(b[k]-originalBounds[k])>0.5)) throw Error('inactive')
      Object.assign(layer.style,{left:b.left+'px',top:b.top+'px',width:(b.right-b.left)+'px',height:(b.bottom-b.top)+'px'})
      return b
    }
    let pending, confirmTap, hoverFrame, hoverEvent, stamp
    const draw=(rect,b)=>{
      if (!rect) { box.style.display='none'; return }
      Object.assign(box.style,{display:'block',left:(rect.x-b.left)+'px',top:(rect.y-b.top)+'px',width:rect.width+'px',height:rect.height+'px'})
      if (mode==='region') hint.textContent=Math.round(rect.width)+' × '+Math.round(rect.height)+' px · '+(pending?'点框内或 Enter 确认 · 方向键移动 · Shift 调尺寸 · 重新拖选 · Esc 取消':label)
      hint.style.top=rect.y-b.top<48?'auto':'8px'
      hint.style.bottom=rect.y-b.top<48?'8px':'auto'
    }
    const hover=safe(()=>{
      hoverFrame=null
      if (pointer!=null || pending) return
      const e=hoverEvent,p=point(e),b=align()
      if (!overlayContains(b,p) || !root.contains(e.target) || e.target.closest?.('button,input,textarea,select,[role=toolbar],[role=tablist],[role=menu]')) return draw(null,b)
      if (target.adapter?.id==='text') {
        const node=e.target.closest?.('.cm-line,.cm-gutterElement,[data-textpreview-line],span.line,.katex-display,.katex,td,th,h1,h2,h3,h4,h5,h6,p,li,pre')
        const r=node && root.contains(node) && node.getBoundingClientRect()
        return draw(r && dragRect({x:r.left,y:r.top},{x:r.right,y:r.bottom},b),b)
      }
      const s=target.adapter?.select(target,{kind:'element',element:e.target,start:p,end:p},{extractText:false})
      draw(s?.rect,b)
    })
    const confirm=()=>{
      align()
      if (!root.contains(pending.element) || stamp!==target.adapter?.stamp?.(target)) return fail('inactive')
      const r=pending.rect
      finish({...pending,start:{x:r.x,y:r.y},end:{x:r.x+r.width,y:r.y+r.height}})
    }
    const keydown=e=>{
      if (e.isComposing) return
      if (e.key==='Escape') { suppress(e); return fail() }
      if (!pending || pointer!=null || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.target?.isContentEditable || e.target?.closest?.('input,textarea,select,[contenteditable],[role=textbox],[role=searchbox],[role=combobox]')) return
      if (e.key==='Enter') { suppress(e); return confirm() }
      const dx=Number(e.key==='ArrowRight')-Number(e.key==='ArrowLeft')
      const dy=Number(e.key==='ArrowDown')-Number(e.key==='ArrowUp')
      if (!dx && !dy) return
      suppress(e)
      const r=pending.rect, b=align()
      if (e.shiftKey) {
        r.width=Math.max(3,Math.min(b.right-r.x,r.width+dx))
        r.height=Math.max(3,Math.min(b.bottom-r.y,r.height+dy))
      } else {
        r.x=Math.max(b.left,Math.min(b.right-r.width,r.x+dx))
        r.y=Math.max(b.top,Math.min(b.bottom-r.height,r.y+dy))
      }
      draw(r,b)
    }
    const down = e=>{
      if (pointer != null || e.button!==0) return
      const p=point(e), b=align()
      if (!overlayContains(b,p) || !(root.contains(e.target) || (frame && e.target===layer))) return
      if (e.target.closest?.('button,input,textarea,select,[role=toolbar],[role=tablist],[role=menu]')) return
      confirmTap=pending && overlayContains({left:pending.rect.x,top:pending.rect.y,
        right:pending.rect.x+pending.rect.width,bottom:pending.rect.y+pending.rect.height},p)
      start=p; element=frame?target.surface:e.target; pointer=e.pointerId; originalBounds=b
      if (!text) {
        if (!pending) stamp=target.adapter?.stamp?.(target)
        suppress(e)
        layer.style.pointerEvents='auto'
        layer.setPointerCapture?.(e.pointerId)
      }
    }
    const move = e=>{
      if (text) return
      if (mode==='element' && pointer==null && win.requestAnimationFrame) {
        hoverEvent=e; hoverFrame ??= win.requestAnimationFrame(hover); return
      }
      if (pointer!==e.pointerId) return
      suppress(e)
      if (mode==='element') return
      const b=align(), rect=dragRect(start,point(e),b)
      if (pending && Math.hypot(e.clientX-start.x,e.clientY-start.y)<3) return
      draw(rect,b)
    }
    const up = e=>{
      if (pointer!==e.pointerId) return
      if (text) {
        // Allow the editor’s native pointerup and selection transaction to finish.
        timer=setTimeout(safe(()=>{
          const value=nativeGesture(target)
          if (!value) return fail('noSelection')
          finish(value)
        }),24)
        return
      }
      suppress(e)
      const b=align(), end=point(e)
      if (!overlayContains(b,end)) return fail()
      if (stamp!==target.adapter?.stamp?.(target)) return fail('inactive')
      if (pending && Math.hypot(end.x-start.x,end.y-start.y)<3) {
        if (confirmTap) return confirm()
        pending=null; start=null; pointer=null; draw(null); hint.textContent=label
        layer.style.pointerEvents=frame?'auto':'none'
        return
      }
      const rect=dragRect(start,end,b)
      if (mode==='region' && (rect.width<3 || rect.height<3)) return fail('invalid')
      if (mode==='element' && Math.hypot(end.x-start.x,end.y-start.y)>6) return fail('invalid')
      // Let click target the disposable shield, not the underlying link or cell.
      layer.style.pointerEvents='none'
      const hit=doc.elementFromPoint(end.x,end.y)
      layer.style.pointerEvents='auto'
      if (!root.contains(hit) || !root.contains(element)) return fail('inactive')
      if (mode==='element' && hit!==element) return fail('inactive')
      if (mode==='element' || rect.width<1 || rect.height<1) {
        rect.x=start.x; rect.y=start.y; rect.width=1; rect.height=1
      }
      if (mode==='region' && options.adjustRegion===true) {
        pending={kind:mode,element,rect}; pointer=null
        layer.style.pointerEvents=frame?'auto':'none'
        return draw(rect,b)
      }
      finish({kind:mode,start,end,element,rect})
    }
    try {
      if (signal.aborted) return fail()
      guard(); align()
      layer.setAttribute('data-smart-annotation',mode)
      layer.setAttribute('role','status')
      Object.assign(layer.style,{position:'fixed',zIndex:'2147483646',pointerEvents:frame?'auto':'none',
        overflow:'hidden',cursor:'crosshair',boxSizing:'border-box',outline:'2px solid var(--dsw-alias-state-business-primary)',outlineOffset:'-2px'})
      Object.assign(box.style,{position:'absolute',display:'none',boxSizing:'border-box',pointerEvents:'none',
        border:'2px solid var(--dsw-alias-state-business-primary)',background:'color-mix(in srgb,var(--dsw-alias-state-business-primary) 14%,transparent)'})
      Object.assign(hint.style,{position:'absolute',top:'8px',left:'50%',transform:'translateX(-50%)',maxWidth:'95%',pointerEvents:'none',
        color:'var(--dsw-alias-label-primary-foreground)',background:'var(--dsw-alias-button-primary-fill)',
        padding:'6px 10px',borderRadius:'9px',font:'13px/1.4 system-ui',userSelect:'none'})
      hint.textContent=label; layer.append(box,hint); doc.body.append(layer)
      on(win,'pointerdown',safe(down)); on(win,'pointermove',safe(move)); on(win,'pointerup',safe(up))
      // A collapsed drag on a Markdown link is not consent to navigate.
      if (text) on(win,'click',e=>{if (pointer!=null && root.contains(e.target)) suppress(e)})
      on(win,'pointercancel',e=>{if (e.pointerId===pointer) fail()})
      on(win,'keydown',safe(keydown))
      if (!text) on(win,'click',e=>{if (start && root.contains(e.target)) suppress(e)})
      on(win,'pagehide',()=>fail()); on(signal,'abort',()=>fail())
      on(doc,'visibilitychange',()=>{if(doc.hidden) fail()})
      on(win,'scroll',safe(e=>{
        if (start && !text && (root.contains(e.target) || e.target===doc)) return fail('scrolled')
        if (!start) draw(null)
        align()
      }))
      on(win,'resize',safe(align))
      check=setInterval(safe(align),125)
      expires=setTimeout(()=>fail('timeout'),options.timeoutSeconds*1000)
    } catch (error) { finish(null,error) }
  })
}
