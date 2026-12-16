import {makePanel} from './ui.js'

export function plugin(React, stylesheet) {
  return {
    inject:['slots','sidebarRight','sessions','conversation'],
    apply(ctx) {
      const drafts = new Map()
      const name = 'conversation.input.left'
      const Panel = makePanel(React, ctx, stylesheet, drafts)
      ctx.slots.inject(name, () => ctx.slots.register({name,id:'shaba-web-annotator',order:14}, Panel))
      ctx.effect(() => () => drafts.clear())
    }
  }
}
