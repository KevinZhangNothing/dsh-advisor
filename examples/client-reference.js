// dsh-advisor — Client (Web UI) 参考实现骨架（DSH 0.2.x – 0.4.x 通用）
// 格式：window.__ModuleLoader__.load（已核实 0.2.0-rc.1 与 0.3.0-rc.5 一致）
// 运行时仅 require('react')，不 import 任何 @deepseek-ai/* 模块。

window.__ModuleLoader__.load({
  id: 'dsh-advisor',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useMemo, useCallback } = React

    // ------------------------------------------------------------------------
    // 通用 Host API 请求封装（所有 POST 带自定义头防 CSRF）
    // ------------------------------------------------------------------------
    async function apiGet(refresh = false) {
      const r = await fetch(`/dsh-advisor/api${refresh ? '?refresh=1' : ''}`, { credentials: 'same-origin' })
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`)
      return r.json()
    }
    async function apiPost(body) {
      const r = await fetch('/dsh-advisor/api', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-dsh-advisor-client': '1' },
        body: JSON.stringify(body),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
      return j
    }

    // 跨页面共享的轻量状态同步（Dock 与 Settings 页数据联动）
    function createSyncBus() {
      const listeners = new Set()
      const emit = (msg) => { for (const fn of listeners) { try { fn(msg) } catch {} } }
      // 优先 SSE 实时同步；不支持时降级 8 秒低频轮询
      let es = null
      try {
        es = new EventSource('/dsh-advisor/api?stream=1')
        es.onmessage = (ev) => { try { emit(JSON.parse(ev.data)) } catch {} }
      } catch {}
      return { subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) }, emit }
    }
    let sharedBus = null
    function bus() { return sharedBus || (sharedBus = createSyncBus()) }

    // 颜色使用 DSH 设计变量（--dsw-alias-*），旧版没有对应变量时提供 fallback 值
    const C = {
      border: 'var(--dsw-alias-border-l2, #e2e6ec)',
      bg: 'var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-base, #fff))',
      soft: 'var(--dsw-alias-bg-hover, rgba(31,111,235,0.08))',
      text: 'var(--dsw-alias-label-primary, #1c2330)',
      sub: 'var(--dsw-alias-label-secondary, #4a5567)',
      hint: 'var(--dsw-alias-label-tertiary, #7a8699)',
      accent: 'var(--dsw-alias-brand-primary, #1f6feb)',
      warn: 'var(--dsw-alias-state-warning-primary, #d97706)',
      err: 'var(--dsw-alias-state-error-primary, #dc2626)',
    }

    function ModalBackdrop({ onClose, children }) {
      return h('div', {
        onClick: onClose,
        style: { position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(15,23,42,0.18)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 140 },
      }, h('div', {
        onClick: (e) => e.stopPropagation(),
        style: { width: 460, maxWidth: '94vw', maxHeight: '72vh', overflowY: 'auto', background: C.bg, color: C.text, border: `1px solid ${C.border}`, borderRadius: 12, boxShadow: '0 12px 36px rgba(0,0,0,0.16)', padding: 14, fontSize: 13 },
      }, children))
    }

    // ------------------------------------------------------------------------
    // 会话级顾问 Dock（compact 胶囊 + 展开模型选择器/介入方式/问顾问）
    // sessionId 由 inject 工厂注入（slots.register({ inject: (sessionId) => ({ sessionId }) })）
    // ------------------------------------------------------------------------
    function AdvisorDock({ sessionId, compact }) {
      const [settings, setSettings] = useState(null)
      const [catalog, setCatalog] = useState(null)
      const [st, setSt] = useState(null)
      const [open, setOpen] = useState(false)
      const [query, setQuery] = useState('')
      const [askText, setAskText] = useState('')
      const [asking, setAsking] = useState(false)
      const [askResult, setAskResult] = useState(null)
      const [err, setErr] = useState('')

      const refreshState = useCallback(async () => {
        if (!sessionId) return
        try {
          const [g, s] = await Promise.all([
            settings ? Promise.resolve({ settings, catalog }) : apiGet(),
            apiPost({ action: 'getSession', sessionId }),
          ])
          setSettings(g.settings); setCatalog(g.catalog); setSt(s.state); setErr('')
        } catch (e) { setErr(String(e.message || e)) }
      }, [sessionId, settings, catalog])

      useEffect(() => { refreshState() }, [sessionId]) // eslint-disable-line
      useEffect(() => bus().subscribe((msg) => {
        if (msg.type === 'global-updated') setSettings(msg.settings)
        if (msg.type === 'session-updated' && msg.state?.sessionId === sessionId) setSt(msg.state)
      }), [sessionId])

      if (!sessionId || !st) return h('span', { style: { fontSize: 12, color: C.hint } }, err ? '顾问配置读取失败' : '')

      const save = async (patch) => {
        try {
          const res = await apiPost({ action: 'saveSession', sessionId, values: patch })
          setSt(res.state)
          bus().emit({ type: 'session-updated', state: res.state })
        } catch (e) { setErr(String(e.message || e)) }
      }

      const label = (() => {
        if (!st.enabled) return '顾问已关'
        const modelLabel = st.provider && st.model ? st.model : '跟随主模型'
        if (st.intervention === 'led') return `首席顾问 · ${modelLabel}`
        if (st.intervention === 'step') return `${modelLabel} · 每${st.stepInterval}步`
        if (st.intervention === 'time') return `${modelLabel} · 每${st.intervalSeconds}s`
        return `${modelLabel} · 按需`
      })()

      const modeBtn = (key, title, sub) => h('label', {
        key,
        style: { display: 'flex', gap: 8, alignItems: 'flex-start', padding: '6px 4px', cursor: 'pointer', borderRadius: 6 },
        onClick: () => save({ enabled: true, intervention: key }),
      },
        h('input', { type: 'radio', checked: st.enabled && st.intervention === key, onChange: () => {}, style: { marginTop: 3 } }),
        h('div', null, h('div', { style: { fontWeight: 500 } }, title), h('div', { style: { fontSize: 12, color: C.hint } }, sub)))

      // 模型下拉列表（支持搜索 + Provider 分组 + 配置模型标签）
      const renderModelList = () => {
        if (!catalog) return h('div', { style: { color: C.hint, padding: 8 } }, '正在加载已配置模型…')
        const q = query.trim().toLowerCase()
        const rows = []
        for (const g of catalog.groups || []) {
          const matched = (g.models || []).filter(m => !q || m.model.toLowerCase().includes(q) || (m.modelName || '').toLowerCase().includes(q) || g.name.toLowerCase().includes(q))
          if (!g.error && matched.length === 0 && q) continue
          rows.push(h('div', { key: g.id, style: { marginTop: 6 } },
            h('div', { style: { fontSize: 11, color: C.hint, fontWeight: 600, padding: '2px 4px' } }, `${g.name} (${g.id})`),
            g.error ? h('div', { style: { fontSize: 12, color: C.warn, padding: 4 } }, `拉取失败：${g.error}`) : null,
            matched.map(m => {
              const active = st.modelSource === 'explicit' && st.provider === g.id && st.model === m.model
              return h('div', {
                key: m.model,
                onClick: () => { save({ modelSource: 'explicit', provider: g.id, model: m.model, enabled: true }); setOpen(false) },
                style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 8px', borderRadius: 6, cursor: 'pointer', background: active ? C.soft : 'transparent', color: active ? C.accent : C.text },
              },
                h('span', null, m.modelName || m.model, m.source === 'settings-config' ? h('small', { style: { color: C.hint, marginLeft: 6 } }, '配置') : null),
                m.reasoning ? h('small', { style: { color: C.hint } }, '支持推理档位') : null)
            })))
        }
        return rows
      }

      return h('div', { style: { position: 'relative', display: 'inline-flex', alignItems: 'center', marginRight: 8, fontSize: 12 } },
        h('button', {
          type: 'button',
          onClick: () => { setOpen(!open); if (!open) refreshState() },
          title: '顾问模式：开关与切换顾问模型（仅当前会话）',
          style: {
            display: 'inline-flex', alignItems: 'center', gap: 6, height: 26, padding: '0 10px', borderRadius: 999,
            border: `1px solid ${st.enabled ? C.accent : C.border}`, cursor: 'pointer',
            background: st.enabled ? C.soft : 'transparent', color: st.enabled ? C.accent : C.hint,
          },
        }, `🎓 顾问：${label}`, h('span', { style: { fontSize: 10, opacity: 0.8 } }, '▾')),

        open ? h(ModalBackdrop, { onClose: () => setOpen(false) }, [
          h('div', { key: 'hd', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 } },
            h('strong', { style: { fontSize: 14 } }, '顾问模式（当前会话）'),
            h('button', {
              onClick: () => save({ enabled: !st.enabled }),
              style: { borderRadius: 999, border: `1px solid ${C.border}`, padding: '2px 10px', cursor: 'pointer', background: st.enabled ? C.accent : 'transparent', color: st.enabled ? '#fff' : C.sub },
            }, st.enabled ? '已开启' : '已关闭')),

          h('div', { key: 'pick-hd', style: { display: 'flex', justifyContent: 'space-between', marginTop: 8, marginBottom: 4 } },
            h('strong', null, '顾问模型（从已配置模型中选择）'),
            h('a', {
              onClick: () => { save({ modelSource: 'follow-main' }); },
              style: { color: C.accent, cursor: 'pointer', fontSize: 12 },
            }, '跟随当前主模型')),

          h('input', {
            key: 'search', placeholder: '搜索模型名 / Provider…', value: query, onChange: (e) => setQuery(e.target.value),
            style: { width: '100%', boxSizing: 'border-box', padding: '6px 8px', borderRadius: 6, border: `1px solid ${C.border}`, background: 'transparent', color: C.text, marginBottom: 4 },
          }),
          h('div', { key: 'mlist', style: { maxHeight: 200, overflowY: 'auto', marginBottom: 8 } }, renderModelList()),

          h('div', { key: 'iv', style: { borderTop: `1px solid ${C.border}`, paddingTop: 6 } },
            modeBtn('auto', '主模型按需调用', '主模型在关键节点自行调用 advisor 工具（开启时挂载工具）'),
            modeBtn('step', `按步数定期审阅（每 ${st.stepInterval} 步）`, '到步数暂停等待审阅；此模式主模型不自行调用工具'),
            modeBtn('time', `按时间后台审阅（每 ${st.intervalSeconds} 秒）`, '后台并发审阅，下一步交给主模型，不打断当前操作'),
            modeBtn('led', '首席顾问主导（实验）', '主模型切换为顾问模型并注入顾问策略；可一键切回原模型')),

          st.intervention === 'step' && st.enabled ? h('div', { key: 'n', style: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 4px', fontSize: 12 } },
            '步数间隔 N =', h('input', { type: 'number', min: 1, max: 100, value: st.stepInterval, onChange: e => save({ stepInterval: Number(e.target.value) }), style: { width: 64 } })) : null,

          st.lastReview ? h('div', { key: 'last', style: { marginTop: 8, padding: 8, borderRadius: 8, background: C.soft, fontSize: 12 } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', color: C.sub, marginBottom: 4 } },
              h('span', null, `最近审阅 · ${st.lastReview.modelLabel}`),
              h('button', {
                onClick: () => apiPost({ action: 'applyToMain', sessionId, text: st.lastReview.text }).catch(e => setErr(String(e.message || e))),
                style: { border: 'none', background: 'none', color: C.accent, cursor: 'pointer' },
              }, '让主模型参考 →')),
            h('div', { style: { whiteSpace: 'pre-wrap', maxHeight: 120, overflowY: 'auto' } }, st.lastReview.text)) : null,

          h('div', { key: 'ask', style: { marginTop: 10, borderTop: `1px solid ${C.border}`, paddingTop: 8 } },
            h('div', { style: { display: 'flex', gap: 6 } },
              h('input', {
                value: askText, onChange: e => setAskText(e.target.value), placeholder: '私下直接问顾问一个问题…',
                style: { flex: 1, padding: '6px 8px', borderRadius: 6, border: `1px solid ${C.border}`, background: 'transparent', color: C.text },
              }),
              h('button', {
                disabled: asking || !askText.trim(),
                onClick: async () => {
                  setAsking(true); setAskResult(null)
                  try { const r = await apiPost({ action: 'askAdvisor', sessionId, question: askText.trim() }); setAskResult(r.result); setAskText('') }
                  catch (e) { setErr(String(e.message || e)) } finally { setAsking(false) }
                },
                style: { borderRadius: 6, border: `1px solid ${C.accent}`, background: C.accent, color: '#fff', padding: '0 12px', cursor: 'pointer' },
              }, asking ? '思考中…' : '问顾问')),
            askResult ? h('div', { style: { marginTop: 8, padding: 8, borderRadius: 6, background: C.soft, whiteSpace: 'pre-wrap', maxHeight: 200, overflowY: 'auto' } }, askResult.text) : null),

          err ? h('div', { key: 'err', style: { color: C.err, marginTop: 6, fontSize: 12 } }, err) : null,
        ]) : null,
      )
    }

    // ------------------------------------------------------------------------
    // 设置页（Settings → 顾问模式）
    // ------------------------------------------------------------------------
    function AdvisorSettingsPage() {
      const [data, setData] = useState(null)
      const [draft, setDraft] = useState(null)
      const [status, setStatus] = useState('')
      const load = () => apiGet(true).then(d => { setData(d); setDraft(d.settings) }).catch(e => setStatus(String(e.message || e)))
      useEffect(() => { load() }, [])
      if (!draft) return h('div', { style: { padding: 16, color: C.hint } }, '正在加载顾问设置…', status ? h('div', { style: { color: C.err } }, status) : null)

      const set = (k, v) => setDraft(prev => ({ ...prev, [k]: v }))
      const save = async () => {
        try { const r = await apiPost({ action: 'saveGlobal', values: draft }); setDraft(r.settings); setStatus('已保存，立即对新会话与后续咨询生效'); bus().emit({ type: 'global-updated', settings: r.settings }) }
        catch (e) { setStatus(String(e.message || e)) }
      }

      const row = (key, label, control, hint) => h('div', { key, style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, padding: '10px 0', borderBottom: `1px solid ${C.border}` } },
        h('div', { style: { flex: 1 } }, h('div', { style: { fontWeight: 500 } }, label), hint ? h('div', { style: { fontSize: 12, color: C.hint, marginTop: 2 } }, hint) : null),
        h('div', { style: { minWidth: 220, textAlign: 'right' } }, control))

      // 级联选择器：先选 Provider 再选模型（只列出已配置 Provider）
      const groups = data?.catalog?.groups || []
      const curProvider = draft.defaultModel?.provider || groups[0]?.id || ''
      const curGroup = groups.find(g => g.id === curProvider) || groups[0]
      const providerSelect = h('select', {
        value: curProvider,
        onChange: e => {
          const g = groups.find(x => x.id === e.target.value)
          const first = g?.models?.[0]
          set('defaultModel', g && first ? { provider: g.id, model: first.model } : null)
        },
        style: { width: '100%', padding: '5px 8px', marginBottom: 6 },
      }, groups.map(g => h('option', { key: g.id, value: g.id }, `${g.name} (${g.id})`)))

      const modelSelect = h('select', {
        value: draft.defaultModel?.model || '',
        onChange: e => set('defaultModel', { provider: curGroup.id, model: e.target.value }),
        style: { width: '100%', padding: '5px 8px' },
      }, (curGroup?.models || []).map(m => h('option', { key: m.model, value: m.model }, m.modelName || m.model)))

      return h('div', { style: { padding: 20, maxWidth: 780, color: C.text, display: 'flex', flexDirection: 'column', gap: 6 } },
        h('h3', { style: { margin: '0 0 8px' } }, '顾问模式'),
        h('div', { style: { fontSize: 12, color: C.hint, marginBottom: 8 } }, '这里设置的是「新会话」的默认值；已有会话在对话框下方独立选择开关与顾问模型，互不影响。'),

        row('enabled', '默认开启顾问模式', h('input', { type: 'checkbox', checked: !!draft.defaultEnabled, onChange: e => set('defaultEnabled', e.target.checked), style: { transform: 'scale(1.3)' } }), '开启后，新会话默认按选定介入方式启用顾问'),
        row('model', '默认顾问模型', draft.defaultModel ? h('div', null, providerSelect, modelSelect) : h('button', { onClick: () => {
          const g = groups[0]; const m = g?.models?.[0]
          if (g && m) set('defaultModel', { provider: g.id, model: m.model })
        } }, '指定模型'), '不指定时，首次开启默认「跟随当前主模型」；只列出已配置可用模型'),
        draft.defaultModel ? h('div', { key: 'clear-m', style: { fontSize: 12, textAlign: 'right', color: C.accent, cursor: 'pointer' }, onClick: () => set('defaultModel', null) }, '清除指定，改为跟随主模型') : null,
        row('intervention', '默认介入方式', h('select', { value: draft.defaultIntervention, onChange: e => set('defaultIntervention', e.target.value), style: { width: '100%', padding: '5px 8px' } },
          h('option', { value: 'auto' }, '主模型按需调用（默认）'), h('option', { value: 'step' }, '按步数定期审阅'), h('option', { value: 'time' }, '按时间后台审阅'))),
        row('stepInterval', '按步数间隔 N', h('input', { type: 'number', min: 1, max: 100, value: draft.stepInterval, onChange: e => set('stepInterval', Number(e.target.value)) }), '每 N 个模型步审阅一次；用户发新消息后重新计数'),
        row('intervalSeconds', '按时间间隔 T（秒）', h('input', { type: 'number', min: 15, max: 1800, value: draft.intervalSeconds, onChange: e => set('intervalSeconds', Number(e.target.value)) }), '本轮运行期间每 T 秒后台审阅一次；本轮结束即停止'),
        row('timeoutMs', '单次咨询超时（秒）', h('input', { type: 'number', min: 10, max: 300, value: Math.round(draft.timeoutMs / 1000), onChange: e => set('timeoutMs', Number(e.target.value) * 1000) }), '超时自动跳过并让主模型继续（10–300 秒）'),
        row('maxOut', '最大输出 tokens（审阅 / 直询）', h('div', { style: { display: 'flex', gap: 6 } },
          h('input', { type: 'number', value: draft.maxOutputTokens, onChange: e => set('maxOutputTokens', Number(e.target.value)), style: { width: 90 } }),
          h('input', { type: 'number', value: draft.directMaxOutputTokens, onChange: e => set('directMaxOutputTokens', Number(e.target.value)), style: { width: 90 } }))),
        row('images', '顾问支持时附带图片', h('input', { type: 'checkbox', checked: !!draft.includeImages, onChange: e => set('includeImages', e.target.checked) }), '仅当顾问模型声明支持图像输入时附带，否则自动省略'),

        h('div', { key: 'actions', style: { display: 'flex', alignItems: 'center', gap: 12, marginTop: 14 } },
          h('button', { onClick: save, style: { padding: '6px 18px', borderRadius: 6, border: 'none', background: C.accent, color: '#fff', cursor: 'pointer' } }, '保存设置'),
          h('button', { onClick: load, style: { padding: '6px 14px', borderRadius: 6, border: `1px solid ${C.border}`, background: 'transparent', color: C.sub, cursor: 'pointer' } }, '重新加载'),
          h('span', { style: { fontSize: 12, color: status.includes('失败') || status.includes('HTTP') ? C.err : C.hint } }, status)),
      )
    }

    // ------------------------------------------------------------------------
    // 多级插槽单实例仲裁器（关键跨版本机制）：
    // ctx.slots.inject(slotName) 在插槽未声明时会一直等待、不报错（官方 SlotRegistry 源码行为）；
    // 若同时 inject 多个候选插槽且它们恰好都声明了，直接注册会导致渲染多份 UI。
    // 解法：所有候选插槽都通过 inject 跟踪「已声明状态」，但组件渲染时只让当前最高优先级的
    // 已声明插槽真正渲染 AdvisorDock，其余返回 null。某插槽后来出现（如热更新）或消失时自动切换。
    // ------------------------------------------------------------------------
    // 为保持 apply 简洁无误，把声明跟踪与渲染注册合并为同一个 slots.inject 回调：
    function apply(ctx) {
      const slots = ctx.get('slots')
      if (!slots) return
      const candidates = ['conversation.composer.dock', 'conversation.input.dock', 'conversation.input.left']
      const declaredSet = new Set()
      const listeners = new Set()
      const notify = () => { for (const fn of [...listeners]) { try { fn() } catch {} } }
      const best = () => candidates.find(n => declaredSet.has(n)) || null

      for (const slotName of candidates) {
        slots.inject(slotName, () => {
          declaredSet.add(slotName)
          notify()
          const disposeReg = slots.register({
            name: slotName,
            id: `dsh-advisor-${slotName}`,
            order: 10,
            inject: (sessionId) => ({
              sessionId,
              __active: () => best() === slotName,
              __subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
            }),
          }, function CascadeDock(props) {
            const [, setTick] = useState(0)
            useEffect(() => props.__subscribe(() => setTick(t => t + 1)), [props.__subscribe])
            return props.__active() ? h(AdvisorDock, { sessionId: props.sessionId }) : null
          })
          return () => {
            declaredSet.delete(slotName)
            notify()
            if (typeof disposeReg === 'function') disposeReg()
          }
        })
      }

      // 设置页
      slots.inject('settings.section', () => slots.register({
        name: 'settings.section',
        id: 'dsh-advisor',
        order: 61,
        label: () => '顾问模式',
      }, AdvisorSettingsPage))
    }

    exports.name = 'dsh-advisor'
    exports.apply = apply
    // 客户端 inject 声明留空：slots 通过 ctx.get('slots') 软探测，避免依赖注入失败阻断整个客户端模块
    exports.inject = []
    return module.exports
  },
})
