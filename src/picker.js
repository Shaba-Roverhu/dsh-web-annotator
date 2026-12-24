// Serialized into the WebView. Keep all state, helpers and cleanup in this function.
export function picker(expected, key, action, arg) {
  if (typeof key !== 'string' || !key || key.length > 128) throw Error('Invalid picker key')
  if (!['start', 'poll', 'stop'].includes(action)) throw Error('Invalid picker action')
  if (action === 'start' && (!['element', 'region'].includes(arg?.mode) || typeof arg.label !== 'string' ||
      !Number.isSafeInteger(arg.timeoutMs) || arg.timeoutMs <= 0)) {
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

  let anchor, selection, target, paint, expiry
  function stop() {
    controller.abort()
    clearTimeout(expiry)
    if (paint != null) cancelAnimationFrame(paint)
    layer.remove()
    if (window[slot]?.stop === stop) delete window[slot]
  }
  function poll() {
    // Dynamic pages can replace the target or move a field into the crop after pointerup.
    if (!layer.isConnected || document.hidden || (target && !target.isConnected) ||
        (selection && !selection.sensitive && sensitiveArea(selection.rect))) {
      stop()
      return {status:'cancelled'}
    }
    return selection && paint == null ? {status:'selected', selection} : {status:'waiting'}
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
      const text = shortText(el)
      if (/@|https?:|(?:\d[\s-]?){7}|[a-z0-9_-]{28}|pass(?:word|code)|secret|token|验证码|密码|密钥/iu.test(text)) return result
      const style = getComputedStyle(el)
      result.tag = tagName(el)
      result.selector = selectorFor(el)
      result.text = text
      result.style = {color:style.color.slice(0, 60), backgroundColor:style.backgroundColor.slice(0, 60), fontSize:style.fontSize.slice(0, 25)}
    }
    result.sensitive = false
    return result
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
    if (!rect || (region && (rect.width < 4 || rect.height < 4))) { draw(null); return }
    target = el
    try { selection = describe(rect, el) } catch { stop(); return }
    hint.remove()
    Object.assign(frame.style, {border:'3px solid #007b66', background:'transparent'})
    // Wait for a painted frame and the trailing click before exposing the selection.
    paint = requestAnimationFrame(() => { paint = requestAnimationFrame(() => { paint = null }) })
  }

  try {
    document.documentElement.append(layer)
    Object.defineProperty(window, slot, {configurable:true, value:{key, stop, poll}})
    for (const type of ['pointerdown','pointermove','pointerup','mousedown','mousemove','mouseup','click','dblclick','auxclick','contextmenu','dragstart']) {
      window.addEventListener(type, intercept, events)
    }
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      stop()
    }, events)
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
