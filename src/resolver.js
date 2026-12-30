// The resource address, inventory, active pane and rendered occurrence must agree.
// This plugin never opens a file, subscribes a new reader or walks frame documents.
export function fileIdentity(address, sessionId) {
  const match = /^dsh-resource:\/\/file\/session\/([^/?#]+)\/([^?#]+)/.exec(address)
  if (!match) throw Error('inactive')
  try {
    if (decodeURIComponent(match[1]) !== sessionId) throw Error()
    const path = match[2].split('/').map(decodeURIComponent).join('/')
    const name = path.split(/[\\/]/).pop()
    if (!name || path.includes('\0')) throw Error()
    return {path, name, ext:name.includes('.') ? name.split('.').pop().toLowerCase() : ''}
  } catch { throw Error('inactive') }
}

export function previewType(renderer, ext) {
  if (renderer === 'office') {
    if (['ppt','pptx'].includes(ext)) return 'PowerPoint'
    if (['doc','docx'].includes(ext)) return 'Word'
    if (['xls','xlsx'].includes(ext)) return 'Excel'
  }
  if (renderer === 'excel') return ['csv','tsv'].includes(ext) ? ext.toUpperCase() : 'Excel'
  // Newer DSH routes ordinary text and the Markdown source view through /code.
  if (renderer === 'text' || renderer === 'code') {
    if (['md','markdown'].includes(ext)) return 'Markdown 源码'
    if (['txt','text','log'].includes(ext)) return '文本'
  }
  return new Map([['code','代码'],['markdown','Markdown'],['text','文本'],['pdf','PDF'],['image','图片'],['html','HTML']]).get(renderer) || '文档'
}

export function activeRecord(sidebar, sessionId) {
  if (sidebar?.mounted?.getSnapshot() !== sessionId) throw Error('inactive')
  const tab = sidebar.active?.()
  const item = tab && sidebar.openTabs?.getSnapshot().find(t=>t.sessionId===sessionId && t.tabId===tab.id)
  if (!item || (item.kind !== 'browser' && item.kind !== 'text')) throw Error('choosePreview')
  if ((tab.kind && tab.kind !== item.kind) || (tab.contentId && tab.contentId !== item.contentId) ||
      (typeof sidebar.isShowingIn === 'function' && !sidebar.isShowingIn(sessionId, tab.id))) throw Error('inactive')
  return item
}

export function previewVisible(node) {
  if (!node?.isConnected || node.closest('[hidden],[inert],[aria-hidden="true"]')) return false
  if (node.checkVisibility && !node.checkVisibility({opacityProperty:true,visibilityProperty:true,contentVisibilityAuto:true})) return false
  const rect = node.getBoundingClientRect(), win = node.ownerDocument.defaultView
  return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && rect.left < win.innerWidth && rect.top < win.innerHeight
}

// `resources.source` is read only for the file already mounted by the host.
export function previewMeta(ctx, address) {
  try {
    const resources = ctx.get?.('resources') ?? ctx.resources
    return resources?.source(address)?.getSnapshot()
  } catch { return undefined }
}

export function previewRecord(ctx, sessionId, doc = document) {
  const record = activeRecord(ctx.sidebarRight, sessionId)
  const {tabId,kind,contentId} = record
  if (kind === 'browser') return {kind,sessionId,tabId,contentId,type:'网页'}
  const file = fileIdentity(contentId,sessionId)
  const frames = [...doc.querySelectorAll('[data-textpreview-state="text"][data-textpreview-url]')].filter(frame =>
    frame.dataset.textpreviewUrl === contentId &&
    frame.closest('[data-sidebar-right-session]')?.dataset.sidebarRightSession === sessionId &&
    frame.closest('[data-dockkit-content]')?.dataset.dockkitContent === tabId && previewVisible(frame))
  if (frames.length !== 1) throw Error('choosePreview')
  const frame = frames[0]
  const body = frame.closest('[data-dockkit-content]')
  const root = frame.querySelector('[data-textpreview-body]')
  if (!previewVisible(root) || root.closest('[data-textpreview-state]') !== frame) throw Error('inactive')
  if (frame.querySelector('[data-textpreview-changed],[data-textpreview-meta-failed],[data-textpreview-failed]')) throw Error('changed')
  const meta = previewMeta(ctx,contentId)
  if (meta?.status === 'failed' || meta?.status === 'loading') throw Error('changed')
  const rendererId = frame.dataset.documentPreview || ''
  const renderer = rendererId.startsWith('@deepseek-ai/dsh-client-ui-sidebar-documentpreview/') ? rendererId.split('/').pop() : ''
  const version = meta?.value?.version
  return {...file,kind,sessionId,tabId,contentId,frame,body,root,renderer,rendererId,
    type:previewType(renderer,file.ext),path:meta?.value?.absolutePath || file.path,
    verified:meta?.status==='live' && typeof version==='string' && !!version,
    version:typeof version === 'string' ? version : undefined}
}

export function samePreview(a,b) {
  return ['sessionId','tabId','kind','contentId','body','root','frame','rendererId','version','path','instance','url'].every(k=>a[k] === b[k])
}
