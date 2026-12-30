import { annotationOptions, MIB } from './config.js'
import {captureBudget, checkedNotes, pickAnnotation, resolvePreview} from './core.js'
import {samePreview} from './resolver.js'
import { appendToDraft } from './draft.js'
import {flashPreview} from './locator.js'

export const labels = {
  title: '智能标注',
  adjust:'框选后微调确认', repeat:'保存后继续选取',
  locate:'返回标注 {index} 并高亮',noAnchor:'无法核实原位置。请回到同一预览并检查版本、页面或当前选区。',
  keepImage:'重选未取得截图或超过限额，原标注未变。可先移除附图再重选。',
  manual:'手动补充位置或原文（非自动提取）',reselect:'重选位置',recapture:'重选并截图',
  nextNative:'已保存。请在原预览选下一处，再打开标注读取新选区。',
  earlier:'上移',later:'下移',shortcut:'按 Ctrl / ⌘ + Enter 保存',
  keyHelp:'方向键移动，Shift + 方向键调整大小，Enter 确认，Esc 取消。',
  toolbarHelp:'宿主识别文件路径后才显示文档工具栏入口，也可从输入框左侧打开。',
  choosePreview:'请先选中右侧的文档、图片或网页。',
  changed:'文件已更改或无法核对，请重新加载预览再标注。',
  notReady:'预览正在加载，请稍后重新打开标注。',
  viewerFailed:'代码查看器加载失败，请重新打开文件并确认宿主已启用代码查看器。',
  recheck:'重新检查预览',
  noSelection:'请在当前预览中选择有效内容后重试。',
  cell:'标注当前单元格',
  textPick:'文本标注',
  nativeText:'标注已有选区',
  textHelp:'在正文中拖选文字 · Esc 取消',
  point:'点选',
  pointHelp:'点击可见内容 · Esc 取消',
  noImage:'此预览不提供可读取的局部画面。',
  enlarge:'放大或收起截图',
  stale:'文件状态已变化。此条只作旧快照引用。',
  unverified:'无法核对当前版本，请确认原文和位置。',
  close: '关闭',
  element: '选取元素',
  region: '框选区域',
  hint: '请在右侧打开网页、Office 文档、PDF、表格、图片或文本。',
  open: '打开侧栏浏览器',
  screenshot: '附上局部截图',
  privacy: '加入草稿前仅在内存暂存。截图可能包含敏感内容，请先核对。',
  elementHelp: '单击选取元素 · Esc 取消',
  regionHelp: '拖动框选区域 · Esc 取消',
  cancel: '取消',
  save: '保存标注',
  edit: '编辑',
  del: '删除',
  image: '局部截图',
  removeImage: '移除截图',
  add: '加入当前草稿',
  clear: '清空',
  confirm: '确认清空',
  text: '描述需要调整的地方…',
  comment: '批注',
  counter: '已输入 {count} / {limit} 字',
  pending: '有未保存的批注',
  noteCount: '已保存 {count} 条标注',
  usage: '已保存 {count} / {limit} 条 · 截图 {used} / {size} MiB',
  limit: '最多暂存 {count} 条标注，请先加入草稿或删除部分标注。',
  skipped: '截图未取得，已保留定位信息。',
  sensitive: '已隐藏可能敏感的内容和截图。',
  chooseBrowser: '请先在右侧选中已打开的网页标签。',
  cancelled: '已取消选取。',
  inactive: '页面或会话已切换，请重新选取。',
  scrolled: '预览已滚动，原选区已取消。请在当前位置重新选取。',
  retryUnavailable: '无法在当前画面重选。请返回同一版本的原预览后重新打开面板，或保留原位置继续编辑。',
  unavailable: '当前预览暂不可标注。网页需在桌面主窗口打开。',
  timeout: '选取已超时，请重试。',
  invalid: '选区无效，请重新选择。',
  busy: '输入框暂不可用，批注已保留。',
  imagesOff: '当前版本不支持添加图片，请移除截图后重试。',
  added: '已加入草稿，请检查后发送。',
  notPersisted: '已插入，请检查草稿，勿重复添加。',
  limitImage: '截图总量超过 {size} MiB，已保留定位信息。',
  preview: '查看定位信息',
  stop: '取消当前选取',
  coordinates: '左 {left}，上 {top}',
  color: '文字颜色',
  backgroundColor: '背景颜色',
  fontSize: '字号',
}

