export const MIB = 1024 * 1024

// One definition for Host validation, client defaults and the settings form.
export const fields = {
  screenshotByDefault: {label:'默认附上局部截图', default:false},
  timeoutSeconds: {label:'选取超时（秒）', default:90, min:10, max:300},
  maxNotes: {label:'每个会话的标注条数上限', default:20, min:1, max:20},
  maxCommentLength: {label:'每条批注的字数上限', default:1200, min:1, max:1200},
  maxImageMiB: {label:'单张截图上限（MiB）', default:2, min:1, max:2},
  maxTotalMiB: {label:'每个会话的截图总量上限（MiB）', default:8, min:2, max:8}
}

export function validSetting(field, value) {
  if (typeof field.default === 'boolean') return typeof value === 'boolean'
  return Number.isInteger(value) && value >= field.min && value <= field.max
}

// Read fresh synchronized references for each pick. Older clients may have no values.
export function pickOptions(config) {
  const options = {}
  for (const [key, field] of Object.entries(fields)) {
    const value = config[key]?.get?.()
    options[key] = validSetting(field, value) ? value : field.default
  }
  return options
}

// Unset an override when returning to the inherited value. Never replace the whole row.
export function configChanges(state, values) {
  const ops = []
  for (const [key, field] of Object.entries(fields)) {
    const value = values[key]
    if (!validSetting(field, value)) return null
    if (value === state.value[key]) continue
    const inherited = state.base?.[key] ?? field.default
    ops.push(value === inherited ? {op:'unset', path:[key]} : {op:'set', path:[key], value})
  }
  return ops
}
