import { MIB, pickOptions } from './config.js'
import { pickPage } from './browser.js'
import { appendToDraft } from './draft.js'

export const labels = {
  title: '网页标注',
  close: '关闭',
  element: '选取元素',
  region: '框选区域',
  hint: '在右侧浏览器打开网页，选取元素或拖出一个区域。',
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
  limit: '最多暂存 {count} 条标注，请先加入草稿或删除部分标注。',
  skipped: '截图未取得，已保留定位信息。',
  sensitive: '已隐藏可能敏感的内容和截图。',
  chooseBrowser: '请先在右侧选中已打开的网页标签。',
  cancelled: '已取消选取。',
  inactive: '页面或会话已切换，请重新选取。',
  unavailable: '此页面暂不支持标注，请在桌面主窗口打开 HTTP(S) 网页。',
  timeout: '选取已超时，请重试。',
  invalid: '选区无效，请重新选择。',
  busy: '输入框暂不可用，批注已保留。',
  imagesOff: '当前版本不支持添加图片，请移除截图后重试。',
  added: '已加入草稿，请检查后发送。',
  notPersisted: '已插入，请检查草稿，勿重复添加。',
  limitImage: '截图总量超过 {size} MiB，已保留定位信息。',
  preview: '查看定位信息',
  stop: '取消网页选取',
  coordinates: '左 {left}，上 {top}',
  color: '文字颜色',
  backgroundColor: '背景颜色',
  fontSize: '字号',
}

