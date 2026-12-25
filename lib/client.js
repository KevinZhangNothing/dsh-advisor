/* DSH Advisor Web client — React is the only runtime dependency. */
window.__ModuleLoader__.load({
  id: 'dsh-advisor',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef, useMemo } = React

    const API = '/dsh-advisor/api'
    const EVENTS = '/dsh-advisor/api/events'

    // Theme-aware palette. Fallbacks keep a readable light theme on older DSH builds.
    const C = {
      border: 'var(--dsw-alias-border-l2, rgba(127,127,127,0.22))',
      borderStrong: 'var(--dsw-alias-border-l3, rgba(127,127,127,0.35))',
      bg: 'var(--dsw-alias-bg-layer-1, #ffffff)',
      soft: 'var(--dsw-alias-interactive-bg-hover, rgba(31,111,235,0.08))',
      text: 'var(--dsw-alias-label-primary, #1c2330)',
      sub: 'var(--dsw-alias-label-secondary, #4a5567)',
      hint: 'var(--dsw-alias-label-tertiary, #7a8699)',
      // DSH's brand-primary is a FOREGROUND token (near-black in light, near-white
      // in dark). Using it as a filled background with white text is invisible in
      // dark mode. Filled controls must use the button-primary pair below.
      accent: 'var(--dsw-alias-brand-primary, #1c2330)',
      accentBlue: 'var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6)',
      primaryFill: 'var(--dsw-alias-button-primary-fill, #1c2330)',
      onPrimary: 'var(--dsw-alias-label-primary-foreground, #ffffff)',
      warn: 'var(--dsw-alias-state-warn-primary, #b45309)',
      err: 'var(--dsw-alias-state-error-primary, #dc2626)',
      ok: 'var(--dsw-alias-state-success-primary, #15803d)',
      shadow: '0 18px 50px rgba(15,23,42,0.22)',
    }

    const CSS = [
      '.dsa-btn{cursor:pointer;transition:border-color .12s ease, background .12s ease}',
      '.dsa-btn:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary-new-colorprimary-new-color,#4176e6)}',
      '.dsa-btn.dsa-primary{background:var(--dsw-alias-button-primary-fill,#1c2330);border-color:var(--dsw-alias-button-primary-fill,#1c2330);color:var(--dsw-alias-label-primary-foreground,#ffffff)}',
      '.dsa-btn.dsa-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,#3a4252);border-color:var(--dsw-alias-button-primary-hover,#3a4252)}',
      '.dsa-btn:disabled{opacity:.5;cursor:default}',
      '.dsa-pill{transition:border-color .12s ease, background .12s ease}',
      '.dsa-pill:hover{border-color:var(--dsw-alias-brand-primary-new-colorprimary-new-color,#4176e6)}',
      '.dsa-row:hover{background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.10))}',
      '.dsa-scope button:focus-visible,.dsa-scope input:focus-visible,.dsa-scope select:focus-visible,.dsa-scope textarea:focus-visible{outline:2px solid var(--dsw-alias-brand-primary-new-colorprimary-new-color,#4176e6);outline-offset:2px}',
      '.dsa-scroll::-webkit-scrollbar{width:8px;height:8px}',
      '.dsa-scroll::-webkit-scrollbar-thumb{background:rgba(127,127,127,.28);border-radius:8px}',
      '.dsa-scroll{scrollbar-width:thin}',
      '@keyframes dsaPulse{0%,100%{opacity:.35}50%{opacity:1}}',
      '.dsa-pulse{animation:dsaPulse 1.4s ease-in-out infinite}',
      '.dsa-textarea{font-family:inherit}',
    ].join(' ')

    const ui = {
      btn: { display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 10px', borderRadius: 8, border: '1px solid ' + C.border, background: 'transparent', color: C.text, fontSize: 12.5, lineHeight: '18px', cursor: 'pointer' },
      primary: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, padding: '5px 11px', borderRadius: 8, border: '1px solid ' + C.primaryFill, background: C.primaryFill, color: C.onPrimary, fontSize: 12.5, fontWeight: 600, lineHeight: '18px', cursor: 'pointer' },
      small: { padding: '3px 8px', borderRadius: 7, border: '1px solid ' + C.border, background: 'transparent', color: C.sub, fontSize: 11.5, lineHeight: '17px', cursor: 'pointer' },
      link: { border: 'none', background: 'transparent', color: C.accent, cursor: 'pointer', fontSize: 11.5, padding: 0, textDecoration: 'underline' },
      input: { boxSizing: 'border-box', width: '100%', padding: '7px 9px', borderRadius: 8, border: '1px solid ' + C.border, background: C.bg, color: C.text, fontSize: 12.5, lineHeight: '18px', fontFamily: 'inherit' },
      label: { fontSize: 12.5, fontWeight: 500, color: C.text },
      hint: { fontSize: 11.5, lineHeight: '17px', color: C.hint, margin: 0 },
      sub: { fontSize: 11.5, lineHeight: '17px', color: C.sub, margin: 0 },
      warnBox: { border: '1px solid ' + C.warn, background: 'rgba(180,83,9,0.08)', color: C.warn, borderRadius: 8, padding: '7px 9px', fontSize: 12, lineHeight: '18px' },
      errBox: { border: '1px solid ' + C.err, background: 'rgba(220,38,38,0.07)', color: C.err, borderRadius: 8, padding: '7px 9px', fontSize: 12, lineHeight: '18px' },
      okBox: { border: '1px solid ' + C.border, background: C.soft, color: C.sub, borderRadius: 8, padding: '6px 9px', fontSize: 12, lineHeight: '18px' },
      chip: { display: 'inline-flex', alignItems: 'center', gap: 3, padding: '0 5px', height: 17, borderRadius: 5, border: '1px solid ' + C.border, color: C.sub, fontSize: 10, lineHeight: '15px', whiteSpace: 'nowrap' },
      divider: { height: 1, background: C.border, border: 'none', margin: '10px 0' },
      sectionTitle: { margin: 0, fontSize: 12.5, fontWeight: 600, color: C.text },
    }

    // ------------------------------------------------------------------ network

    async function apiGet(action, params) {
      const query = new URLSearchParams({ action })
      for (const [key, value] of Object.entries(params || {})) if (value !== undefined && value !== null) query.set(key, String(value))
      const response = await fetch(API + '?' + query.toString(), { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || ('HTTP ' + response.status))
      return data
    }

    async function apiPost(action, body) {
      const response = await fetch(API + '?action=' + encodeURIComponent(action), {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-DSH-Advisor': '1', Accept: 'application/json' },
        body: JSON.stringify(body || {}),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || ('HTTP ' + response.status))
      return data
    }

    function useEnvelope(sessionId) {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(true)
      // A response may only land if no newer request was issued and the session has
      // not changed since it was sent (switching sessions cannot mix two states).
      const generation = useRef(0)
      const ticketCounter = useRef(0)
      const refresh = useCallback(async () => {
        const gen = generation.current
        const ticket = ++ticketCounter.current
        try {
          const next = await apiGet('state', sessionId ? { sessionId } : {})
          if (generation.current === gen && ticketCounter.current === ticket) { setData(next); setError('') }
        } catch (e) {
          if (generation.current === gen && ticketCounter.current === ticket) setError(String((e && e.message) || e))
        } finally {
          if (generation.current === gen && ticketCounter.current === ticket) setLoading(false)
        }
      }, [sessionId])
      useEffect(() => {
        generation.current += 1
        setData(null); setError(''); setLoading(true)
        void refresh()
        let source
        try {
          source = new EventSource(EVENTS)
          source.addEventListener('update', () => { if (document.visibilityState !== 'hidden') void refresh() })
        } catch (e) { source = null }
        const poll = setInterval(() => { if (document.visibilityState !== 'hidden') void refresh() }, 15000)
        return () => { generation.current += 1; clearInterval(poll); if (source) source.close() }
      }, [refresh])
      return { data, error, loading, refresh, setData }
    }

    function useCatalog(active) {
      const [state, setState] = useState({ data: null, loading: false, error: '' })
      const inFlight = useRef(false)
      const alive = useRef(true)
      useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
      const load = useCallback(async (force) => {
        if (inFlight.current) return
        inFlight.current = true
        if (alive.current) setState((prev) => ({ ...prev, loading: true, error: '' }))
        try {
          const data = await apiGet('catalog', force ? { refresh: '1' } : {})
          if (alive.current) setState({ data, loading: false, error: '' })
        } catch (e) {
          if (alive.current) setState((prev) => ({ ...prev, loading: false, error: String((e && e.message) || e) }))
        } finally { inFlight.current = false }
      }, [])
      useEffect(() => { if (active) void load(false) }, [active, load])
      return { ...state, reload: () => load(true) }
    }

    // ------------------------------------------------------------------ helpers

    const MODE_NAMES = { auto: '按需', step: '按步数', time: '按时间', led: '首席顾问主导' }
    const TRIGGER_NAMES = { auto: '按需', step: '按步数', time: '按时间', direct: '直询', handoff: '交接' }

    function fmtTokens(value) {
      const n = Number(value) || 0
      if (n < 1000) return String(n)
      if (n < 1000000) return (n / 1000).toFixed(n < 10000 ? 1 : 0) + 'k'
      return (n / 1000000).toFixed(1) + 'M'
    }

    function shortTime(value) {
      if (!value) return ''
      const diff = Math.max(0, Date.now() - value)
      if (diff < 60000) return '刚刚'
      if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前'
      if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前'
      const date = new Date(value)
      return (date.getMonth() + 1) + '/' + date.getDate() + ' ' + String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
    }

    function findModel(catalog, provider, model) {
      const groups = (catalog && catalog.groups) || []
      for (const group of groups) {
        for (const item of (group.models || [])) {
          if (item.provider === provider && item.model === model) return item
        }
      }
      return null
    }

    function modelShortName(data, catalog) {
      const session = data && data.session
      if (!session) return '跟随主模型'
      if (session.modelSource !== 'explicit') {
        return data.mainModel && data.mainModel.model ? '跟随 ' + data.mainModel.model : '跟随主模型'
      }
      const found = findModel(catalog, session.provider, session.model)
      return (found && found.modelName) || session.model || '未选择'
    }

    function availabilityWarning(data, catalog) {
      const session = data && data.session
      if (!session) return ''
      const attempt = session.lastAttempt
      if (session.modelSource === 'explicit') {
        if (!session.provider || !session.model) return '尚未选择顾问模型，请先在上方选择。'
        if (catalog && Array.isArray(catalog.groups)) {
          const found = findModel(catalog, session.provider, session.model)
          if (!found) return '所选顾问模型当前不可用（未配置凭证或已下线），请重新选择。'
          if (session.reasoningEffort && Array.isArray(found.reasoningEfforts) && found.reasoningEfforts.length > 0 && !found.reasoningEfforts.includes(session.reasoningEffort)) {
            return '该顾问模型不支持已选的推理强度，咨询将改用模型默认档位。'
          }
        }
      }
      if (session.enabled && session.intervention === 'led' && data.agent && !data.agent.ledActive) {
        return (attempt && attempt.message) || '主模型切换尚未完成；请在会话运行后重试。'
      }
      if (data.agent && data.agent.pendingRestore && !data.agent.ledActive) {
        return (attempt && attempt.message) || '原执行模型尚未恢复，请点击「切回原模型」重试。'
      }
      if (attempt && attempt.status === 'unavailable' && attempt.message) return attempt.message
      return ''
    }

    function copyText(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text)
      return new Promise((resolve, reject) => {
        let area = null
        try {
          area = document.createElement('textarea')
          area.value = text
          area.style.position = 'fixed'
          area.style.opacity = '0'
          document.body.appendChild(area)
          area.select()
          const ok = document.execCommand('copy')
          document.body.removeChild(area); area = null
          if (ok) resolve(); else reject(new Error('copy failed'))
        } catch (e) { reject(e) } finally { if (area && area.parentNode) area.parentNode.removeChild(area) }
      })
    }

    class SafeBoundary extends React.Component {
      constructor(props) { super(props); this.state = { error: null } }
      static getDerivedStateFromError(error) { return { error } }
      render() {
        if (this.state.error) {
          return h('div', { style: { fontSize: 12, color: C.err, padding: '4px 0' } }, '顾问界面出错：' + String((this.state.error && this.state.error.message) || this.state.error))
        }
        return this.props.children
      }
    }

    // ------------------------------------------------------------------ model picker

    function badgesFor(item) {
      const out = []
      if (item.reasoningEfforts && item.reasoningEfforts.length > 0) out.push('推理')
      if (item.image === true) out.push('视觉')
      if (item.source === 'config' || item.source === 'settings-config') out.push('配置')
      if (Number.isFinite(item.contextWindow)) out.push(Math.round(item.contextWindow / 1000) + 'k')
      if (item.metaIncomplete) out.push('元数据待补全')
      return out
    }

    function ModelPicker({ data, catalogState, patch, busy }) {
      const [search, setSearch] = useState('')
      const session = data.session
      const catalog = catalogState.data
      const query = search.trim().toLowerCase()
      const selectedFollow = session.modelSource !== 'explicit'
      const ledMode = session.intervention === 'led' && session.enabled

      const groups = useMemo(() => {
        const raw = (catalog && catalog.groups) || []
        const out = []
        for (const group of raw) {
          const providerMatch = !query || String(group.name || '').toLowerCase().includes(query) || String(group.id || '').toLowerCase().includes(query)
          const models = (group.models || []).filter((item) => providerMatch || String(item.model).toLowerCase().includes(query) || String(item.modelName || '').toLowerCase().includes(query))
          if (models.length > 0 || group.error) out.push({ ...group, models })
        }
        return out
      }, [catalog, query])

      const choose = (provider, model, effort) => {
        const selected = session.modelSource === 'explicit' && session.provider === provider && session.model === model
        const currentEffort = selected ? (session.reasoningEffort || null) : null
        const nextEffort = effort !== undefined ? (effort || null) : currentEffort
        return patch({ enabled: true, modelSource: 'explicit', provider, model, reasoningEffort: nextEffort })
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
        h('input', {
          key: 'search', type: 'search', value: search, onChange: (e) => setSearch(e.target.value),
          placeholder: '搜索 Provider 或模型…', 'aria-label': '搜索顾问模型', style: { ...ui.input, fontSize: 12 },
        }),
        ledMode ? h('div', { key: 'ledhint', style: ui.okBox }, '首席顾问主导中：主模型正使用上方所选模型。切换顾问模型会同时切换主模型；原模型已保存用于一键切回。') : null,
        h('div', { key: 'list', className: 'dsa-scroll', style: { maxHeight: 236, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2, paddingRight: 2 } }, [
          h('div', { key: 'follow', style: { display: 'flex', flexDirection: 'column', marginBottom: 4 } }, [
            h('button', {
              key: 'followbtn', type: 'button', disabled: busy || ledMode, className: 'dsa-row dsa-btn',
              title: ledMode ? '首席顾问主导需要选择一个明确的顾问模型，不能用「跟随主模型」。请先切换介入方式或选择具体模型。' : '每次咨询时读取当前会话主模型',
              onClick: () => patch({ enabled: true, modelSource: 'follow-main' }),
              style: {
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%', textAlign: 'left',
                border: '1px solid ' + (selectedFollow ? C.accentBlue : C.border), background: selectedFollow ? C.soft : 'transparent', color: C.text,
                borderRadius: 8, padding: '7px 9px', cursor: ledMode ? 'not-allowed' : 'pointer', opacity: ledMode ? 0.55 : 1, fontSize: 12.5,
              },
            }, [
              h('span', { key: 'name', style: { fontWeight: 600 } }, (selectedFollow ? '✓ ' : '') + '跟随当前主模型'),
              h('span', { key: 'desc', style: { fontSize: 10.5, color: C.hint } }, data.mainModel && data.mainModel.model ? '当前 ' + data.mainModel.model : '咨询时读取'),
            ]),
          ]),
          catalogState.loading && !catalog ? h('div', { key: 'loading', style: { ...ui.hint, padding: '10px 4px' } }, '正在读取可用模型…') : null,
          catalogState.error ? h('div', { key: 'caterror', style: { ...ui.errBox, margin: '4px 0' } }, '模型目录读取失败：' + catalogState.error + ' ') : null,
          catalogState.error ? h('button', { key: 'retry', type: 'button', style: { ...ui.small, alignSelf: 'flex-start' }, onClick: catalogState.reload }, '重试') : null,
          groups.length === 0 && catalog && !catalogState.loading ? h('div', { key: 'empty', style: { ...ui.hint, padding: '8px 4px' } }, '没有找到可用的已配置模型。请先在 设置 → 模型 中添加 Provider 并填写 API Key。') : null,
          ...groups.map((group) => h('div', { key: 'g:' + group.id, style: { marginBottom: 2 } }, [
            h('div', { key: 'gh', style: { display: 'flex', alignItems: 'baseline', gap: 6, padding: '6px 4px 2px', fontSize: 10.5, fontWeight: 600, color: C.sub, letterSpacing: '.02em' } }, [
              h('span', { key: 'n' }, group.name || group.id),
              h('span', { key: 'id', style: { fontWeight: 400, color: C.hint } }, group.id),
            ]),
            (group.error && (!group.models || group.models.length === 0))
              ? h('div', { key: 'ge', style: { fontSize: 11, color: C.warn, padding: '2px 6px 6px' } }, '模型列表拉取失败：' + String(group.error).slice(0, 140))
              : null,
            group.error && group.models && group.models.length > 0
              ? h('div', { key: 'gp', style: { fontSize: 10.5, color: C.warn, padding: '0 6px 4px' } }, '模型目录部分失败：' + String(group.error).slice(0, 120))
              : null,
            ...(group.models || []).map((item) => {
              const selected = session.modelSource === 'explicit' && session.provider === item.provider && session.model === item.model
              const efforts = item.reasoningEfforts || []
              return h('div', { key: item.provider + ':' + item.model, style: { display: 'flex', alignItems: 'center', gap: 4, borderRadius: 8, background: selected ? C.soft : 'transparent' } }, [
                h('button', {
                  key: 'pick', type: 'button', className: 'dsa-row dsa-btn', disabled: busy,
                  onClick: () => choose(item.provider, item.model),
                  title: item.description || (item.provider + '/' + item.model),
                  style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1, padding: '5px 6px', background: 'transparent', border: '1px solid transparent', borderRadius: 8, color: C.text, textAlign: 'left', cursor: 'pointer' },
                }, [
                  h('span', { key: 'top', style: { display: 'flex', alignItems: 'center', gap: 5, maxWidth: '100%', minWidth: 0 } }, [
                    h('span', { key: 'name', style: { fontSize: 12.5, fontWeight: selected ? 600 : 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, (selected ? '✓ ' : '') + (item.modelName || item.model)),
                    ...badgesFor(item).map((badge) => h('span', { key: 'b:' + badge, style: ui.chip }, badge)),
                  ]),
                  h('span', { key: 'id', style: { fontSize: 10.5, color: C.hint, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' } }, item.model === item.modelName ? item.provider : item.provider + ' / ' + item.model),
                ]),
                efforts.length > 0 ? h('select', {
                  key: 'effort', title: '推理强度', 'aria-label': '模型 ' + item.model + ' 的推理强度', disabled: busy,
                  value: selected ? (session.reasoningEffort || '') : '',
                  onChange: (e) => choose(item.provider, item.model, e.target.value),
                  style: { ...ui.input, width: 86, flex: '0 0 auto', fontSize: 10.5, padding: '3px 4px', color: C.sub, cursor: 'pointer' },
                }, [
                  h('option', { key: 'default', value: '' }, '默认强度'),
                  ...efforts.map((effort) => h('option', { key: effort, value: effort }, String(effort))),
                ]) : null,
              ])
            }),
          ])),
        ]),
        h('div', { key: 'footer', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 2 } }, [
          h('span', { key: 'hint', style: { ...ui.hint, flex: 1 } }, catalog && catalog.fetchedAt ? '可用模型 ' + groups.reduce((n, g) => n + (g.models || []).length, 0) + ' 个 · ' + shortTime(catalog.fetchedAt) + '更新' : '只列出已配置凭证的可用模型'),
          h('button', { key: 'refresh', type: 'button', style: { ...ui.small, opacity: catalogState.loading ? 0.5 : 1 }, disabled: catalogState.loading, onClick: catalogState.reload }, catalogState.loading ? '刷新中…' : '刷新模型'),
        ]),
      ])
    }

    // ------------------------------------------------------------------ advice card

    function AdviceCard({ data, busy, runAction, notify }) {
      const [expanded, setExpanded] = useState(false)
      const [copied, setCopied] = useState(false)
      const session = data.session
      const review = session && session.lastReview
      const ask = session && session.lastAsk
      const advice = (() => {
        if (review && ask) return (Number(ask.time) || 0) >= (Number(review.time) || 0) ? { ...ask, isAsk: true } : { ...review, isAsk: false }
        if (review) return { ...review, isAsk: false }
        if (ask) return { ...ask, isAsk: true }
        return null
      })()
      useEffect(() => { setExpanded(false); setCopied(false) }, [advice && advice.id])
      if (!advice) return h('div', { style: { ...ui.hint, padding: '4px 0' } }, '还没有顾问建议。开启后，顾问会在关键节点给出独立意见。')
      const stale = advice.stale === true
      const delivered = advice.delivered === true
      const statusText = advice.isAsk
        ? (advice.status === 'ok' ? '直接回答' : String(advice.status || '完成'))
        : stale ? '已过期 · 未注入（本轮已结束）' : delivered ? '已交给主模型' : '未注入主对话（本轮已结束）'
      const statusColor = stale ? C.warn : (advice.isAsk ? C.accentBlue : delivered ? C.ok : C.sub)
      const led = session.enabled && session.intervention === 'led'
      // pendingRestore is also true while led is ACTIVE (the original model is saved).
      // Only when led is not active does it mean an interrupted restore needs retrying.
      const pendingRestore = !!(data.agent && data.agent.pendingRestore && !data.agent.ledActive)
      return h('div', { style: { border: '1px solid ' + C.border, borderRadius: 10, padding: '8px 10px', background: 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.04))' } }, [
        h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, [
          h('span', { key: 't', style: { fontSize: 12, fontWeight: 600 } }, '最近建议'),
          h('span', { key: 'm', title: advice.provider ? advice.provider + '/' + advice.model : '', style: { fontSize: 11, color: C.sub, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, advice.modelLabel || '顾问'),
          h('span', { key: 'time', style: { fontSize: 10.5, color: C.hint } }, shortTime(advice.time)),
          h('span', { key: 'src', style: { ...ui.chip, color: C.sub } }, TRIGGER_NAMES[advice.trigger] || advice.trigger || '审阅'),
          h('span', { key: 'st', style: { ...ui.chip, color: statusColor, borderColor: statusColor } }, statusText),
          advice.truncated ? h('span', { key: 'tr', style: { ...ui.chip, color: C.warn } }, '已截断') : null,
          h('button', { key: 'toggle', type: 'button', style: { ...ui.link, marginLeft: 'auto' }, onClick: () => setExpanded(!expanded) }, expanded ? '收起' : '展开全文'),
        ]),
        h('div', {
          key: 'body',
          onClick: () => { if (!expanded) setExpanded(true) },
          style: {
            marginTop: 5, fontSize: 12.5, lineHeight: '19px', color: C.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            maxHeight: expanded ? 250 : 40, overflowY: expanded ? 'auto' : 'hidden', cursor: expanded ? 'text' : 'pointer',
          },
        }, advice.text),
        h('div', { key: 'actions', style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 7, marginTop: 7 } }, [
          h('button', {
            key: 'copy', type: 'button', className: 'dsa-btn', style: ui.btn, disabled: busy,
            onClick: () => { void copyText(advice.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600) }).catch(() => notify('复制失败，请手动选中文本复制')) },
          }, copied ? '已复制' : '复制'),
          led
            ? h('button', { key: 'handoff', type: 'button', className: 'dsa-btn dsa-primary', style: ui.primary, disabled: busy || pendingRestore, onClick: () => { void runAction('handoff', { ask: advice.isAsk, adviceId: advice.id }) } }, '按此建议执行（切回原模型）')
            : h('button', { key: 'apply', type: 'button', className: 'dsa-btn dsa-primary', style: ui.primary, disabled: busy || pendingRestore, onClick: () => { void runAction('apply', { ask: advice.isAsk, adviceId: advice.id }) } }, advice.isAsk ? '交给主模型参考' : '让主模型按此建议继续'),
          pendingRestore ? h('span', { key: 'restorehint', style: { ...ui.hint, color: C.warn } }, '原执行模型尚未恢复，请先切回原模型。') : null,
        ]),
        advice.usage && advice.usage.outputTokens ? h('div', { key: 'usage', style: { ...ui.hint, marginTop: 5 } }, '本条建议：输入 ' + fmtTokens(advice.usage.inputTokens) + ' / 输出 ' + fmtTokens(advice.usage.outputTokens) + ' tokens（独立记账）') : null,
      ])
    }

    // ------------------------------------------------------------------ dock

    function DockInner({ sessionId }) {
      const env = useEnvelope(sessionId)
      const [open, setOpen] = useState(false)
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const [notice, setNotice] = useState('')
      const [askText, setAskText] = useState('')
      const [asking, setAsking] = useState(false)
      const [askError, setAskError] = useState('')
      const [stepsDraft, setStepsDraft] = useState('')
      const [secondsDraft, setSecondsDraft] = useState('')
      const dialogRef = useRef(null)
      const pillRef = useRef(null)
      const previousFocus = useRef(null)
      const catalogState = useCatalog(open)
      const data = env.data
      const session = data && data.session
      const enabled = !!(session && session.enabled)
      const led = !!(session && session.enabled && session.intervention === 'led' && data.agent && data.agent.ledActive)
      const mode = (session && session.intervention) || 'auto'
      const catalog = catalogState.data
      const warning = availabilityWarning(data, catalog)

      useEffect(() => {
        if (!session) return
        setStepsDraft(String(session.stepInterval))
        setSecondsDraft(String(session.intervalSeconds))
      }, [session && session.stepInterval, session && session.intervalSeconds])

      useEffect(() => {
        if (!open) return undefined
        previousFocus.current = document.activeElement
        const node = dialogRef.current
        const focusables = () => node
          ? [...node.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
          : []
        const first = focusables()[0]
        if (first) first.focus(); else if (node) node.focus()
        const onKey = (event) => {
          if (event.key === 'Escape') { event.preventDefault(); setOpen(false); return }
          if (event.key !== 'Tab') return
          const items = focusables()
          if (items.length === 0 || !node) return
          const firstItem = items[0]
          const lastItem = items[items.length - 1]
          const active = document.activeElement
          if (event.shiftKey && (active === firstItem || !node.contains(active))) { event.preventDefault(); lastItem.focus() }
          else if (!event.shiftKey && (active === lastItem || !node.contains(active))) { event.preventDefault(); firstItem.focus() }
        }
        window.addEventListener('keydown', onKey)
        return () => {
          window.removeEventListener('keydown', onKey)
          const prevEl = previousFocus.current
          if (prevEl && typeof prevEl.focus === 'function' && prevEl.isConnected) prevEl.focus()
        }
      }, [open])

      useEffect(() => { if (notice) { const timer = setTimeout(() => setNotice(''), 3200); return () => clearTimeout(timer) } return undefined }, [notice])
      useEffect(() => { if (err) { const timer = setTimeout(() => setErr(''), 6000); return () => clearTimeout(timer) } return undefined }, [err])

      const patch = useCallback(async (p) => {
        setBusy(true); setErr('')
        try {
          const next = await apiPost('session', { sessionId, patch: p })
          env.setData(next)
          return next
        } catch (e) { setErr(String((e && e.message) || e)) }
        finally { setBusy(false) }
        return null
      }, [sessionId, env])

      const runAction = useCallback(async (action, extra) => {
        setBusy(true); setErr(''); setNotice('')
        try {
          const next = await apiPost(action, { sessionId, ...(extra || {}) })
          env.setData(next)
          if (action === 'apply') setNotice('已交给主模型；它会结合原始需求继续推进。')
          else if (action === 'handoff') setNotice('已切回原执行模型并交接方案。')
          else if (action === 'restore-model') setNotice('已切回原执行模型。')
          else if (action === 'cancel') setNotice('已请求取消当前顾问咨询。')
        } catch (e) {
          setErr(String((e && e.message) || e))
          // A failed restore still changed server state (mode switched, attempt recorded).
          void env.refresh()
        }
        finally { setBusy(false) }
      }, [sessionId, env])

      const ask = useCallback(async () => {
        const question = askText.trim()
        if (!question || asking) return
        setAsking(true); setAskError('')
        try {
          const next = await apiPost('ask', { sessionId, question })
          env.setData(next)
          const result = next.result
          if (result && result.status === 'ok') setAskText('')
          else setAskError((result && (result.message || result.text)) || '顾问暂时不可用')
        } catch (e) { setAskError(String((e && e.message) || e)) }
        finally { setAsking(false) }
      }, [askText, asking, sessionId, env])

      const commitSteps = async () => {
        const value = Number(stepsDraft)
        if (!Number.isInteger(value) || value < 1 || value > 100) { setStepsDraft(String(session.stepInterval)); setErr('按步间隔必须是 1–100 的整数'); return }
        if (value !== session.stepInterval) await patch({ stepInterval: value })
      }
      const commitSeconds = async () => {
        const value = Number(secondsDraft)
        if (!Number.isInteger(value) || value < 15 || value > 1800) { setSecondsDraft(String(session.intervalSeconds)); setErr('按时间间隔必须是 15–1800 秒的整数'); return }
        if (value !== session.intervalSeconds) await patch({ intervalSeconds: value })
      }

      if (env.loading && !data) return h('div', { style: { fontSize: 11.5, color: C.hint, padding: '4px 0' } }, '正在读取顾问设置…')
      if (!data || !session) return err ? h('div', { style: { fontSize: 11.5, color: C.err, padding: '4px 0' } }, '顾问不可用：' + err) : null

      const onPillClick = () => {
        if (!enabled) {
          setOpen(true)
          const p = { enabled: true }
          if (session.intervention === 'led' && session.modelSource !== 'explicit') p.intervention = 'auto'
          void patch(p)
        } else setOpen(true)
      }

      const modelText = modelShortName(data, catalog)
      const pillEnabled = enabled
      // The label follows the selected mode even before the agent is live (a brand-new
      // session has no agent yet, so ledActive can still be false on its first render).
      const pillText = !enabled ? '顾问已关' : mode === 'led' ? '首席顾问主导' : mode === 'step' ? '顾问 · 每 ' + session.stepInterval + ' 步' : mode === 'time' ? '顾问 · 每 ' + session.intervalSeconds + 's' : '顾问 · 按需'
      const usage = data.usage || {}
      const runtime = data.runtime || {}
      const reviews = runtime.reviewsThisTurn || 0

      const modal = open ? h('div', {
        key: 'backdrop', role: 'presentation',
        onMouseDown: (event) => { if (event.target === event.currentTarget) setOpen(false) },
        style: { position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(15,23,42,0.10)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', padding: '16px 12px', paddingBottom: 'clamp(20px, 10vh, 110px)', boxSizing: 'border-box' },
      }, h('div', {
        ref: dialogRef, tabIndex: -1,
        role: 'dialog', 'aria-modal': 'true', 'aria-label': '顾问模式设置', onClick: (event) => event.stopPropagation(),
        style: {
          width: 560, maxWidth: '96vw', maxHeight: '78vh', overflowY: 'auto', boxSizing: 'border-box',
          background: C.bg, color: C.text, border: '1px solid ' + C.border, borderRadius: 14, boxShadow: C.shadow, padding: '14px 16px', fontSize: 13,
        },
      }, [
        h('div', { key: 'header', style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, marginBottom: 8 } }, [
          h('div', { key: 'titlewrap' }, [
            h('div', { key: 'title', style: { fontSize: 15, fontWeight: 700 } }, '🎓 顾问模式'),
            h('div', { key: 'sub', style: { ...ui.hint, marginTop: 2 } }, '仅对当前会话生效；新会话的默认值在 设置 → 顾问模式 中修改。'),
          ]),
          h('div', { key: 'switchwrap', style: { display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 } }, [
            h('span', { key: 'st', style: { fontSize: 11.5, color: enabled ? C.accent : C.sub } }, enabled ? '已开启' : '已关闭'),
            h('button', {
              key: 'switch', type: 'button', role: 'switch', 'aria-checked': enabled, 'aria-label': '当前会话顾问模式开关', disabled: busy,
              onClick: () => {
                const p = { enabled: !enabled }
                if (!enabled && session.intervention === 'led' && session.modelSource !== 'explicit') p.intervention = 'auto'
                void patch(p)
              },
              style: { width: 38, height: 22, padding: 2, borderRadius: 22, border: '1px solid ' + (enabled ? C.primaryFill : C.border), background: enabled ? C.primaryFill : 'transparent', cursor: busy ? 'default' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: enabled ? 'flex-end' : 'flex-start', boxSizing: 'border-box' },
            }, h('span', { style: { width: 16, height: 16, borderRadius: '50%', background: enabled ? C.onPrimary : C.sub, display: 'block' } })),
            h('button', { key: 'close', type: 'button', style: { ...ui.small, padding: '2px 7px' }, 'aria-label': '关闭顾问设置', onClick: () => setOpen(false) }, '✕'),
          ]),
        ]),
        warning ? h('div', { key: 'warning', style: { ...ui.warnBox, marginBottom: 8 } }, warning) : null,
        err ? h('div', { key: 'error', style: { ...ui.errBox, marginBottom: 8 } }, err) : null,
        notice ? h('div', { key: 'notice', style: { ...ui.okBox, marginBottom: 8 } }, notice) : null,

        h('div', { key: 'models', style: { marginBottom: 4 } }, [
          h('div', { key: 'mh', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 5 } }, [
            h('h3', { key: 't', style: ui.sectionTitle }, '顾问模型'),
            h('span', { key: 'cur', style: { ...ui.hint, maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: session.provider ? session.provider + '/' + session.model : '' }, '当前：' + modelText),
          ]),
          h(ModelPicker, { key: 'picker', data, catalogState, patch, busy }),
        ]),

        h('hr', { key: 'hr1', style: ui.divider }),

        h('div', { key: 'modes' }, [
          h('h3', { key: 't', style: { ...ui.sectionTitle, marginBottom: 5 } }, '介入方式'),
          ...[
            { id: 'auto', title: '主模型按需', desc: '主模型在关键节点自行调用 advisor 工具，获取独立建议。' },
            { id: 'step', title: '按步数定期', desc: '每 N 个模型步触发一次旁路审阅；你发新消息后重新计数。' },
            { id: 'time', title: '按时间后台', desc: '本轮运行期间每满 T 秒后台审阅；不打断当前流，审完在下一步交给主模型。' },
            { id: 'led', title: '首席顾问主导', desc: '把当前会话主模型切换为所选顾问模型，先判断与建议，执行需你确认后交接。' },
          ].map((option) => {
            const active = mode === option.id && enabled
            const blocked = option.id === 'led' && session.modelSource !== 'explicit'
            return h('div', { key: option.id, style: { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '5px 6px', borderRadius: 8, background: active ? C.soft : 'transparent', opacity: blocked && !active ? 0.62 : 1 } }, [
              h('input', {
                key: 'radio', type: 'radio', name: 'dsa-mode', checked: active,
                disabled: busy || (blocked && !active),
                'aria-label': option.title,
                onChange: () => { void patch({ enabled: true, intervention: option.id }) },
                style: { marginTop: 3, accentColor: C.primaryFill },
              }),
              h('div', { key: 'text', style: { flex: 1, minWidth: 0 } }, [
                h('button', {
                  key: 'label', type: 'button', disabled: busy || (blocked && !active),
                  onClick: () => { const p = { enabled: true, intervention: option.id }; void patch(p) },
                  style: { border: 'none', background: 'transparent', padding: 0, margin: 0, color: C.text, fontSize: 12.5, fontWeight: active ? 600 : 500, cursor: blocked ? 'default' : 'pointer', textAlign: 'left' },
                }, option.title),
                h('div', { key: 'desc', style: ui.hint }, blocked ? '先在「顾问模型」中选择一个具体的顾问模型（不能跟随主模型）。' : option.desc),
                option.id === 'step' && active ? h('div', { key: 'stepctl', style: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 5 } }, [
                  h('span', { key: 'sl', style: ui.hint }, '每'),
                  h('button', { key: 'minus', type: 'button', style: ui.small, disabled: busy || session.stepInterval <= 1, onClick: () => { void patch({ stepInterval: Math.max(1, session.stepInterval - 1) }) } }, '−'),
                  h('input', {
                    key: 'steps', type: 'number', min: 1, max: 100, value: stepsDraft, 'aria-label': '按步间隔步数',
                    onChange: (e) => setStepsDraft(e.target.value), onBlur: () => { void commitSteps() },
                    onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); void commitSteps() } },
                    style: { ...ui.input, width: 60, textAlign: 'center', padding: '3px 4px' },
                  }),
                  h('button', { key: 'plus', type: 'button', style: ui.small, disabled: busy || session.stepInterval >= 100, onClick: () => { void patch({ stepInterval: Math.min(100, session.stepInterval + 1) }) } }, '+'),
                  h('span', { key: 'unit', style: ui.hint }, '步后审阅一次'),
                ]) : null,
                option.id === 'time' && active ? h('div', { key: 'timectl', style: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 5 } }, [
                  h('span', { key: 'tl', style: ui.hint }, '每'),
                  h('button', { key: 'minus', type: 'button', style: ui.small, disabled: busy || session.intervalSeconds <= 15, onClick: () => { void patch({ intervalSeconds: Math.max(15, session.intervalSeconds - 5) }) } }, '−'),
                  h('input', {
                    key: 'seconds', type: 'number', min: 15, max: 1800, value: secondsDraft, 'aria-label': '按时间间隔秒数',
                    onChange: (e) => setSecondsDraft(e.target.value), onBlur: () => { void commitSeconds() },
                    onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); void commitSeconds() } },
                    style: { ...ui.input, width: 68, textAlign: 'center', padding: '3px 4px' },
                  }),
                  h('button', { key: 'plus', type: 'button', style: ui.small, disabled: busy || session.intervalSeconds >= 1800, onClick: () => { void patch({ intervalSeconds: Math.min(1800, session.intervalSeconds + 5) }) } }, '+'),
                  h('span', { key: 'unit', style: ui.hint }, '秒后后台审阅（15–1800）'),
                ]) : null,
              ]),
            ])
          }),
          (led || (data.agent && data.agent.pendingRestore)) ? h('div', { key: 'ledctl', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 4 } }, [
            h('button', { key: 'restore', type: 'button', className: 'dsa-btn', style: ui.btn, disabled: busy, onClick: () => { void runAction('restore-model', {}) } }, '切回原模型'),
            h('span', { key: 'h', style: ui.hint }, led ? '或先向顾问确认建议，再用「按此建议执行」交接。' : '原执行模型尚未恢复：点击「切回原模型」重试。'),
          ]) : null,
        ]),

        h('hr', { key: 'hr2', style: ui.divider }),

        h('div', { key: 'ask' }, [
          h('h3', { key: 't', style: { ...ui.sectionTitle, marginBottom: 4 } }, '直接问顾问'),
          h('textarea', {
            key: 'ta', className: 'dsa-textarea', rows: 2, value: askText, disabled: asking,
            placeholder: '向独立顾问提问：这个方案哪里有问题？…（⌘/Ctrl + Enter 发送）',
            'aria-label': '向顾问提问', onChange: (e) => setAskText(e.target.value),
            onKeyDown: (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void ask() } },
            style: { ...ui.input, resize: 'vertical', minHeight: 50 },
          }),
          h('div', { key: 'row', style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' } }, [
            h('button', { key: 'askbtn', type: 'button', className: 'dsa-btn dsa-primary', style: ui.primary, disabled: asking || busy || !askText.trim(), onClick: () => { void ask() } }, asking ? '顾问思考中…' : '问顾问'),
            asking ? h('button', { key: 'cancel', type: 'button', className: 'dsa-btn', style: ui.btn, onClick: () => { void runAction('cancel', { kind: 'direct' }) } }, '取消') : null,
            h('span', { key: 'h', style: { ...ui.hint, flex: 1 } }, '不会打断当前主模型；回答显示在下方建议卡片中。'),
          ]),
          askError ? h('div', { key: 'askerr', style: { ...ui.errBox, marginTop: 6 } }, askError) : null,
        ]),


        h('div', { key: 'footer', style: { ...ui.hint, marginTop: 9, display: 'flex', flexWrap: 'wrap', gap: '2px 10px', justifyContent: 'space-between' } }, [
          h('span', { key: 'usage' }, '本轮顾问自动审阅 ' + reviews + ' 次 · 累计 ' + (usage.calls || 0) + ' 次 · 输入 ' + fmtTokens(usage.inputTokens) + ' / 输出 ' + fmtTokens(usage.outputTokens) + ' tokens'),
          h('span', { key: 'note', title: '顾问请求不挂工具、不带 purpose，也不占用主对话的用量统计' }, '独立记账 · 按各 Provider 计费'),
        ]),
      ])) : null

      const hasAdvice = !!(session.lastReview || session.lastAsk)
      return h(React.Fragment, null, [
        h('style', { key: 'css' }, CSS),
        h('div', { key: 'dock', className: 'dsa-scope', style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '2px 0 3px', fontSize: 12.5, position: 'relative', minWidth: 0 } }, [
          h('button', {
            key: 'pill', ref: pillRef, type: 'button', className: 'dsa-pill', 'aria-haspopup': 'dialog', 'aria-expanded': open,
            title: '管理当前会话的顾问模式',
            onClick: onPillClick,
            style: {
              display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999, cursor: 'pointer',
              border: '1px solid ' + (pillEnabled ? C.accentBlue : C.border), background: pillEnabled ? C.soft : 'transparent',
              color: pillEnabled ? C.text : C.sub, fontSize: 12.5, lineHeight: '18px', fontWeight: pillEnabled ? 500 : 400,
              maxWidth: '100%', minWidth: 0,
            },
          }, [
            h('span', { key: 'i', style: { fontSize: 13.5, lineHeight: '16px' }, 'aria-hidden': 'true' }, '🎓'),
            h('span', { key: 't', style: { fontWeight: 600, whiteSpace: 'nowrap' } }, pillText),
            h('span', { key: 'm', style: { color: pillEnabled ? C.sub : C.hint, maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, (pillEnabled || session.modelSource === 'explicit') ? modelText : ''),
            warning ? h('span', { key: 'w', title: warning, style: { color: C.warn } }, '●') : null,
            pillEnabled && runtime.inFlight ? h('span', { key: 'busy', className: 'dsa-pulse', style: { color: C.accent, fontSize: 11, whiteSpace: 'nowrap' } }, '· 咨询中') : null,
            h('span', { key: 'v', style: { color: C.hint, fontSize: 10.5 } }, '▾'),
          ]),
          (led || (data.agent && data.agent.pendingRestore)) ? h('button', { key: 'back', type: 'button', className: 'dsa-btn', style: ui.small, disabled: busy, onClick: () => { void runAction('restore-model', {}) } }, '切回原模型') : null,
          warning && !open ? h('span', { key: 'warn', title: warning, style: { color: C.warn, fontSize: 11.5, maxWidth: 460, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, '⚠ ' + warning) : null,
          err && !open ? h('span', { key: 'er', style: { color: C.err, fontSize: 11 } }, err) : null,
          err && open ? null : null,
        ]),
        hasAdvice ? h('div', { key: 'advice', style: { marginTop: 4, maxWidth: 760 } }, h(AdviceCard, { data, busy, runAction, notify: setNotice })) : null,
        modal,
      ])
    }

    function AdvisorDock(props) {
      const sessionId = props.advisorSessionId || props.sessionId
      if (!sessionId) return null
      return h(SafeBoundary, { key: 'safe' }, h(DockInner, { sessionId }))
    }

function Switch({ checked, onChange, label, disabled }) {
      return h('button', {
        type: 'button', role: 'switch', 'aria-checked': !!checked, 'aria-label': label, disabled,
        onClick: () => onChange(!checked),
        style: {
          width: 38, height: 22, padding: 2, borderRadius: 22, border: '1px solid ' + (checked ? C.primaryFill : C.border),
          background: checked ? C.primaryFill : 'transparent', cursor: disabled ? 'default' : 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: checked ? 'flex-end' : 'flex-start', boxSizing: 'border-box',
        },
      }, h('span', { style: { width: 16, height: 16, borderRadius: '50%', background: checked ? C.onPrimary : C.sub, display: 'block' } }))
    }

    function NumberField({ value, onChange, min, max, step, ariaLabel, disabled }) {
      const [text, setText] = useState(String(value ?? ''))
      useEffect(() => { setText(String(value ?? '')) }, [value])
      return h('input', {
        type: 'number', value: text, min, max, step: step || 1, 'aria-label': ariaLabel, disabled,
        onChange: (e) => {
          const raw = e.target.value
          setText(raw)
          if (raw === '') return
          const parsed = Number(raw)
          if (Number.isFinite(parsed)) onChange(parsed)
        },
        style: ui.input,
      })
    }

    function FieldRow({ label, hint, children }) {
      return h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '6px 16px', padding: '8px 0', borderBottom: '1px solid ' + C.border } }, [
        h('div', { key: 'label', style: { flex: '1 1 240px', minWidth: 0 } }, [
          h('div', { key: 'l', style: ui.label }, label),
          hint ? h('div', { key: 'h', style: { ...ui.hint, marginTop: 2 } }, hint) : null,
        ]),
        h('div', { key: 'control', style: { flex: '0 0 210px', maxWidth: '100%', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, children),
      ])
    }

    function SettingsCard({ title, desc, children }) {
      return h('section', { style: { border: '1px solid ' + C.border, borderRadius: 12, padding: '10px 14px 8px', background: C.bg } }, [
        h('h2', { key: 't', style: { margin: '0 0 2px', fontSize: 13.5, fontWeight: 600, color: C.text } }, title),
        desc ? h('div', { key: 'd', style: { ...ui.hint, marginBottom: 2 } }, desc) : null,
        children,
      ])
    }

    function SettingsInner() {
      const env = useEnvelope(null)
      const catalogState = useCatalog(true)
      const [draft, setDraft] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [message, setMessage] = useState('')
      const data = env.data
      const settings = data && data.settings
      const catalog = catalogState.data

      useEffect(() => {
        if (settings && draft === null) setDraft(JSON.parse(JSON.stringify(settings)))
      }, [settings, draft])

      useEffect(() => {
        if (!message) return undefined
        const timer = setTimeout(() => setMessage(''), 3500)
        return () => clearTimeout(timer)
      }, [message])

      const setField = useCallback((key, value) => {
        setDraft((prev) => (prev ? { ...prev, [key]: value } : prev))
        setMessage('')
      }, [])

      const save = async () => {
        if (!draft) return
        setBusy(true); setError(''); setMessage('')
        try {
          const next = await apiPost('settings', { values: draft })
          setDraft(JSON.parse(JSON.stringify(next.settings)))
          env.setData((prev) => (prev ? { ...prev, settings: next.settings } : prev))
          setMessage('已保存。默认值只影响新会话，已有会话的独立设置不变。')
        } catch (e) { setError(String((e && e.message) || e)) }
        finally { setBusy(false) }
      }

      const resetAll = async () => {
        if (typeof window.confirm === 'function' && !window.confirm('将所有全局默认恢复为初始值？已有会话的独立设置不会被修改。')) return
        setBusy(true); setError(''); setMessage('')
        try {
          const next = await apiPost('reset-settings', {})
          setDraft(JSON.parse(JSON.stringify(next.settings)))
          env.setData((prev) => (prev ? { ...prev, settings: next.settings } : prev))
          setMessage('已恢复初始默认值。')
        } catch (e) { setError(String((e && e.message) || e)) }
        finally { setBusy(false) }
      }

      const reload = async () => {
        setError(''); setMessage('')
        try {
          const next = await apiGet('state', {})
          env.setData(next)
          setDraft(JSON.parse(JSON.stringify(next.settings)))
          setMessage('已重新读取设置。')
        } catch (e) { setError(String((e && e.message) || e)) }
      }

      if (!draft) {
        return h('div', { style: { padding: 16, color: C.hint, fontSize: 13 } }, env.error ? '无法读取顾问设置：' + env.error : '正在读取顾问设置…')
      }

      const groups = (catalog && catalog.groups) || []
      const current = draft.defaultModel
      const currentKey = current && current.provider && current.model ? current.provider + '\u0000' + current.model : ''
      const currentModelInfo = currentKey ? findModel(catalog, current.provider, current.model) : null
      const options = []
      for (const group of groups) {
        const items = group.models || []
        if (!items.length) continue
        options.push(h('optgroup', { key: group.id, label: (group.name || group.id) }, items.map((item) => h('option', { key: item.provider + ':' + item.model, value: item.provider + '\u0000' + item.model }, (item.modelName || item.model) + (item.modelName && item.modelName !== item.model ? '  (' + item.model + ')' : '')))))
      }
      const currentListed = currentKey && findModel(catalog, current.provider, current.model)
      const efforts = (currentModelInfo && currentModelInfo.reasoningEfforts) || []

      const onDefaultModelChange = (event) => {
        const value = event.target.value
        if (!value) { setField('defaultModel', null); return }
        const index = value.indexOf('\u0000')
        const provider = value.slice(0, index)
        const model = value.slice(index + 1)
        const same = current && current.provider === provider && current.model === model
        setField('defaultModel', { provider, model, ...(same && current.reasoningEffort ? { reasoningEffort: current.reasoningEffort } : {}) })
      }

      const onDefaultEffortChange = (event) => {
        if (!current) return
        const value = event.target.value
        const next = { provider: current.provider, model: current.model }
        if (value) next.reasoningEffort = value
        setField('defaultModel', next)
      }

      const modelMissing = Boolean(current) && catalog && Array.isArray(catalog.groups) && !currentListed

      return h('div', { className: 'dsa-scope', style: { display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 780, paddingBottom: 24 } }, [
        h('div', { key: 'head', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '4px 12px' } }, [
          h('div', { key: 't' }, [
            h('div', { key: 'title', style: { fontSize: 16, fontWeight: 650, color: C.text } }, '🎓 顾问模式'),
            h('div', { key: 'sub', style: { ...ui.hint, marginTop: 3 } }, '给主模型配一位独立的顾问：关键节点审阅、按步数/时间主动审阅，或直接由顾问主导决策。'),
          ]),
          h('button', { key: 'reload', type: 'button', className: 'dsa-btn', disabled: busy, style: ui.btn, onClick: () => { void reload() } }, '重新读取'),
        ]),

        error ? h('div', { key: 'error', style: ui.errBox }, error) : null,
        message ? h('div', { key: 'message', style: ui.okBox }, message) : null,

        h('div', { key: 'note', style: { ...ui.hint, lineHeight: '19px', padding: '8px 10px', border: '1px solid ' + C.border, borderRadius: 10, background: C.soft } },
          '这里的默认值只决定「新建会话」的初始状态。已有会话在对话框下方单独保存自己的开关、模型与介入方式；修改默认值不会改动它们。'),

        h(SettingsCard, { key: 'behavior', title: '默认行为' }, [
          h(FieldRow, { key: 'enabled', label: '新会话默认开启顾问模式', hint: '关闭时，新会话需要你在对话框下方手动开启。' },
            h(Switch, { checked: !!draft.defaultEnabled, onChange: (value) => setField('defaultEnabled', value), label: '新会话默认开启顾问模式', disabled: busy })),
          h(FieldRow, {
            key: 'model', label: '默认顾问模型',
            hint: modelMissing ? '当前默认模型不在可用目录中（凭证失效或已下线）。新会话会显示警示，不会静默换成主模型。' : '只列出当前已配置凭证的可用模型；空值表示新会话「跟随当前主模型」。',
          }, [
            h('select', {
              key: 'sel', value: currentKey, 'aria-label': '默认顾问模型', disabled: busy, onChange: onDefaultModelChange,
              style: { ...ui.input, borderColor: modelMissing ? C.warn : C.border },
            }, [
              h('option', { key: 'follow', value: '' }, '跟随当前主模型（未指定）'),
              currentKey && !currentListed ? h('option', { key: 'missing', value: currentKey }, current.provider + ' / ' + current.model + '（当前，不在可用列表）') : null,
              ...options,
            ]),
            catalogState.loading && !catalog ? h('span', { key: 'loading', style: { ...ui.hint, flex: '1 1 100%' } }, '正在读取模型目录…') : null,
            catalogState.error ? h('span', { key: 'catErr', style: { ...ui.hint, flex: '1 1 100%', color: C.warn } }, '模型目录读取失败：' + catalogState.error) : null,
            catalogState.error ? h('button', { key: 'retry', type: 'button', style: { ...ui.small, flex: '0 0 auto' }, onClick: catalogState.reload }, '重试') : null,
            current && efforts.length > 0 ? h('select', {
              key: 'effort', value: draft.defaultModel && draft.defaultModel.reasoningEffort ? draft.defaultModel.reasoningEffort : '',
              'aria-label': '默认推理强度', disabled: busy, onChange: onDefaultEffortChange,
              style: { ...ui.input, marginTop: 4 },
            }, [
              h('option', { key: 'default', value: '' }, '推理强度：模型默认'),
              (draft.defaultModel && draft.defaultModel.reasoningEffort && !efforts.includes(draft.defaultModel.reasoningEffort))
                ? h('option', { key: 'unsupported', value: draft.defaultModel.reasoningEffort }, '推理强度：' + draft.defaultModel.reasoningEffort + '（当前模型不支持，咨询将用默认）')
                : null,
              ...efforts.map((effort) => h('option', { key: effort, value: effort }, '推理强度：' + effort)),
            ]) : null,
          ]),
          h(FieldRow, { key: 'mode', label: '默认介入方式', hint: '首席顾问主导（主模型切换）不设为新会话默认，需要在具体会话里明确选择。' },
            h('select', {
              value: draft.defaultIntervention, 'aria-label': '默认介入方式', disabled: busy,
              onChange: (e) => setField('defaultIntervention', e.target.value), style: ui.input,
            }, [
              h('option', { key: 'auto', value: 'auto' }, '主模型按需调用（推荐）'),
              h('option', { key: 'step', value: 'step' }, '按步数定期审阅'),
              h('option', { key: 'time', value: 'time' }, '按时间后台审阅'),
            ])),
        ]),

        h(SettingsCard, { key: 'intervals', title: '介入参数' }, [
          h(FieldRow, { key: 'step', label: '按步间隔', hint: '按步数模式每 N 个模型步审阅一次，1–100。' },
            h(NumberField, { value: draft.stepInterval, onChange: (v) => setField('stepInterval', v), min: 1, max: 100, ariaLabel: '按步间隔', disabled: busy })),
          h(FieldRow, { key: 'seconds', label: '按时间间隔（秒）', hint: '本轮运行期间每 T 秒后台审阅一次，15–1800 秒。' },
            h(NumberField, { value: draft.intervalSeconds, onChange: (v) => setField('intervalSeconds', v), min: 15, max: 1800, ariaLabel: '按时间间隔秒数', disabled: busy })),
          h(FieldRow, { key: 'timeout', label: '单次咨询超时（秒）', hint: '10–300 秒。超时自动跳过本次咨询，不阻塞主模型。' },
            h(NumberField, { value: Math.round((draft.timeoutMs || 0) / 1000), onChange: (v) => setField('timeoutMs', Math.round(v * 1000)), min: 10, max: 300, ariaLabel: '单次咨询超时秒数', disabled: busy })),
          h(FieldRow, { key: 'out', label: '审阅最大输出 tokens', hint: '达到上限时保留已生成部分并标注「已截断」。' },
            h(NumberField, { value: draft.maxOutputTokens, onChange: (v) => setField('maxOutputTokens', v), min: 128, max: 8192, ariaLabel: '审阅最大输出 tokens', disabled: busy })),
          h(FieldRow, { key: 'directOut', label: '直询最大输出 tokens', hint: '「问顾问」回答的长度上限。' },
            h(NumberField, { value: draft.directMaxOutputTokens, onChange: (v) => setField('directMaxOutputTokens', v), min: 256, max: 16384, ariaLabel: '直询最大输出 tokens', disabled: busy })),
        ]),

        h(SettingsCard, { key: 'context', title: '上下文与推理' }, [
          h(FieldRow, { key: 'budget', label: '顾问上下文预算（tokens）', hint: '0 = 按模型窗口自动取值（留出输出余量）。超出时保留首条用户需求 + 最近对话，中间省略。' },
            h(NumberField, { value: draft.contextBudgetTokens, onChange: (v) => setField('contextBudgetTokens', Math.round(v)), min: 0, max: 2000000, step: 1000, ariaLabel: '顾问上下文预算 tokens', disabled: busy })),
          h(FieldRow, { key: 'images', label: '保留图片输入', hint: '仅当顾问模型支持视觉输入时生效；否则自动替换为文字占位。' },
            h(Switch, { checked: !!draft.includeImages, onChange: (v) => setField('includeImages', v), label: '保留图片输入', disabled: busy })),
          h(FieldRow, { key: 'language', label: '输出语言', hint: '跟随用户最近一条自然语言请求（默认），或固定为中文 / English。' },
            h('select', { value: draft.language, 'aria-label': '顾问输出语言', disabled: busy, onChange: (e) => setField('language', e.target.value), style: ui.input }, [
              h('option', { key: 'follow', value: 'follow-user' }, '跟随用户语言'),
              h('option', { key: 'zh', value: 'zh' }, '简体中文'),
              h('option', { key: 'en', value: 'en' }, 'English'),
            ])),
        ]),

        h(SettingsCard, { key: 'governance', title: '治理与安全' }, [
          h(FieldRow, { key: 'max', label: '单轮自动审阅上限', hint: '防止自动模式反复调用顾问。达到上限后本轮不再自动审阅（1–50）。' },
            h(NumberField, { value: draft.maxReviewsPerTurn, onChange: (v) => setField('maxReviewsPerTurn', v), min: 1, max: 50, ariaLabel: '单轮自动审阅上限', disabled: busy })),
          h(FieldRow, { key: 'readonly', label: '首席顾问只读优先', hint: '开启时，首席顾问阶段只允许只读工具；写文件、执行命令需你确认后通过「按此建议执行」交接给原执行模型。' },
            h(Switch, { checked: !!draft.consultantReadonlyFirst, onChange: (v) => setField('consultantReadonlyFirst', v), label: '首席顾问只读优先', disabled: busy })),
          h('div', { key: 'privacy', style: { ...ui.hint, padding: '8px 0 6px', lineHeight: '19px' } },
            '设置保存在本机 ~/.dsh/advisor/（默认 settings.json 与会话级 sessions/）。不会写入 DSH 会话日志，不会上传遥测；发给顾问模型的只有当前会话的纯文本转写与最近图片（如模型支持且开启）。'),
        ]),

        h('div', { key: 'actions', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 } }, [
          h('button', { key: 'save', type: 'button', className: 'dsa-btn dsa-primary', disabled: busy, onClick: () => { void save() }, style: ui.primary }, busy ? '保存中…' : '保存默认设置'),
          h('button', { key: 'defaults', type: 'button', className: 'dsa-btn', disabled: busy, onClick: () => { void resetAll() }, style: ui.btn }, '恢复初始默认值'),
          message ? h('span', { key: 'msg', style: { ...ui.hint, color: C.ok } }, message) : null,
        ]),

        h('div', { key: 'tips', style: ui.hint }, '提示：每个会话的具体开关、模型、介入方式在对话框下方的「🎓 顾问」胶囊里设置；「直接问顾问」不打断主模型。'),
      ])
    }

    function SettingsSection(props) {
      return h(SafeBoundary, null, h(SettingsInner, props || {}))
    }

    function apply(ctx) {
      const wire = (slots) => {
        if (!slots || typeof slots.register !== 'function') return
        try {
          const dockRegister = () => slots.register({
            name: 'conversation.composer.dock', id: 'dsh-advisor', order: 12,
          }, AdvisorDock)
          if (typeof slots.inject === 'function') slots.inject('conversation.composer.dock', dockRegister)
          else dockRegister()
        } catch (e) { try { console.error('[dsh-advisor] dock registration failed', e) } catch (ignored) {} }
        try {
          const settingsRegister = () => slots.register({
            name: 'settings.section', id: 'dsh-advisor', order: 61, label: () => '顾问模式',
          }, SettingsSection)
          if (typeof slots.inject === 'function') slots.inject('settings.section', settingsRegister)
          else settingsRegister()
        } catch (e) { try { console.error('[dsh-advisor] settings registration failed', e) } catch (ignored) {} }
      }
      try {
        // exports.inject = ['slots'] makes this context wait for the slot service;
        // slots.inject(key, ...) then waits for each declaration (and re-registers
        // when a declaration is folded). The ctx.inject branch is a defensive fallback.
        const slots = ctx.get && ctx.get('slots')
        if (slots) { wire(slots); return }
        if (typeof ctx.inject === 'function') {
          ctx.inject(['slots'], (child) => { wire(child.get && child.get('slots')) })
        }
      } catch (e) { try { console.error('[dsh-advisor] client apply failed', e) } catch (ignored) {} }
    }

    exports.name = 'dsh-advisor'
    exports.apply = apply
    exports.inject = ['slots']
    exports.default = { name: 'dsh-advisor', apply }
    return module.exports
  },
})
