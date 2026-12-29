import {picker} from './picker.js'
import {pageLabel, normalizeSelection} from './model.js'
import {MIB} from './config.js'

function deadline(promise, ms) {
  let timer
  const expiry = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('timeout')), ms) })
  return Promise.race([promise, expiry]).finally(() => clearTimeout(timer))
}

function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

export function activeBrowserTab(sidebar, sessionId) {
  if (sidebar.mounted.getSnapshot() !== sessionId) throw Error('inactive')
  const id = sidebar.active()?.id
  if (!id || !sidebar.openTabs.getSnapshot().some(tab => tab.sessionId === sessionId && tab.tabId === id && tab.kind === 'browser')) throw Error('chooseBrowser')
  // DSH 0.4 can preload hidden tabs. Check layout before the DOM catches up;
  // isExpanded() alone would also reject visible floating panes.
  if (typeof sidebar.isShowingIn === 'function' && !sidebar.isShowingIn(sessionId, id)) throw Error('chooseBrowser')
  return id
}

export function activeGuest(sidebar, sessionId) {
  const id = activeBrowserTab(sidebar, sessionId)
  // Match the precise DSH tab and session, never the first retained guest on the page.
  const matches = Array.from(document.querySelectorAll('webview[data-sidebar-browser-frame="webview"]')).filter(node => {
    const body = node.closest('[data-dockkit-content]')
    const owner = node.closest('[data-sidebar-right-session]')
    return body?.dataset.dockkitContent === id && owner?.dataset.sidebarRightSession === sessionId &&
      !node.closest('[hidden],[inert],[aria-hidden="true"]') && node.clientWidth > 0 && node.clientHeight > 0 &&
      node.checkVisibility?.({opacityProperty:true,visibilityProperty:true})!==false
  })
  if (matches.length !== 1) throw Error('chooseBrowser')
  const view = matches[0]
  if (typeof view.executeJavaScript !== 'function' || typeof view.getURL !== 'function') throw Error('unavailable')
  return view
}

export function captureAllowed(selection, view) {
  const {rect, viewport, sensitive} = selection
  return !sensitive && rect.width * rect.height <= 2600000 && Math.abs(view.clientWidth - viewport.width) <= 2 &&
    Math.abs(view.clientHeight - viewport.height) <= 2 && typeof view.capturePage === 'function'
}

async function crop(view, selection, assertCurrent, maxBytes) {
  if (!captureAllowed(selection, view)) return null
  // No full-page fallback, retries after navigation, or automatic reload of a user's page.
  await delay(75)
  assertCurrent()
  const image = await deadline(view.capturePage(selection.rect), 1600)
  assertCurrent()
  if (!captureAllowed(selection, view)) return null
  const data = image.toDataURL()
  const prefix='data:image/png;base64,'
  if (!data.startsWith(prefix) || data.length > maxBytes * 1.34) return null
  const bytes = Uint8Array.from(atob(data.slice(prefix.length)), ch => ch.charCodeAt(0))
  if (!bytes.length || bytes.length > maxBytes) return null
  return new Blob([bytes], {type:'image/png'})
}

export async function pickPage(sidebar, sessionId, mode, label, options, signal) {
  const timeoutMs = options.timeoutSeconds * 1000
  // Only an explicit boolean false opts out of text extraction; anything else keeps the default.
  const extractText = options.extractText !== false
  const view = activeGuest(sidebar, sessionId)
  const expected = view.getURL()
  const page = pageLabel(expected)
  const key = crypto.randomUUID()
  let invalid = false
  const invalidate = () => { invalid = true }
  const events = ['did-start-navigation','did-navigate','did-navigate-in-page','destroyed','render-process-gone']
  const guard = () => {
    if (signal.aborted || document.hidden) throw Error('cancelled')
    if (invalid || !view.isConnected || view.getURL() !== expected || activeGuest(sidebar, sessionId) !== view) throw Error('inactive')
  }
  const call = (action, arg=null) => {
    const params = [expected, key, action, arg].map(value => JSON.stringify(value)).join(',')
    return deadline(view.executeJavaScript('(' + picker.toString() + ')(' + params + ')'), 2300)
  }
  const stop = async () => {
    try {
      if (view.isConnected && view.getURL() === expected) await call('stop')
    } catch { /* page may already have been destroyed */ }
  }
  // The guest is untrusted: strip page text on the Host side too when extraction is off,
  // and never let a region carry text. Nothing else from the reply reaches the draft.
  const sanitize = selection => {
    if (!extractText) delete selection.text
    return selection
  }
  events.forEach(name=>view.addEventListener(name, invalidate))
  const hidden=()=>{ if (document.hidden) invalidate() }
  document.addEventListener?.('visibilitychange',hidden)
  const observer=typeof MutationObserver==='undefined' ? null : new MutationObserver(invalidate)
  const unsubscribe=[]
  signal.addEventListener('abort',stop,{once:true})
  try {
    for (const store of [sidebar.mounted,sidebar.openTabs]) {
      if (store.subscribe) unsubscribe.push(store.subscribe(()=>{try {guard()} catch {invalidate()}}))
    }
    for (let node=view;observer && node;node=node.parentElement) {
      observer.observe(node,{attributes:true,attributeFilter:['hidden','inert','aria-hidden']})
    }
    guard()
    const request={mode,label,timeoutMs,extractText,checkImage:!!options.withImage}
    if (options.adjustRegion===true && mode==='region') request.adjustRegion=true
    if (!await call('start', request)) throw Error('unavailable')
    guard()
    view.focus()
    const until = Date.now() + timeoutMs
    while (Date.now() < until) {
      await delay(130)
      guard()
      const reply = await call('poll')
      guard()
      if (reply?.status === 'waiting') continue
      if (reply?.status !== 'selected') throw Error('cancelled')
      const selection = sanitize(normalizeSelection(reply.selection, mode))
      const file = options.withImage && !selection.sensitive
        ? await crop(view, selection, guard, options.maxImageMiB * MIB).catch(()=>null) : null
      guard()
      // Re-read after the crop: the same reply must still be selected and the page unchanged.
      const latest=await call('poll')
      if (latest?.status !== 'selected' || JSON.stringify(sanitize(normalizeSelection(latest.selection,mode)))!==JSON.stringify(selection)) throw Error('cancelled')
      guard()
      return {page, selection, file, skipped:options.withImage && !file}
    }
    throw Error('timeout')
  } finally {
    signal.removeEventListener('abort',stop)
    for (const off of unsubscribe) off?.()
    observer?.disconnect(); document.removeEventListener?.('visibilitychange',hidden)
    events.forEach(name=>view.removeEventListener(name,invalidate))
    await stop()
  }
}
