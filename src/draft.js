import { annotationText } from './model.js'

// Synchronous handoff avoids races with edits and never calls submit/send.
export function appendToDraft(ctx, sessionId, actions, notes, t) {
  const binding = ctx.sessions.binding(sessionId)
  if (!binding || !notes.length || ctx.sidebarRight.mounted.getSnapshot() !== sessionId) throw Error('inactive')
  const conversation = ctx.conversation
  const input = conversation.input.for(binding.ctx)
  if (!input.canInsertReferences() || input.state.getSnapshot().phase !== 'plain') throw Error('busy')
  const prompt = annotationText(notes, t)
  const attachments = []
  let added = false
  try {
    for (const [idx,note] of notes.entries()) {
      if (!note.file) continue
      if (typeof conversation.createDrafts !== 'function' || typeof conversation.releaseDraftAttachments !== 'function') throw Error('imagesOff')
      const file = new File([note.file], 'annotation-' + (idx+1) + '.png', {type:'image/png'})
      // Use local image drafts; do not initiate background uploads on selection.
      attachments.push(...conversation.createDrafts(sessionId, [file], false))
    }
    if (attachments.length) {
      if (!actions.addAttachments(attachments.map(a => a.id))) throw Error('busy')
      added = true
    }
    const status = conversation.input.requestDraftInitialization(binding, {prompt, whenDraftExists:'append'})
    if (status !== 'applied') throw Error('busy')
  } catch (err) {
    if (added) for (const draft of attachments) actions.removeAttachment(draft.id)
    if (attachments.length) conversation.releaseDraftAttachments(attachments)
    throw err
  }
  // A persistence failure must not cause duplicate insertion if the user retries.
  try { actions.persistDraft() } catch { return 'notPersisted' }
  return 'added'
}
