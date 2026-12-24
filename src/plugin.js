import {labels, makePanel} from './ui.js'
import {settingsLabels, makeSettings} from './settings.js'

const rowId = 'shaba-web-annotator'
const locale = 'shabaWebAnnotator'

export function plugin(React, stylesheet) {
  return {
    inject:['slots','locale','sidebarRight','sessions','conversation'],
    apply(ctx, config = {}) {
      const drafts = new Map()
      // Conversation controls and notices stay in Chinese regardless of the shell locale.
      const messages = {...labels, ...settingsLabels}
      ctx.effect(() => ctx.locale.register(locale, {zh:messages, en:messages}))
      const name = 'conversation.input.left'
      const Panel = makePanel(React, ctx, stylesheet, drafts, config)
      ctx.slots.inject(name, () => ctx.slots.register({name,id:rowId,order:14,locale}, Panel))
      const settings = 'plugins.row.config'
      ctx.slots.inject(settings, () => ctx.slots.register({
        name:settings, key:'@shabahu/dsh-web-annotator#' + rowId, locale
      }, makeSettings(React, stylesheet)))
      ctx.effect(() => () => drafts.clear())
    }
  }
}
