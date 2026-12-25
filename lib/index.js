import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { AdvisorStore } from './core/store.js'
import { ModelCatalog } from './core/catalog.js'
import { AdvisorRunner } from './consult.js'
import { AgentBinding } from './agent-control.js'
import { DEFAULTS, VERSION, AdvisorError, validateSessionPatch, invalid } from './core/state.js'
import { renderConversation, collectRecentImages } from './core/transcript.js'
import { createAdvisorMessage, ADVISOR_SOURCE } from './messages.js'
import { redact } from './core/redact.js'

export const name = 'dsh-advisor'
// No top-level inject list: Host, Web and optional services are reached through
// ctx.get / ctx.inject, so a minimal profile missing a UI or Web package still
// loads the Host half of the plugin.

const MAX_BODY = 64 * 1024
const API_PATH = '/dsh-advisor/api'
const EVENTS_PATH = '/dsh-advisor/api/events'

/** Short, bounded, secret-free diagnostic logger. Writes only warn/error unless DSH_ADVISOR_DEBUG=1. */
function makeLogger(ctx, dir) {
  const file = join(dir, 'advisor.log')
  let calls = 0
  const redactAll = (value) => {
    if (value === null || value === undefined) return value
    if (typeof value === 'string') return redact(value, 400)
    if (typeof value !== 'object') return value
    if (Array.isArray(value)) return value.slice(0, 30).map(redactAll)
    const out = {}
    for (const key of Object.keys(value).slice(0, 30)) out[key] = redactAll(value[key])
    return out
  }
  return (level, event, data = {}) => {
    const debug = process.env.DSH_ADVISOR_DEBUG === '1'
    if (!debug && level !== 'warn' && level !== 'error') return
    const safe = redactAll(data)
    let line = ''
    try { line = `${new Date().toISOString()} ${level} ${event} ${JSON.stringify(safe ?? {})}\n` } catch { line = `${new Date().toISOString()} ${level} ${event}\n` }
    try {
      // Cordis logger is printf-style: ctx.logger(name?) returns a scoped logger.
      const raw = ctx?.logger
      const scoped = typeof raw === 'function' ? raw('dsh-advisor') : raw
      const fn = scoped?.[level] ?? scoped?.info
      if (typeof fn === 'function') fn.call(scoped, '[dsh-advisor] %s %j', event, safe)
    } catch { /* logger optional */ }
    if (++calls % 20 !== 1 && level === 'warn') return
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      try {
        if (statSync(file).size > 2 * 1024 * 1024) renameSync(file, `${file}.1`)
      } catch { /* no log yet */ }
      appendFileSync(file, line.slice(0, 2000), { mode: 0o600 })
    } catch { /* diagnostics are best-effort */ }
  }
}

function sendJson(res, status, value, extraHeaders = {}) {
  if (res.headersSent) { try { res.end() } catch { /* closed */ } return }
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  })
  res.end(body)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let tooLarge = false
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        // Stop buffering but drain the stream so the 413 response can be delivered
        // through a normal HTTP exchange rather than a reset socket.
        tooLarge = true
        chunks.length = 0
        return
      }
      if (!tooLarge) chunks.push(chunk)
    })
    req.on('end', () => {
      if (tooLarge) { reject(new AdvisorError(413, '请求体过大', 'BODY_TOO_LARGE')); return }
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        const parsed = text ? JSON.parse(text) : {}
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('body must be an object')
        resolve(parsed)
      } catch { reject(invalid('请求体不是合法 JSON 对象')) }
    })
    req.on('error', (error) => reject(error))
    // A client that disconnects mid-body must not leave this promise pending forever.
    req.on('aborted', () => reject(invalid('请求体读取中断')))
    req.on('close', () => { if (!req.complete) reject(invalid('请求体读取中断')) })
  })
}

