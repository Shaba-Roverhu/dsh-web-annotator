import {annotationFields as fields, configChanges, validSetting} from './config.js'

export const settingsLabels = {
  ...Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.label])),
  configSummary: '设置选取模式、引用内容、文件路径、截图和标注上限。',
  configHint: '保存后从下次选取开始使用新配置。调低上限不会删除已有标注。截图可能包含敏感内容，选取前可单独关闭。',
  configLoading: '正在读取配置…',
  configUnavailable: '无法读取配置。请确认已启用插件，且当前版本支持插件配置。',
  configReadOnly: '当前配置为只读。',
  configRange: '范围：{min}–{max}',
  configInvalid: '请按提示输入范围内的整数。',
  configSave: '保存配置',
  configReset: '恢复默认值',
  configDiscard: '放弃修改',
  configSaving: '正在保存…',
  configSaved: '配置已保存。',
  configError: '未能确认保存结果，请检查配置后重试。',
  configStale: '其他窗口已更改配置。请放弃本次修改，核对最新值后重试。'
}

export function makeSettings(React, stylesheet) {
  const {createElement:h, useState} = React
  return function Settings({view, form, t}) {
    const [draft, setDraft] = useState(null)
    const [notice, setNotice] = useState('')
    if (view === 'summary') return t('configSummary')
    const state = form?.state
    if (state?.status !== 'ready' || !state.value || state.revision == null) {
      return h('p',{role:'status'}, t(state?.status === 'loading' ? 'configLoading' : 'configUnavailable'))
    }
    const inherited = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, state.base?.[key] ?? field.default]))
    const values = draft?.values ?? {...inherited,...state.value}
    const saving = notice === 'configSaving'
    const stale = draft && draft.revision !== state.revision && !saving
    const disabled = !state.writable || saving || stale
    const ops = configChanges({...state,value:{...inherited,...state.value}}, values)
    const message = !state.writable ? 'configReadOnly' : stale ? 'configStale' : !ops ? 'configInvalid' : notice
    function stage(next) {
      setNotice('')
      setDraft(next && {values:next, revision:draft?.revision ?? state.revision})
    }
    function reset() {
      stage(inherited)
    }
    async function submit(event) {
      event.preventDefault()
      if (disabled || !draft || !ops?.length) return
      setNotice('configSaving')
      try {
        const accepted = await form.mutate(ops, draft.revision)
        if (accepted) setDraft(null)
        setNotice(accepted ? 'configSaved' : 'configError')
      } catch { setNotice('configError') }
    }
    return h('form', {className:'dsh-wa-settings', onSubmit:submit, noValidate:true},
      h('style',null,stylesheet), h('p',null,t('configHint')),
      ...Object.entries(fields).map(([key, field]) => {
        const checkbox = typeof field.default === 'boolean'
        const value = values[key]
        if (field.choices) return h('label',{key}, t(key),
          h('select',{disabled,value,onChange:e=>stage({...values,[key]:e.target.value})},
            ...Object.entries(field.choices).map(([id,label])=>h('option',{key:id,value:id},label))))
        const onChange = ({target}) => stage({...values, [key]:checkbox ? target.checked : target.value === '' ? '' : target.valueAsNumber})
        return h('label',{key,className:checkbox ? 'wa-boolean' : undefined},
          h('span',null,t(key), !checkbox && h('small',null,t('configRange',{min:String(field.min),max:String(field.max)}))),
          h('input',{disabled, onChange, 'aria-invalid':!validSetting(field,value),
            ...(checkbox ? {type:'checkbox', checked:value} : {type:'number', value, min:field.min, max:field.max, step:1})}))
      }),
      h('div',{className:'wa-actions'},
        h('button',{type:'button', disabled, onClick:reset},t('configReset')),
        draft && h('button',{type:'button',disabled:saving,onClick:()=>stage(null)},t('configDiscard')),
        h('button',{type:'submit',disabled:disabled || !ops?.length},t('configSave'))),
      h('p',{role:'status'},message && t(message)))
  }
}
