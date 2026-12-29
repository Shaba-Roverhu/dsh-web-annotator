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

export const modeTitles = {auto:'按预览自动选择',element:'点选',region:'框选',text:'文本标注',cell:'单元格标注'}
export const annotationFields = {
  ...fields,
  defaultMode:{label:'首选标注模式',default:'auto',choices:modeTitles},
  extractText:{label:'提取选中文字和单元格内容',default:true},
  includeContext:{label:'附加原文上下文',default:false},
  contextLength:{label:'上下文长度上限（字）',default:100,min:0,max:500},
  showToolbar:{label:'显示文档工具栏标注按钮',default:true},
  includePath:{label:'附加文件路径',default:true},
  imageQuality:{label:'局部截图压缩质量（%）',default:88,min:40,max:100}
}

export function annotationOptions(config = {}) {
  const options = pickOptions(config)
  for (const [key, spec] of Object.entries(annotationFields)) {
    if (key in fields) continue
    const value = config[key]?.get?.()
    options[key] = validSetting(spec,value) ? value : spec.default
  }
  return options
}

export function validSetting(field, value) {
  if (field.choices) return typeof value === 'string' && Object.hasOwn(field.choices,value)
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
  for (const [key, field] of Object.entries(annotationFields)) {
    if (!(key in fields) && !(key in values) && !(key in state.value)) continue
    const value = values[key]
    if (!validSetting(field, value)) return null
    if (value === state.value[key]) continue
    const inherited = state.base?.[key] ?? field.default
    ops.push(value === inherited ? {op:'unset', path:[key]} : {op:'set', path:[key], value})
  }
  return ops
}