export function apply(ctx, config = {}) {
  // Bundle config seeds defaults for new installs; settings.json (user-edited) wins.
  const seed = {}
  if (config && typeof config === 'object') {
    for (const key of ['defaultEnabled', 'defaultModel', 'defaultIntervention', 'stepInterval', 'intervalSeconds', 'timeoutMs',
      'maxOutputTokens', 'directMaxOutputTokens', 'maxReviewsPerTurn', 'contextBudgetTokens', 'includeImages', 'language', 'consultantReadonlyFirst']) {
      if (config[key] !== undefined) seed[key] = config[key]
    }
  }
  const initialStore = new AdvisorStore({
    homeDir: process.env.DSH_HOME,
    now: Date.now,
    logger: () => {},
    defaults: seed,
  })
  const log = makeLogger(ctx, initialStore.dir)
  const store = initialStore
  store.setLogger(log)

  const bindings = new Map()
  let disposed = false
  let unsubStore = () => {}
  let closeRoutes = []

  const getService = (serviceName) => {
    try { return ctx.get?.(serviceName) ?? ctx[serviceName] } catch { return undefined }
  }
  const getAgents = () => getService('agents')
  const getAgent = (sessionId) => {
    try { return getAgents()?.get?.(sessionId) } catch { return undefined }
  }
  const getLlm = () => getService('llm')

  const resolveMainModel = (sessionId) => {
    const agent = getAgent(sessionId)
    if (!agent) return null
    const current = agent.model?.current?.()
    if (current?.provider && current?.model) {
      return { provider: current.provider, model: current.model, reasoningEffort: current.reasoningEffort }
    }
    const cfg = agent.session?.requestHeader?.()?.header?.config
    if (cfg?.provider && cfg?.model) return { provider: cfg.provider, model: cfg.model, reasoningEffort: cfg.reasoningEffort }
    const opts = agent.options
    if (opts?.provider && opts?.model) return { provider: opts.provider, model: opts.model, reasoningEffort: opts.reasoningEffort }
    return null
  }

  /** Explicit model ids configured for custom endpoints that cannot list models online.
   *  Reads only model ids/names from settings.describe — never provider keys or headers. */
  const getConfigModels = (providerId) => {
    try {
      const llm = getLlm()
      const settings = getService('settings')
      if (!llm || typeof llm.listConfigurableProviders !== 'function' || !settings || typeof settings.describe !== 'function') return []
      const conf = llm.listConfigurableProviders().find(c => c.provider === providerId)
      if (!conf) return []
      const desc = settings.describe({ redactSecrets: true }) ?? []
      const ns = desc.find(d => d.ns === conf.settingsNs)?.value
      let node = ns
      for (const seg of conf.settingsPath || []) node = node && typeof node === 'object' ? node[seg] : undefined
      const models = node && Array.isArray(node.models) ? node.models : []
      return models.map((item) => {
        if (typeof item === 'string') return { model: item }
        const id = item && typeof item === 'object' ? (item.id ?? item.model) : undefined
        return typeof id === 'string' && id ? { model: id, modelName: typeof item.name === 'string' ? item.name : id } : null
      }).filter(Boolean)
    } catch (error) {
      log('debug', 'config-models-read-failed', { provider: providerId, error: redact(error?.message ?? error, 160) })
      return []
    }
  }
  const catalog = new ModelCatalog({
    getLlm, logger: log, now: Date.now,
    getModelController: () => getService('modelController'),
    getConfigModels,
  })
  const runner = new AdvisorRunner({ getLlm, store, logger: log, now: Date.now, resolveMainModel })
  // Refresh the catalog when DSH reports a provider/model topology change (unknown events are harmless).
  for (const eventName of ['llm/providers-updated', 'llm/models-updated']) {
    try { ctx.on(eventName, () => { catalog.invalidate(); runner.clearCapabilities() }) } catch { /* optional event */ }
  }

  // ------------------------------------------------------------ bindings

  const bind = (agent) => {
    if (disposed || !agent?.session?.id) return undefined
    const sessionId = agent.session.id
    const existing = bindings.get(sessionId)
    if (existing && existing.agent === agent && !existing.closed) return existing
    if (existing) existing.dispose()
    const binding = new AgentBinding({
      agent, store, runner, logger: log, now: Date.now,
      onModelSelected: () => {},
    })
    bindings.set(sessionId, binding)
    void binding.reconcile().catch((error) => log('warn', 'reconcile-failed', { error: String(error?.message ?? error).slice(0, 240) }))
    return binding
  }

  const syncAgents = () => {
    try { for (const agent of getAgents()?.list?.() ?? []) bind(agent) } catch (error) {
      log('warn', 'sync-agents-failed', { error: String(error?.message ?? error).slice(0, 200) })
    }
  }

  const reconcileSession = async (sessionId) => {
    let binding = bindings.get(sessionId)
    if (!binding) {
      const agent = getAgent(sessionId)
      if (agent) binding = bind(agent)
    }
    if (binding) await binding.reconcile()
    return binding ?? null
  }

  try {
    if (typeof ctx.on === 'function') {
      ctx.on('agent/created', ({ agent } = {}) => { bind(agent) })
      ctx.on('agent/disposed', ({ agent } = {}) => {
        const sessionId = agent?.session?.id
        const binding = sessionId ? bindings.get(sessionId) : undefined
        if (binding && binding.agent === agent) { binding.dispose(); bindings.delete(sessionId) }
        if (sessionId) store.dropRuntime(sessionId)
      })
    }
  } catch (error) { log('warn', 'agent-listeners-failed', { error: String(error?.message ?? error).slice(0, 200) }) }

  // Optional agents-service readiness: bind agents that were already alive at plugin load.
  try { ctx.inject?.(['agents'], () => { syncAgents() }) } catch { /* optional */ }
  syncAgents()

  unsubStore = store.subscribe((event) => {
    try {
      if (event.type === 'session-updated') {
        void reconcileSession(event.sessionId).catch((error) => log('warn', 'reconcile-failed', { error: String(error?.message ?? error).slice(0, 200) }))
      } else if (event.type === 'global-updated') {
        for (const binding of bindings.values()) {
          void binding.reconcile().catch((error) => log('warn', 'reconcile-failed', { error: String(error?.message ?? error).slice(0, 200) }))
        }
      }
    } catch (error) { log('warn', 'store-subscriber-failed', { error: String(error?.message ?? error).slice(0, 200) }) }
  })

  // ------------------------------------------------------------ HTTP helpers

  function assertRequestAllowed(req, { write = false } = {}) {
    const site = req.headers['sec-fetch-site']
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') {
      throw new AdvisorError(403, 'cross-origin request rejected', 'CROSS_ORIGIN')
    }
    const origin = req.headers.origin
    if (typeof origin === 'string' && origin !== 'null') {
      let parsed
      try { parsed = new URL(origin) } catch { throw new AdvisorError(403, 'invalid origin', 'CROSS_ORIGIN') }
      if (parsed.host !== req.headers.host) throw new AdvisorError(403, 'cross-origin request rejected', 'CROSS_ORIGIN')
    } else if (origin === 'null' && write) throw new AdvisorError(403, 'cross-origin request rejected', 'CROSS_ORIGIN')
    if (write) {
      if (req.method !== 'POST') throw new AdvisorError(405, 'method not allowed', 'METHOD_NOT_ALLOWED')
      if (req.headers['x-dsh-advisor'] !== '1') throw new AdvisorError(403, 'missing same-origin request marker', 'CROSS_ORIGIN')
      if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) {
        throw new AdvisorError(415, 'Content-Type 必须是 application/json', 'UNSUPPORTED_MEDIA_TYPE')
      }
    }
  }

  const requireSessionId = (value) => {
    if (typeof value !== 'string' || value.length < 1 || value.length > 128 || /[\u0000-\u0020\u007f]/.test(value)) throw invalid('无效的 sessionId')
    return value
  }

  function stateEnvelope(sessionId) {
    const agent = sessionId ? getAgent(sessionId) : undefined
    // GET is read-only: peek never creates a state file for an arbitrary id.
    const state = sessionId ? store.peekSession(sessionId) : null
    const binding = sessionId ? bindings.get(sessionId) : undefined
    const main = sessionId ? resolveMainModel(sessionId) : null
    return {
      version: VERSION,
      settings: store.getSettings(),
      session: state,
      mainModel: main && main.provider && main.model
        ? { provider: main.provider, model: main.model, ...(main.reasoningEffort ? { reasoningEffort: main.reasoningEffort } : {}) }
        : null,
      runtime: sessionId ? { ...store.peekRuntime(sessionId), inFlight: runner.inflight.has(`${sessionId}:review`) || runner.inflight.has(`${sessionId}:direct`) } : null,
      agent: {
        live: !!agent,
        status: typeof agent?.status === 'string' ? agent.status : 'offline',
        ledActive: !!binding?.ledActive,
        // An original execution model is still waiting to be restored (failed exit,
        // reload, offline restore). The UI shows the restore action even when ledActive is false.
        pendingRestore: !!state?.previousMainModel,
      },
      usage: { ...runner.usageTotals },
      // The UI uses these to explain limits without hard-coding them.
      limits: {
        maxTimeoutMs: 300_000, minTimeoutMs: 10_000, minIntervalSeconds: 15, maxIntervalSeconds: 1800,
        stepInterval: [1, 100], maxReviewsPerTurn: [1, 50], contextBudgetTokens: [0, 2_000_000],
      },
    }
  }

  async function handleGet(url) {
    const action = url.searchParams.get('action') || 'state'
    if (action === 'state') {
      const rawSession = url.searchParams.get('sessionId')
      const sessionId = rawSession ? requireSessionId(rawSession) : null
      return stateEnvelope(sessionId)
    }
    if (action === 'catalog') {
      const refresh = url.searchParams.get('refresh') === '1'
      try {
        const data = await catalog.listModels({ forceRefresh: refresh })
        return { ...data, version: VERSION }
      } catch (error) {
        throw new AdvisorError(502, `无法读取模型目录：${redact(error?.message ?? error, 180)}`, 'CATALOG_FAILED')
      }
    }
    if (action === 'ping') return { ok: true, version: VERSION }
    throw new AdvisorError(400, '未知 action', 'UNKNOWN_ACTION')
  }

  async function handlePost(url, body) {
    const action = url.searchParams.get('action')
    switch (action) {
      case 'settings': {
        const values = body.values
        const saved = store.saveGlobal(values)
        return { settings: saved }
      }
      case 'reset-settings': {
        const saved = store.saveGlobal({ ...DEFAULTS })
        return { settings: saved }
      }
      case 'session': {
        const sessionId = requireSessionId(body.sessionId)
        // Validate against a non-persisting view: a rejected patch must not create a state file.
        const base = store.peekSession(sessionId)
        const next = validateSessionPatch(body.patch, base)
        if (next.enabled && next.intervention === 'led' && next.modelSource === 'explicit') {
          // Switching the live main model is only allowed after verifying the route is usable.
          const becoming = next.intervention !== base.intervention || next.provider !== base.provider
            || next.model !== base.model || next.reasoningEffort !== base.reasoningEffort || !base.enabled
          if (becoming) await catalog.inspect(next.provider, next.model)
        }
        const saved = store.updateSession(sessionId, body.patch)
        const binding = await reconcileSession(sessionId)
        return { ...stateEnvelope(sessionId), session: saved, ledActive: !!binding?.ledActive }
      }
      case 'reset-session': {
        const sessionId = requireSessionId(body.sessionId)
        store.getSessionState(sessionId)
        const state = store.resetSession(sessionId)
        const binding = await reconcileSession(sessionId)
        return { ...stateEnvelope(sessionId), session: state, ledActive: !!binding?.ledActive }
      }
      case 'ask': {
        const sessionId = requireSessionId(body.sessionId)
        const question = typeof body.question === 'string' ? body.question.trim() : ''
        if (!question) throw invalid('问题不能为空')
        if (question.length > 8000) throw invalid('问题过长（最多 8000 字符）')
        const agent = getAgent(sessionId)
        if (!agent) throw new AdvisorError(409, '当前会话不在运行中，发送一条消息后再向顾问提问', 'SESSION_NOT_LIVE')
        const messages = agent.session.deriveMessages()
        const snapshot = renderConversation(messages, { advisorSource: ADVISOR_SOURCE })
        const images = collectRecentImages(messages, 1)
        const state = store.getSessionState(sessionId)
        const result = await runner.run({
          sessionId, mode: 'direct', trigger: 'direct', transcript: snapshot.text, question,
          images, timeoutMs: state.timeoutMs,
        })
        return { result, ...stateEnvelope(sessionId) }
      }
      case 'apply': {
        const sessionId = requireSessionId(body.sessionId)
        const agent = getAgent(sessionId)
        if (!agent) throw new AdvisorError(409, '当前会话不在运行中，无法交给主模型', 'SESSION_NOT_LIVE')
        const state = store.getSessionState(sessionId)
        if (state.previousMainModel) {
          // The main model may still be the advisor model. Never hand a prompt to it
          // before the original execution model has been restored.
          throw new AdvisorError(409, '原执行模型尚未恢复，请先点击「切回原模型」再继续。', 'RESTORE_PENDING')
        }
        const review = state.lastReview
        const source = body.ask ? state.lastAsk : review
        if (body.adviceId && source?.id !== body.adviceId) {
          throw new AdvisorError(409, '这条建议已被更新的结果替代，请按当前卡片重试', 'ADVICE_STALE')
        }
        const advice = source?.text
        if (!advice) throw new AdvisorError(409, '还没有可以交给主模型的顾问建议', 'NO_ADVICE')
        const message = createAdvisorMessage(advice, {
          confirmed: true, kind: body.ask ? 'direct' : 'review', reviewId: source.id,
        })
        agent.followup(message)
        if (!body.ask && review) store.setHostFields(sessionId, { lastReview: { ...review, delivered: true } })
        return { ok: true, ...stateEnvelope(sessionId) }
      }
      case 'handoff': {
        const sessionId = requireSessionId(body.sessionId)
        const agent = getAgent(sessionId)
        if (!agent) throw new AdvisorError(409, '当前会话不在运行中，无法交接给执行模型', 'SESSION_NOT_LIVE')
        const state = store.getSessionState(sessionId)
        // The text handed over is ALWAYS the exact advice shown on the card (identified
        // by body.ask + body.adviceId), never "the last assistant message in the log".
        const source = body.ask ? state.lastAsk : state.lastReview
        if (body.adviceId && source?.id !== body.adviceId) {
          throw new AdvisorError(409, '这条建议已被更新的结果替代，请按当前卡片重试', 'ADVICE_STALE')
        }
        const advice = source?.text
        if (!advice) throw new AdvisorError(409, '还没有可以交接的顾问建议', 'NO_ADVICE')
        if (state.intervention !== 'led') {
          // Not in consultant-led mode: behave like "apply last advice".
          if (state.previousMainModel) {
            await reconcileSession(sessionId)
            if (store.getSessionState(sessionId).previousMainModel) {
              throw new AdvisorError(409, store.getSessionState(sessionId).lastAttempt?.message || '原执行模型尚未恢复，请先切回原模型。', 'RESTORE_FAILED')
            }
          }
          agent.followup(createAdvisorMessage(advice, { confirmed: true, kind: 'handoff', reviewId: source.id }))
          if (!body.ask && state.lastReview) store.setHostFields(sessionId, { lastReview: { ...state.lastReview, delivered: true } })
          return { ok: true, ...stateEnvelope(sessionId) }
        }
        const prev = state.previousMainModel
        if (!prev?.provider || !prev?.model) throw new AdvisorError(409, '没有记录原执行模型，请先手动选择执行模型', 'NO_PREVIOUS_MODEL')
        try { await catalog.inspect(prev.provider, prev.model) } catch (error) {
          throw new AdvisorError(409, `原执行模型当前不可用（${redact(error?.message ?? error, 120)}）。请先在模型选择器选择执行模型后再交接。`, 'PREVIOUS_MODEL_UNAVAILABLE')
        }
        store.updateSession(sessionId, { intervention: 'auto', enabled: true })
        await reconcileSession(sessionId)
        const after = store.getSessionState(sessionId)
        if (after.previousMainModel) {
          // The hand-back failed: never send the execution prompt to the advisor model.
          throw new AdvisorError(409, after.lastAttempt?.message || '未能切回原执行模型，请重试', 'RESTORE_FAILED')
        }
        agent.followup(createAdvisorMessage(advice, { confirmed: true, kind: 'handoff', reviewId: source.id }))
        if (!body.ask && after.lastReview) store.setHostFields(sessionId, { lastReview: { ...after.lastReview, delivered: true } })
        return { ok: true, ...stateEnvelope(sessionId) }
      }
      case 'restore-model': {
        const sessionId = requireSessionId(body.sessionId)
        const state = store.getSessionState(sessionId)
        if (state.previousMainModel && !getAgent(sessionId)) {
          throw new AdvisorError(409, '该会话当前不在运行中；下次打开这个会话时会自动尝试切回原执行模型。', 'SESSION_NOT_LIVE')
        }
        if (state.intervention === 'led') {
          store.updateSession(sessionId, { intervention: 'auto' })
        }
        await reconcileSession(sessionId)
        const after = store.getSessionState(sessionId)
        if (after.previousMainModel) {
          throw new AdvisorError(409, after.lastAttempt?.message || '未能切回原执行模型，请重试', 'RESTORE_FAILED')
        }
        return { ok: true, ...stateEnvelope(sessionId) }
      }
      case 'cancel': {
        const sessionId = requireSessionId(body.sessionId)
        runner.abortSession(sessionId, body.kind === 'direct' ? 'direct' : undefined)
        return { ok: true, ...stateEnvelope(sessionId) }
      }
      default:
        throw new AdvisorError(400, '未知 action', 'UNKNOWN_ACTION')
    }
  }

  async function serveApi(req, res) {
    try {
      let url
      try { url = new URL(req.url ?? '/', 'http://localhost') } catch { throw new AdvisorError(400, 'bad request URL', 'BAD_URL') }
      if (url.pathname !== API_PATH) throw new AdvisorError(404, 'not found', 'NOT_FOUND')
      if (req.method === 'GET' || req.method === 'HEAD') {
        assertRequestAllowed(req)
        const result = await handleGet(url)
        if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(); return }
        sendJson(res, 200, result)
      } else if (req.method === 'POST') {
        assertRequestAllowed(req, { write: true })
        const body = await readJsonBody(req)
        const result = await handlePost(url, body)
        sendJson(res, 200, result)
      } else {
        throw new AdvisorError(405, 'method not allowed', 'METHOD_NOT_ALLOWED')
      }
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500
      if (status >= 500) log('error', 'api-failed', { error: String(error?.message ?? error).slice(0, 300) })
      sendJson(res, status, { error: status >= 500 && !(error instanceof AdvisorError) ? '顾问插件内部错误' : redact(error?.message ?? error, 500), code: error?.code ?? 'INTERNAL' })
    }
  }

  function serveEvents(req, res) {
    try {
      if (req.method !== 'GET') { sendJson(res, 405, { error: 'method not allowed' }); return }
      assertRequestAllowed(req)
    } catch (error) {
      sendJson(res, Number(error?.status) || 403, { error: String(error?.message ?? error) })
      return
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    })
    res.write('retry: 3000\n\n')
    res.write(': connected\n\n')
    const unsubscribe = store.subscribe((event) => {
      try { res.write(`event: update\ndata: ${JSON.stringify(event)}\n\n`) } catch { /* closed */ }
    })
    const ping = setInterval(() => { try { res.write(': ping\n\n') } catch { /* closed */ } }, 20_000)
    ping.unref?.()
    let closed = false
    const cleanup = () => {
      if (closed) return
      closed = true
      clearInterval(ping)
      unsubscribe()
    }
    req.on('close', cleanup)
    req.on('error', cleanup)
    res.on('error', cleanup)
  }

  // ------------------------------------------------------------ routes

  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['webServer'], (child) => {
        try {
          const disposeApi = child.effect(() => child.webServer.register({
            kind: 'exact', auth: 'required', path: API_PATH,
            handler: (req, res) => { void serveApi(req, res) },
          }), 'dsh-advisor:api')
          const disposeEvents = child.effect(() => child.webServer.register({
            kind: 'exact', auth: 'required', path: EVENTS_PATH,
            handler: (req, res) => serveEvents(req, res),
          }), 'dsh-advisor:events')
          closeRoutes.push(disposeApi, disposeEvents)
        } catch (error) { log('warn', 'route-register-failed', { error: String(error?.message ?? error).slice(0, 200) }) }
      })
    }
  } catch (error) { log('warn', 'webserver-inject-failed', { error: String(error?.message ?? error).slice(0, 200) }) }

  ctx.effect?.(() => () => {
    disposed = true
    try { unsubStore() } catch { /* ignore */ }
    for (const close of closeRoutes.splice(0)) { try { close() } catch { /* ignore */ } }
    for (const binding of bindings.values()) { try { binding.dispose() } catch { /* ignore */ } }
    bindings.clear()
    try { runner.dispose() } catch { /* ignore */ }
    try { store.dispose() } catch { /* ignore */ }
  })
}

export default { name, apply }
