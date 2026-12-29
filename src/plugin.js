import {labels, makePanel, makeToolbar, panelControls} from './ui.js'
import {settingsLabels, makeSettings} from './settings.js'

const rowId = 'shaba-web-annotator'
const locale = 'shabaWebAnnotator'

export function plugin(React, stylesheet, createPortal) {
  return {
    inject:['slots','locale','sidebarRight','sessions','conversation'],
    apply(ctx, config = {}) {
      const drafts = new Map(), controls = panelControls()
      // Conversation controls and notices stay in Chinese regardless of the shell locale.
      const messages = {...labels, ...settingsLabels}
      ctx.effect(() => ctx.locale.register(locale, {zh:messages, en:messages}))
      const register=(name,options,component)=>ctx.effect(()=>ctx.slots.inject(name,()=>
        ctx.slots.register({name,locale,...options},component)))
      register('conversation.input.left',{id:rowId,order:14},makePanel(React,ctx,stylesheet,drafts,config,controls,createPortal))
      register('sidebar.right.tab.document.actions',{id:rowId,order:14},makeToolbar(React,controls,config,stylesheet))
      register('plugins.row.config',{key:'@shabahu/dsh-web-annotator#'+rowId},makeSettings(React,stylesheet))
      ctx.effect(() => () => { controls.clear(); drafts.clear() })
    }
  }
}