// Each toolbar subscribes to its own session; no attachment or document is shared.
export function panelControls() {
  const panels=new Map(), watchers=new Set()
  return {
    get:id=>panels.get(id),
    subscribe(fn) { watchers.add(fn); return ()=>watchers.delete(fn) },
    publish(id,value) {
      if (value) panels.set(id,value); else panels.delete(id)
      for (const fn of watchers) fn()
    },
    clear() { panels.clear(); watchers.clear() }
  }
}

export function makePanel(React, ctx, stylesheet, drafts, config, controls, createPortal) {
  const {createElement:h, useState, useRef, useEffect, useLayoutEffect} = React
  const screenshot = config.screenshotByDefault ?? {subscribe:()=>()=>{}, getSnapshot:()=>false}
  function Thumbnail({file, t, index}) {
    const [url, setUrl] = useState('')
    const [large,setLarge] = useState(false)
    useEffect(() => {
      const src = URL.createObjectURL(file)
      setUrl(src)
      return () => URL.revokeObjectURL(src)
    }, [file])
    return url ? h('button',{type:'button',className:'wa-thumb',title:t('enlarge'),'aria-expanded':large,
      onClick:()=>setLarge(!large)},h('img',{src:url, alt:t('image')+(index==null?'':' '+(index+1))})) : null
  }
  function Panel({sessionId, inputActions, t}) {
    const store = drafts.get(sessionId) || {notes:[], editing:null}
    const [notes, setNotes] = useState(store.notes)
    const [editing, setEditing] = useState(store.editing)
    const defaultImage = React.useSyncExternalStore(screenshot.subscribe, screenshot.getSnapshot) === true
    const [withImage, setWithImage] = useState(defaultImage)
    const [adjust,setAdjust]=useState(true), [repeat,setRepeat]=useState(false)
    const highlight=useRef(null), adding=useRef(false)
    useEffect(() => setWithImage(defaultImage), [defaultImage])
    const [info, setInfo] = useState('')
    const [clear, setClear] = useState(false)
    const [picking, setPicking] = useState(false)
    const [open, setOpen] = useState(false)
    const anchor = useRef(null), pop = useRef(null), operation = useRef(null), text = useRef(null)
    const sidebar = ctx.sidebarRight
    const origin = useRef(null), opener = useRef(null), live = useRef(null)
    const [target,setTarget]=useState(null)
    const [failure,setFailure]=useState(null)
    const errorText=e=>e?.notice || t(Object.hasOwn(labels,e?.message) ? e.message : 'unavailable')
    const recheck=failure?.message==='viewerFailed' || failure?.message==='notReady'
    function inspectTarget(source) {
      try {
        const next = resolvePreview(ctx,sessionId)
        if (source && source.closest('[data-dockkit-content]')!==next.body) throw Error('inactive')
        setFailure(null); setTarget(next)
      } catch(e) { setTarget(null); setFailure(e) }
    }
    function update(items, editor = null) {
      if (items.length || editor) drafts.set(sessionId, {notes:items,editing:editor})
      else drafts.delete(sessionId)
      setNotes(items); setEditing(editor); setClear(false)
    }
    function closePanel() {
      dismiss(); (origin.current||anchor.current)?.focus()
    }
    function dismiss() {
      pop.current?.hidePopover(); setClear(false); setOpen(false); setTarget(null)
    }
    function position() {
      if (!anchor.current || !pop.current) return
      const toolbar=origin.current?.isConnected
      const a = (toolbar?origin.current:anchor.current).getBoundingClientRect()
      const p = pop.current
      p.style.left = Math.max(8, Math.min(a.left, innerWidth - p.offsetWidth - 12)) + 'px'
      const top = toolbar ? a.bottom+8 : a.top-p.offsetHeight-10
      p.style.top = Math.max(8, Math.min(top,innerHeight-p.offsetHeight-8)) + 'px'
    }
    function reveal(source=origin.current) {
      highlight.current?.(); highlight.current=null
      if (!pop.current || !anchor.current?.isConnected || sidebar.mounted.getSnapshot() !== sessionId) return
      origin.current=source?.isConnected ? source : null
      inspectTarget(origin.current)
      if (!pop.current.matches(':popover-open')) pop.current.showPopover()
      setOpen(true); position()
    }
    opener.current=source=>{
      if (operation.current) return operation.current.abort()
      if (open && source===origin.current) dismiss()
      else reveal(source)
    }
    useLayoutEffect(()=>{
      const handle=source=>opener.current?.(source)
      controls.publish(sessionId,{handle,open,picking,count:notes.length,pending:!!editing})
    },[sessionId,open,picking,notes.length,!!editing])
    useLayoutEffect(()=>()=>controls.publish(sessionId,null),[sessionId])
    useLayoutEffect(() => {
      if (open) {
        position()
        pop.current.scrollTop=0
        if (editing) text.current?.focus()
        else if (document.getSelection()?.isCollapsed) pop.current.querySelector('.wa-picks button, .wa-empty button')?.focus({preventScroll:true})
      }
    }, [open, editing?.id])
    useEffect(() => {
      const node = pop.current
      live.current=node
      const toggle = () => {
        const shown=node.matches(':popover-open')
        setOpen(shown); setClear(false)
        if (!shown) { setTarget(null); if (!operation.current) origin.current=null }
      }
      node.addEventListener('toggle', toggle)
      const resize = new ResizeObserver(position)
      resize.observe(node)
      window.addEventListener('resize', position)
      const unsubscribe = sidebar.mounted.subscribe(() => {
        if (sidebar.mounted.getSnapshot() !== sessionId) { highlight.current?.(); operation.current?.abort(); dismiss() }
      })
      return () => {
        live.current=null; origin.current=null
        highlight.current?.()
        const pending = operation.current; operation.current = null; pending?.abort()
        unsubscribe(); resize.disconnect(); node.removeEventListener('toggle',toggle)
        window.removeEventListener('resize', position)
      }
    }, [sessionId])
    const btn = (label, onClick, cls='', extra={}) => h('button',{type:'button',onClick,className:cls,onMouseDown:e=>e.preventDefault(),...extra},label)
    function current() { return resolvePreview(ctx,sessionId) }
    function jump(note,index) {
      try {
        highlight.current?.()
        highlight.current=flashPreview(current,note,index+1,()=>{highlight.current=null})
        dismiss(); setInfo('')
      } catch { setInfo(t('noAnchor')); pop.current?.scrollTo(0,0) }
    }
    function move(index,step) {
      const items=notes.slice(), to=index+step
      if (to<0 || to>=items.length) return
      items.splice(to,0,...items.splice(index,1)); update(items); setInfo('')
    }
    function canRetry(note,preview) {
      return !!preview && preview.modes.includes(note.selection.kind) && note.tab===preview.tabId &&
        note.view?.deref()===preview.instance && note.version===preview.version &&
        (preview.kind==='browser' ? note.page===preview.name : note.address===preview.contentId)
    }
    async function start(mode,items=notes,previous=null,retryImage=false,fresh=false) {
      if (operation.current) return
      highlight.current?.()
      const options = annotationOptions(config)
      const kept=items.filter(n=>n.id!==previous?.id)
      if (kept.length >= options.maxNotes) return setInfo(t('limit',{count:String(options.maxNotes)}))
      const op = new AbortController()
      operation.current = op; dismiss(); setInfo(''); setPicking(true)
      try {
        const now=current()
        if (previous && !canRetry(previous,now)) throw Error('retryUnavailable')
        if (!target || !samePreview(now,target) || target.adapter!==now.adapter || !now.modes.includes(mode)) throw Error('inactive')
        const help=mode==='element' && now.type!=='网页' ? 'pointHelp' : mode==='cell' ? 'cell' : mode+'Help'
        const want=retryImage || (previous ? !!previous.file : withImage)
        const entry = await pickAnnotation(ctx,now,mode,t(help),{...options,adjustRegion:adjust,fresh,withImage:want && now.canCapture},op.signal)
        if (op.signal.aborted || operation.current !== op || sidebar.mounted.getSnapshot() !== sessionId) return
        if (entry.file && entry.file.size > captureBudget(kept,options)) {
          if (previous) throw Error('keepImage')
          entry.file=null; entry.skipped=true; setInfo(t('limitImage',{size:String(options.maxTotalMiB)}))
        }
        if (previous && want && !entry.file) throw Error('keepImage')
        update(items,{...entry,tab:now.tabId,view:new WeakRef(now.instance),id:previous?.id || crypto.randomUUID(),
          manualLocation:previous?.manualLocation || '',comment:previous?.comment || '',commentLimit:previous?.commentLimit || options.maxCommentLength})
      } catch (err) {
        if (operation.current === op) setInfo(errorText(err))
      } finally {
        if (operation.current === op && live.current) { operation.current = null; setPicking(false); reveal() }
      }
    }
    function save() {
      if (!editing.comment.trim()) return text.current?.focus()
      const next = {...editing,comment:editing.comment.trim(),manualLocation:editing.manualLocation?.trim()}
      const replace=notes.some(n=>n.id===next.id)
      const items=replace ? notes.map(n=>n.id===next.id?next:n) : [...notes,next]
      update(items); setInfo('')
      const mode=next.selection.kind
      if (repeat && !replace && target && target.modes.includes(mode) && items.length<annotationOptions(config).maxNotes) {
        if (mode==='cell' || (mode==='text' && target.adapter.id==='office')) setInfo(t('nextNative'))
        else if (next.tab===target.tabId && next.view?.deref()===target.instance) start(mode,items,null,false,true)
      }
    }
    function insert() {
      if (adding.current || drafts.get(sessionId)?.notes!==notes || editing) return
      adding.current=true
      try {
        const result = appendToDraft(ctx,sessionId,inputActions,checkedNotes(ctx,sessionId,notes))
        update([]); setInfo(t(result))
      } catch (e) {setInfo(t(Object.hasOwn(labels,e.message) ? e.message : 'busy'))}
      finally { adding.current=false }
    }
    function meta(n) {
      const s=n.selection, rect=s.position || s.rect
      const at=[n.type,n.name,s.slide && '第 '+s.slide+' 张',s.page && '第 '+s.page+' 页',s.sheet,s.cells,
        s.details?.行 && '第 '+s.details.行+' 行'].filter(Boolean).join(' · ')
      return h('details',null,h('summary',{title:t('preview')},
        at || n.page, ' · ', (s.tag ? '<'+s.tag+'> ' : ''),s.text?.slice(0,54) || Math.round(rect.width)+'×'+Math.round(rect.height)),
        h('div',{className:'wa-meta'}, n.page || n.path, h('br'), s.selector && s.selector+' · ',
          n.source && h('div',null,n.source),s.valueSource && h('div',null,s.valueSource),
          n.manualLocation && h('div',null,t('manual')+'：',n.manualLocation),
          s.text && h('blockquote',null,s.text), s.context && h('blockquote',null,s.context),
          s.details && h('div',null,JSON.stringify(s.details)),s.space && h('div',null,s.space),
          t('coordinates',{left:String(Math.round(rect.x)),top:String(Math.round(rect.y))}),
          s.style && h('div',null,Object.entries(s.style).filter(([,v])=>v).map(([k,v])=>t(k)+'：'+v).join(' · '))))
    }
    const retryHint=editing && !canRetry(editing,target) ? t('retryUnavailable') : undefined
    const compose = () => h(React.Fragment,null,
      meta(editing),
      editing.selection.warning && h('small',{role:'status'},editing.selection.warning),
      editing.file && h('div',{className:'wa-preview'},h(Thumbnail,{file:editing.file,t}),
        btn(t('removeImage'),()=>update(notes,{...editing,file:null}),'wa-link')),
      editing.selection.sensitive ? h('small',null,t('sensitive')) : editing.skipped && !info ? h('small',null,t('skipped')) : null,
      retryHint && retryHint!==info && h('small',{role:'status'},failure ? errorText(failure) : retryHint),
      h('div',{className:'wa-row wa-retry'},
        btn(t('reselect'),()=>start(editing.selection.kind,notes,editing,false,true),'wa-link',{disabled:!!retryHint,title:retryHint}),
        target?.canCapture && !editing.selection.sensitive && btn(t('recapture'),()=>start(editing.selection.kind,notes,editing,true,true),'wa-link',{disabled:!!retryHint,title:retryHint})),
      h('label',{className:'wa-manual'},t('manual'),h('input',{type:'text',value:editing.manualLocation || '',maxLength:200,
        onChange:e=>update(notes,{...editing,manualLocation:e.target.value})})),
      h('textarea',{value:editing.comment,ref:text,'aria-label':t('comment'),placeholder:t('text'),rows:3,maxLength:editing.commentLimit,
        onChange:e=>update(notes,{...editing,comment:e.target.value}),
        onKeyDown:e=>{if (e.key==='Enter' && (e.metaKey || e.ctrlKey) && !e.repeat && !e.nativeEvent.isComposing) { e.preventDefault(); save() }}}),
      h('small',null,t('shortcut')),
      h('div',{className:'wa-row'},btn(t('cancel'),()=>{update(notes);setInfo('')}),
        h('small',null,t('counter',{count:String(editing.comment.length),limit:String(editing.commentLimit)})),
        btn(t('save'),save,'wa-primary',{disabled:!editing.comment.trim()})))
    const limits=open && annotationOptions(config)
    const preferred=limits?.defaultMode
    const ordered=[...(target?.modes || [])].sort((a,b)=>Number(b===preferred)-Number(a===preferred))
    const list = () => h(React.Fragment,null,
      target && h('div',{className:'wa-target'},h('strong',null,target.type),target.name && h('span',{title:target.name},target.name)),
      target && h('small',null,target.hint),
      target && adjust && target.modes.includes('region') && h('small',null,t('keyHelp')),
      target && h('div',{className:'wa-row wa-picks'},...ordered.map((mode,i)=>{
        const key=mode==='text' ? target.adapter.id==='office'?'nativeText':'textPick' : mode==='element' && target.type!=='网页'?'point':mode
        return btn(t(key),()=>start(mode),i?'wa-secondary':'wa-primary',{key:mode})
      })),
      target && (target.canCapture ? h('label',{className:'wa-check'},h('input',{type:'checkbox',checked:withImage,onChange:e=>setWithImage(e.target.checked)}),t('screenshot')) : h('small',null,t('noImage'))),
      target && h('div',{className:'wa-options'},
        target.modes.includes('region') && h('label',{className:'wa-check'},h('input',{type:'checkbox',checked:adjust,onChange:e=>setAdjust(e.target.checked)}),t('adjust')),
        h('label',{className:'wa-check'},h('input',{type:'checkbox',checked:repeat,onChange:e=>setRepeat(e.target.checked)}),t('repeat'))),
      !target && h('div',{className:'wa-empty'},h('p',{role:'status'},failure?errorText(failure):t('hint')),
        !recheck && h('p',null,t('toolbarHelp')),
        recheck ? btn(t('recheck'),()=>reveal(),'wa-link')
          : btn(t('open'),()=>{ try {sidebar.openTab('browser');dismiss()} catch {setInfo(t('unavailable'))} },'wa-link')),
      open && notes.length>0 && h('ol',null,checkedNotes(ctx,sessionId,notes).map((n,index)=>h('li',{key:n.id},
        h('div',{className:'wa-note'},btn(index+1,()=>jump(n,index),'wa-index',{disabled:!n.link || !!n.stale || !!n.unverified,
          'aria-label':t('locate',{index:String(index+1)}),title:n.link?t('locate',{index:String(index+1)}):t('noAnchor')}),h('span',null,n.comment)),meta(n),
        (n.stale || n.unverified) && h('small',null,t(n.stale?'stale':'unverified')),
        n.selection.warning && h('small',null,n.selection.warning),
        n.file && h(Thumbnail,{file:n.file,t,index}),
        h('div',{className:'wa-row'},
          btn(t('earlier'),()=>move(index,-1),'wa-link',{disabled:index===0}),
          btn(t('later'),()=>move(index,1),'wa-link',{disabled:index===notes.length-1}),
          btn(t('edit'),()=>{update(notes,notes[index]);setInfo('')},'wa-link'),
          btn(t('del'),()=>{update(notes.filter(i=>i.id!==n.id));setInfo('')},'wa-link'))))),
      h('small',null,t('privacy')),
      notes.length>0 && h('small',null,t('usage',{count:String(notes.length),limit:String(limits.maxNotes),
        used:(notes.reduce((bytes,n)=>bytes+(n.file?.size || 0),0)/MIB).toFixed(2),size:String(limits.maxTotalMiB)})),
      notes.length>0 && h('div',{className:'wa-row'},btn(t(clear?'confirm':'clear'),()=>clear ? update([]) : setClear(true)),
        btn(t('add')+' · '+notes.length,insert,'wa-primary')))
    const title = picking ? t('stop') : t('title')
    const description = editing ? t('pending') : notes.length ? t('noteCount',{count:String(notes.length)}) : undefined
    return h('span',{className:'dsh-wa-entry'},h('style',null,stylesheet),
      btn(h(React.Fragment,null,
        h('svg',{width:18,height:18,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
          h('path',{d:picking?'M5 5l14 14M19 5L5 19':'M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m2-11 11 4-5 2-2 5z'})),
        (notes.length>0 || editing) && h('sup',null,notes.length || '·')),
        ()=>opener.current(null),'wa-trigger',
        {ref:anchor,title,'aria-label':title,'aria-description':description,'aria-expanded':open,'aria-haspopup':'dialog',onMouseDown:e=>e.preventDefault()}),
      createPortal(h('span',{className:'dsh-wa-entry wa-portal'},
      h('div',{popover:'auto',ref:pop,className:'dsh-wa-card',role:'dialog','aria-label':t('title'),
        onKeyDown:e=>{e.stopPropagation(); if(e.key==='Escape' && !e.nativeEvent.isComposing){e.preventDefault();closePanel()}}},
        h('div',{className:'wa-row wa-head'},h('strong',null,t('title')),btn('×',closePanel,'wa-close',{'aria-label':t('close'),title:t('close')})),
        info && h('div',{role:'status',className:'wa-status'},info),open && (editing ? compose() : list()))),document.body))
  }
  return function SessionPanel(props) {
    if (!ctx.sidebarRight?.mounted || !props.sessionId || typeof HTMLElement.prototype.showPopover!=='function') return null
    return h(Panel,{key:props.sessionId,sessionId:props.sessionId,inputActions:props.inputActions,t:props.t})
  }
}

export function makeToolbar(React,controls,config,stylesheet) {
  const setting=config.showToolbar ?? {subscribe:()=>()=>{},getSnapshot:()=>true}
  return function Toolbar({sessionId,t}) {
    const enabled=React.useSyncExternalStore(setting.subscribe,setting.getSnapshot)!==false
    const [notice,setNotice]=React.useState('')
    const state=React.useSyncExternalStore(controls.subscribe,()=>controls.get(sessionId))
    const ticket=React.useRef(0)
    React.useEffect(()=>{
      if (!notice) return
      if (state?.handle || !enabled) { setNotice(''); return }
      const timer=setTimeout(()=>setNotice(''),3500)
      return ()=>clearTimeout(timer)
    },[notice,!!state?.handle,enabled,sessionId])
    React.useLayoutEffect(()=>()=>cancelAnimationFrame(ticket.current),[sessionId,enabled])
    if (!enabled || !sessionId) return null
    function activate(e) {
      const button=e.currentTarget
      cancelAnimationFrame(ticket.current)
      // DockKit activates the clicked pane when the click finishes bubbling.
      ticket.current=requestAnimationFrame(()=>{
        if (!button.isConnected) return
        const show=controls.get(sessionId)?.handle
        setNotice(show?'':t('unavailable'))
        show?.(button)
      })
    }
    const h=React.createElement
    const title=state?.picking?t('stop'):t('title')
    return h('span',{className:'dsh-wa-entry wa-tool'},h('style',null,stylesheet),
      h('button',{type:'button',onMouseDown:e=>e.preventDefault(),onClick:activate,
        'aria-label':title,title,'aria-expanded':!!state?.open,'aria-haspopup':'dialog'},title,
        (state?.count>0 || state?.pending) && h('sup',null,state.count||'·')),
      notice && h('small',{role:'status',className:'wa-tool-notice',title:notice},notice))
  }
}