export function makePanel(React, ctx, stylesheet, drafts, config) {
  const {createElement:h, useState, useRef, useEffect, useLayoutEffect} = React
  const screenshot = config.screenshotByDefault ?? {subscribe:()=>()=>{}, getSnapshot:()=>false}
  function Thumbnail({file, t}) {
    const [url, setUrl] = useState('')
    useEffect(() => {
      const src = URL.createObjectURL(file)
      setUrl(src)
      return () => URL.revokeObjectURL(src)
    }, [file])
    return url ? h('img',{src:url, alt:t('image')}) : null
  }
  function Panel({sessionId, inputActions, t}) {
    const store = drafts.get(sessionId) || {notes:[], editing:null}
    const [notes, setNotes] = useState(store.notes)
    const [editing, setEditing] = useState(store.editing)
    const defaultImage = React.useSyncExternalStore(screenshot.subscribe, screenshot.getSnapshot) === true
    const [withImage, setWithImage] = useState(defaultImage)
    useEffect(() => setWithImage(defaultImage), [defaultImage])
    const [info, setInfo] = useState('')
    const [clear, setClear] = useState(false)
    const [picking, setPicking] = useState(false)
    const [open, setOpen] = useState(false)
    const anchor = useRef(null), pop = useRef(null), operation = useRef(null), text = useRef(null)
    const sidebar = ctx.sidebarRight
    function update(items, editor = null) {
      if (items.length || editor) drafts.set(sessionId, {notes:items,editing:editor})
      else drafts.delete(sessionId)
      setNotes(items); setEditing(editor); setClear(false)
    }
    function dismiss() {
      pop.current?.hidePopover(); setClear(false); setOpen(false)
    }
    function position() {
      if (!anchor.current || !pop.current) return
      const a = anchor.current.getBoundingClientRect()
      const p = pop.current
      p.style.left = Math.max(8, Math.min(a.left, innerWidth - p.offsetWidth - 12)) + 'px'
      p.style.bottom = Math.max(8, Math.min(innerHeight - a.top + 10, innerHeight - p.offsetHeight - 8)) + 'px'
    }
    function reveal() {
      if (!pop.current || !anchor.current?.isConnected || sidebar.mounted.getSnapshot() !== sessionId) return
      if (!pop.current.matches(':popover-open')) pop.current.showPopover()
      setOpen(true); position()
    }
    useLayoutEffect(() => {
      if (open && editing) text.current?.focus()
    }, [open, editing?.id])
    useEffect(() => {
      const node = pop.current
      const toggle = () => {setOpen(node.matches(':popover-open')); setClear(false)}
      node.addEventListener('toggle', toggle)
      const resize = new ResizeObserver(position)
      resize.observe(node)
      window.addEventListener('resize', position)
      const unsubscribe = sidebar.mounted.subscribe(() => {
        if (sidebar.mounted.getSnapshot() !== sessionId) { operation.current?.abort(); dismiss() }
      })
      return () => {
        const pending = operation.current; operation.current = null; pending?.abort()
        unsubscribe(); resize.disconnect(); node.removeEventListener('toggle',toggle)
        window.removeEventListener('resize', position)
      }
    }, [sessionId])
    const btn = (label, onClick, cls='', extra={}) => h('button',{type:'button',onClick,className:cls,...extra},label)
    async function start(mode) {
      if (operation.current) return
      const options = pickOptions(config)
      if (notes.length >= options.maxNotes) return setInfo(t('limit',{count:String(options.maxNotes)}))
      const op = new AbortController()
      operation.current = op; dismiss(); setInfo(''); setPicking(true)
      try {
        const entry = await pickPage(sidebar,sessionId,mode,t(mode+'Help'),{...options, withImage},op.signal)
        if (op.signal.aborted || operation.current !== op || sidebar.mounted.getSnapshot() !== sessionId) return
        if (entry.file && notes.reduce((n,item)=>n+(item.file?.size || 0),entry.file.size) > options.maxTotalMiB * MIB) {
          entry.file=null; entry.skipped=true; setInfo(t('limitImage',{size:String(options.maxTotalMiB)}))
        }
        update(notes,{...entry,id:crypto.randomUUID(),comment:'',commentLimit:options.maxCommentLength})
      } catch (err) {
        if (operation.current === op) setInfo(t(Object.hasOwn(labels,err.message)?err.message:'unavailable'))
      } finally {
        if (operation.current === op) { operation.current = null; setPicking(false); reveal() }
      }
    }
    function save() {
      if (!editing.comment.trim()) return text.current?.focus()
      const next = {...editing,comment:editing.comment.trim()}
      update(notes.some(n=>n.id===next.id) ? notes.map(n=>n.id===next.id?next:n) : [...notes,next])
      setInfo('')
    }
    function insert() {
      try {
        const result = appendToDraft(ctx,sessionId,inputActions,notes)
        update([]); setInfo(t(result))
      } catch (e) {setInfo(t(Object.hasOwn(labels,e.message) ? e.message : 'busy'))}
    }
    function meta(n) {
      const s=n.selection, rect=s.rect
      return h('details',null,h('summary',{title:t('preview')},
        (s.tag ? '<'+s.tag+'> ' : '')+(s.text || (s.kind==='element'?t('element'):t('region'))) + ' · ' + rect.width+'×'+rect.height),
        h('div',{className:'wa-meta'}, n.page, h('br'), s.selector && s.selector+' · ',
          t('coordinates',{left:String(rect.x),top:String(rect.y)}),
          s.style && h('div',null,Object.entries(s.style).filter(([,v])=>v).map(([k,v])=>t(k)+'：'+v).join(' · '))))
    }
    const compose = () => h(React.Fragment,null,
      meta(editing),
      editing.file && h('div',{className:'wa-preview'},h(Thumbnail,{file:editing.file,t}),
        btn(t('removeImage'),()=>update(notes,{...editing,file:null}),'wa-link')),
      editing.selection.sensitive ? h('small',null,t('sensitive')) : editing.skipped && !info ? h('small',null,t('skipped')) : null,
      h('textarea',{value:editing.comment,ref:text,'aria-label':t('comment'),placeholder:t('text'),rows:4,maxLength:editing.commentLimit,
        onChange:e=>update(notes,{...editing,comment:e.target.value}),
        onKeyDown:e=>{e.stopPropagation(); if (e.key==='Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) save()}}),
      h('div',{className:'wa-row'},btn(t('cancel'),()=>{update(notes);setInfo('')}),
        h('small',null,t('counter',{count:String(editing.comment.length),limit:String(editing.commentLimit)})),
        btn(t('save'),save,'wa-primary',{disabled:!editing.comment.trim()})))
    const list = () => h(React.Fragment,null,
      h('div',{className:'wa-row wa-picks'},btn(t('element'),()=>start('element'),'wa-secondary'),btn(t('region'),()=>start('region'),'wa-secondary')),
      h('label',{className:'wa-check'},h('input',{type:'checkbox',checked:withImage,onChange:e=>setWithImage(e.target.checked)}),t('screenshot')),
      notes.length===0 && h('div',{className:'wa-empty'},h('p',null,t('hint')),
        btn(t('open'),()=>{ try {sidebar.openTab('browser');dismiss()} catch {setInfo(t('unavailable'))} },'wa-link')),
      notes.length>0 && h('ol',null,notes.map((n,index)=>h('li',{key:n.id},
        h('div',{className:'wa-note'},h('b',null,index+1),h('span',null,n.comment)),meta(n),
        n.file && h(Thumbnail,{file:n.file,t}),
        h('div',{className:'wa-row'},btn(t('edit'),()=>{update(notes,n);setInfo('')},'wa-link'),
          btn(t('del'),()=>{update(notes.filter(i=>i.id!==n.id));setInfo('')},'wa-link'))))),
      h('small',null,t('privacy')),
      notes.length>0 && h('div',{className:'wa-row'},btn(t(clear?'confirm':'clear'),()=>clear ? update([]) : setClear(true)),
        btn(t('add')+' · '+notes.length,insert,'wa-primary')))
    const title = picking ? t('stop') : t('title')
    const description = editing ? t('pending') : notes.length ? t('noteCount',{count:String(notes.length)}) : undefined
    return h('span',{className:'dsh-wa-entry'},h('style',null,stylesheet),
      btn(h(React.Fragment,null,
        h('svg',{width:18,height:18,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
          h('path',{d:picking?'M5 5l14 14M19 5L5 19':'M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m2-11 11 4-5 2-2 5z'})),
        (notes.length>0 || editing) && h('sup',null,notes.length || '·')),
        ()=>picking?operation.current?.abort():open?dismiss():reveal(),'wa-trigger',
        {ref:anchor,title,'aria-label':title,'aria-description':description,'aria-expanded':open,'aria-haspopup':'dialog',onMouseDown:e=>e.preventDefault()}),
      h('div',{popover:'auto',ref:pop,className:'dsh-wa-card',role:'dialog','aria-label':t('title'),
        onKeyDown:e=>{e.stopPropagation(); if(e.key==='Escape'){dismiss();anchor.current?.focus()}}},
        h('div',{className:'wa-row wa-head'},h('strong',null,t('title')),btn('×',dismiss,'wa-close',{'aria-label':t('close'),title:t('close')})),
        info && h('div',{role:'status',className:'wa-status'},info),editing ? compose() : list()))
  }
  return function SessionPanel(props) {
    if (!window.dshDesktop?.browser) return null
    return h(Panel,{key:props.sessionId,sessionId:props.sessionId,inputActions:props.inputActions,t:props.t})
  }
}
