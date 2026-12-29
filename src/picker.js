// Serialized into the WebView. Keep all state, helpers and cleanup in this function.
export function picker(expected, key, action, arg) {
  if (typeof key !== 'string' || !key || key.length > 128) throw Error('Invalid picker key')
  if (!['start', 'poll', 'stop'].includes(action)) throw Error('Invalid picker action')
  if (action === 'start' && (!['element', 'region'].includes(arg?.mode) || typeof arg.label !== 'string' ||
      !Number.isSafeInteger(arg.timeoutMs) || arg.timeoutMs <= 0)) {
    throw Error('Invalid picker options')
  }
  // Text extraction is opt-out per run; only an explicit boolean false disables it.
  if (action === 'start' && arg.extractText !== undefined && typeof arg.extractText !== 'boolean') {
    throw Error('Invalid picker options')
  }
  if (typeof window === 'undefined' || top !== window || location.href !== expected) throw Error('Wrong document')

  const slot = Symbol.for('shaba.web-annotator.picker')
  const active = window[slot]
  if (action === 'poll') return active?.key === key ? active.poll() : {status:'cancelled'}
  if (action === 'stop') {
    if (active?.key === key) active.stop()
    return true
  }
  // A late stop from an earlier run must never tear down its successor.
  active?.stop()
  const {mode, label} = arg
  const extractText = arg.extractText !== false
  const region = mode === 'region'
  const controller = new AbortController()
  const events = {capture:true, passive:false, signal:controller.signal}
  const layer = document.createElement('div')
  // Only style new nodes. The shield keeps the gesture out of links, forms and frames.
  const shield = {
    all:'initial', position:'fixed', inset:'0', display:'block', 'z-index':'2147483647',
    overflow:'hidden', 'pointer-events':'auto', 'user-select':'none', 'touch-action':'none',
    cursor:region ? 'crosshair' : 'pointer'
  }
  for (const [name, value] of Object.entries(shield)) layer.style.setProperty(name, value, 'important')
  const shadow = layer.attachShadow({mode:'closed'})
  const frame = document.createElement('div')
  const hint = document.createElement('div')
  Object.assign(frame.style, {
    position:'absolute', display:'none', boxSizing:'border-box', pointerEvents:'none',
    border:'2px solid #2563eb', background:'rgba(37, 99, 235, .09)',
    boxShadow:'inset 0 0 0 1px white, 0 0 0 1px white'
  })
  Object.assign(hint.style, {
    position:'absolute', top:'10px', left:'50%', transform:'translateX(-50%)', pointerEvents:'none',
    padding:'7px 12px', borderRadius:'8px', color:'white', background:'#17233a',
    font:'500 13px/1.4 system-ui, sans-serif', textAlign:'center', width:'max-content',
    maxWidth:'85%', overflowWrap:'anywhere', boxShadow:'0 2px 10px #0003'
  })
  hint.textContent = label.slice(0, 120)
  shadow.append(frame, hint)

  let anchor, selection, target, paint, expiry, pending
  // Snapshot of the scroll position and target geometry when the selection was made.
  // A later mismatch means the page moved under the user: cancel instead of reporting stale coordinates.
  let scroll, targetRect, hitPoint
  function stop() {
    controller.abort()
    clearTimeout(expiry)
    if (paint != null) cancelAnimationFrame(paint)
    layer.remove()
    if (window[slot]?.stop === stop) delete window[slot]
  }
  function poll() {
    // Dynamic pages can replace the target or move a field into the crop after pointerup.
    if (!layer.isConnected || document.hidden || moved() || (target && (!target.isConnected ||
        document.elementsFromPoint(hitPoint.x,hitPoint.y).find(node=>node!==layer)!==target)) ||
        (selection && !selection.sensitive && (sensitiveArea(selection.rect) ||
          (target && JSON.stringify(describe(selection.rect,target))!==JSON.stringify(selection))))) {
      stop()
      return {status:'cancelled'}
    }
    return selection && paint == null ? {status:'selected', selection} : {status:'waiting'}
  }
  // Scroll and resize events already stop the run; this also catches programmatic scrolls
  // dispatched before listeners attach, and elements moved by layout without a scroll event.
  function moved() {
    if (!selection) return false
    if (scroll.x !== scrollX || scroll.y !== scrollY) return true
    if (target && targetRect) {
      const r = target.getBoundingClientRect()
      return Math.abs(r.left - targetRect.left) > 1 || Math.abs(r.top - targetRect.top) > 1 ||
        Math.abs(r.width - targetRect.width) > 1 || Math.abs(r.height - targetRect.height) > 1
    }
    return false
  }

  // Always crop inwards so edge pixels cannot expand a user-selected region.
  function bounds(left, top, right, bottom) {
    const x = Math.max(0, Math.ceil(left)), y = Math.max(0, Math.ceil(top))
    const width = Math.min(innerWidth, Math.floor(right)) - x
    const height = Math.min(innerHeight, Math.floor(bottom)) - y
    return width > 0 && height > 0 ? {x, y, width, height} : null
  }
  function draw(rect) {
    if (!rect) { frame.style.display = 'none'; return }
    if (region) hint.textContent=rect.width+' × '+rect.height+' px · '+(pending?'点框内或 Enter 确认 · 方向键移动 · Shift 调尺寸 · 重新拖选 · Esc 取消':label)
    Object.assign(frame.style, {
      display:'block', left:rect.x+'px', top:rect.y+'px', width:rect.width+'px', height:rect.height+'px'
    })
  }

  // Fail closed for editable fields, opaque media and embedded documents, including
  // unrelated controls visually overlapping the selected element. Never read a value.
  const privateNodes = [
    'input,textarea,select,option,output,[contenteditable],iframe,object,embed,canvas,video',
    '[role=textbox],[role=searchbox],[role=combobox],[role=spinbutton],[role=listbox]',
    '[data-sensitive],[data-private],[data-secret],[id*=password i],[class*=password i]',
    '[id*=secret i],[id*=token i],[id*=api-key i],[class*=secret i],[class*=api-key i]'
  ].join(',')
  function sensitiveArea(rect) {
    if (document.designMode === 'on') return true
    const controls = document.querySelectorAll(privateNodes)
    if (controls.length > 400) return true
    for (const control of controls) {
      const r = control.getBoundingClientRect()
      if (r.width && r.height && r.left < rect.x + rect.width && r.right > rect.x &&
          r.top < rect.y + rect.height && r.bottom > rect.y) return true
    }
    return false
  }
  function shortText(el) {
    if (el.matches('html,body') || el.querySelector(privateNodes + ',script,style,template,noscript')) return ''
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let count = 0, text = ''
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (++count > 16 || text.length + node.length > 120) return ''
      const parent = node.parentElement
      if (!parent.closest('[hidden],[aria-hidden=true]') && parent.checkVisibility({opacityProperty:true, visibilityProperty:true})) {
        text += node.data
      }
    }
    return text.trim().replace(/\s+/gu, ' ')
  }
  // Never emit arbitrary IDs, class names, URLs or attribute values as selectors.
  function tagName(el) {
    return !(el instanceof HTMLUnknownElement) && /^[a-z][a-z0-9]{0,19}$/.test(el.localName) ? el.localName : '*'
  }
  function selectorFor(el) {
    const parts = []
    while (el && parts.length < 5) {
      if (/^(item|target|main|hero|title|header|footer|nav|content|card|cta|button|submit|save|search|menu|logo|demo|app|root)$/.test(el.id)) {
        parts.unshift('#' + el.id)
        break
      }
      const parent = el.parentElement
      const index = parent && Array.prototype.indexOf.call(parent.children, el) + 1
      parts.unshift(tagName(el) + (index ? ':nth-child(' + index + ')' : ''))
      el = parent
    }
    return parts.join(' > ').slice(0, 220)
  }
  function describe(rect, el) {
    const result = {kind:mode, rect, viewport:{width:innerWidth, height:innerHeight}, sensitive:true,
      tag:'', selector:'', text:'', style:{color:'', backgroundColor:'', fontSize:''}}
    if (sensitiveArea(rect)) return result
    if (el) {
      if (el.shadowRoot || el.localName.includes('-') || el.closest(privateNodes + ',script,style,noscript,template')) return result
      // Turning off quoted text must never disable screening of an opted-in image.
      const text = extractText || arg.checkImage ? shortText(el) : ''
      if (/@|https?:|(?:\d[\s-]?){7}|[a-z0-9_-]{28}|pass(?:word|code)|secret|token|验证码|密码|密钥/iu.test(text)) return result
      const style = getComputedStyle(el)
      result.tag = tagName(el)
      result.selector = selectorFor(el)
      result.text = extractText ? text : ''
      result.style = {color:style.color.slice(0, 60), backgroundColor:style.backgroundColor.slice(0, 60), fontSize:style.fontSize.slice(0, 25)}
    }
    result.sensitive = false
    return result
  }

  function commit(rect, el) {
    target = el
    scroll = {x:scrollX, y:scrollY}
    targetRect = el ? el.getBoundingClientRect() : null
    try { selection = describe(rect, el) } catch { stop(); return }
    pending=null; hint.remove(); frame.remove()
    // Keep the transparent shield until capture, but never bake guides into the crop.
    paint = requestAnimationFrame(() => { paint = requestAnimationFrame(() => { paint = null }) })
  }
  function adjust(event) {
    if (!event.isTrusted || event.isComposing) return
    if (event.key==='Escape') { event.preventDefault(); event.stopImmediatePropagation(); stop(); return }
    if (!pending || anchor || event.altKey || event.metaKey || event.ctrlKey) return
    if (event.target?.isContentEditable || event.target?.closest?.('input,textarea,select,[contenteditable],[role=textbox],[role=searchbox],[role=combobox]')) return
    if (event.key==='Enter') { event.preventDefault(); event.stopImmediatePropagation(); return commit(pending) }
    const dx=Number(event.key==='ArrowRight')-Number(event.key==='ArrowLeft')
    const dy=Number(event.key==='ArrowDown')-Number(event.key==='ArrowUp')
    if (!dx && !dy) return
    event.preventDefault(); event.stopImmediatePropagation()
    const r=pending, b={left:0,top:0,right:innerWidth,bottom:innerHeight}
    if (event.shiftKey) {
      r.width=Math.max(4,Math.min(b.right-r.x,r.width+dx))
      r.height=Math.max(4,Math.min(b.bottom-r.y,r.height+dy))
    } else {
      r.x=Math.max(b.left,Math.min(b.right-r.width,r.x+dx))
      r.y=Math.max(b.top,Math.min(b.bottom-r.height,r.y+dy))
    }
    draw(r)
  }
  function intercept(event) {
    event.stopImmediatePropagation()
    event.preventDefault()
    if (location.href !== expected) { stop(); return }
    if (selection || !event.isTrusted || !event.isPrimary) return
    const {type, pointerId, clientX:x, clientY:y} = event
    if (type === 'pointerdown' && event.button === 0) {
      anchor = {x, y, pointerId}
      layer.setPointerCapture(pointerId)
    } else if (type !== 'pointermove' && type !== 'pointerup') return
    const done = type === 'pointerup' && event.button === 0 && anchor?.pointerId === pointerId
    hint.style.top = y < innerHeight / 2 ? 'auto' : '10px'
    hint.style.bottom = y < innerHeight / 2 ? '10px' : 'auto'
    let el, rect
    if (region) {
      if (!anchor) return
      if (pending && Math.hypot(x-anchor.x,y-anchor.y)<3) {
        if (done) {
          anchor=null
          if (x>=pending.x && x<pending.x+pending.width && y>=pending.y && y<pending.y+pending.height) commit(pending)
          else { pending=null; draw(null); hint.textContent=label }
        }
        return
      }
      rect = bounds(Math.min(x, anchor.x), Math.min(y, anchor.y), Math.max(x, anchor.x), Math.max(y, anchor.y))
    } else {
      el = document.elementsFromPoint(x, y).find(node => node !== layer)
      if (el) {
        const r = el.getBoundingClientRect()
        rect = bounds(r.left, r.top, r.right, r.bottom)
      }
    }
    draw(rect)
    if (!done) return
    anchor = null
    if (!rect || (region && (rect.width < 4 || rect.height < 4))) return draw(pending)
    if (region && arg.adjustRegion===true) { pending=rect; return draw(rect) }
    if (el) hitPoint={x,y}
    commit(rect,el)
  }

  try {
    document.documentElement.append(layer)
    Object.defineProperty(window, slot, {configurable:true, value:{key, stop, poll}})
    for (const type of ['pointerdown','pointermove','pointerup','mousedown','mousemove','mouseup','click','dblclick','auxclick','contextmenu','dragstart']) {
      window.addEventListener(type, intercept, events)
    }
    window.addEventListener('keydown', adjust, events)
    for (const type of ['pointercancel','scroll','resize','pagehide','hashchange','popstate','visibilitychange']) {
      window.addEventListener(type, stop, events)
    }
    window.navigation?.addEventListener('currententrychange', stop, events)
    // Leave time for a final poll and crop; still clean up if the client disappears.
    expiry = setTimeout(stop, arg.timeoutMs + 10000)
    return true
  } catch (error) {
    stop()
    throw error
  }
}
