import { annotationText } from './model.js'

// Synchronous handoff avoids races with edits and never calls submit/send.
export function appendToDraft(ctx, sessionId, actions, notes) {
  const binding = ctx.sessions.binding(sessionId)
  if (!binding || !notes.length || ctx.sidebarRight.mounted.getSnapshot() !== sessionId) throw Error('inactive')
  const conversation = ctx.conversation
  const input = conversation.input.for(binding.ctx)
  const snapshot = () => input.state.getSnapshot()
  if (!input.canInsertReferences() || snapshot().phase !== 'plain') throw Error('busy')
  // Numbering continues after attachments the composer already holds. The prompt is built before any
  // draft is created, so an invalid note fails here and never leaves a half-inserted attachment.
  const prompt = annotationText(notes, snapshot().attachmentIds?.length ?? 0)
  const attachments = []
  let added = false
  try {
    for (const [idx,note] of notes.entries()) {
      if (!note.file || note.selection.sensitive) continue
      if (typeof conversation.createDrafts !== 'function' || typeof conversation.releaseDraftAttachments !== 'function') throw Error('imagesOff')
      const type = note.file.type || 'image/png'
      const extension = imageExtensions.get(type)
      if (!extension || !note.file.size || typeof File === 'undefined') throw Error('imagesOff')
      const file = new File([note.file], '标注-' + (idx+1) + '.' + extension, {type})
      // Use local image drafts; do not initiate background uploads on selection.
      const created = conversation.createDrafts(sessionId, [file], false)
      // Whatever the host created is tracked before validation so it can be released on failure.
      attachments.push(...created)
      if (created.length !== 1 || !created[0]?.id) throw Error('imagesOff')
    }
    if (attachments.length) {
      if (!actions.addAttachments(attachments.map(a => a.id))) throw Error('busy')
      added = true
    }
    if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId || ctx.sessions.binding(sessionId) !== binding) throw Error('inactive')
    if (conversation.input.requestDraftInitialization(binding, {prompt, whenDraftExists:'append'}) !== 'applied') throw Error('busy')
  } catch (err) {
    // Roll back only what this call created. Cleanup failures must not hide the original error.
    if (added) for (const draft of attachments) { try { actions.removeAttachment(draft.id) } catch { /* best effort */ } }
    if (attachments.length) { try { conversation.releaseDraftAttachments(attachments) } catch { /* best effort */ } }
    throw err
  }
  // A persistence failure must not cause duplicate insertion if the user retries.
  try { actions.persistDraft() } catch { return 'notPersisted' }
  return 'added'
}

const imageExtensions = new Map([['image/png','png'],['image/jpeg','jpg'],['image/webp','webp']])
