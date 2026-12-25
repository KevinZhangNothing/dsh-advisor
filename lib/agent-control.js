import { modelLabelOf } from './core/state.js'
import { renderConversation, isHumanMessage, collectRecentImages } from './core/transcript.js'
import { createAdvisorMessage, ADVISOR_SOURCE } from './messages.js'
import { ADVISOR_TOOL_DESCRIPTION, ADVISOR_TOOL_FOCUS_DESCRIPTION, ADVISOR_TOOL_GUIDANCE, buildLedGuidance } from './core/prompts.js'
import { transcriptDigest } from './core/transcript.js'

const noop = () => {}

/** Explicit read-only allowlist for the consultant-led diagnosis phase (DSH 0.3.0-rc.5 built-ins).
 *  No name-prefix guessing: a future/third-party tool that writes state must never be
 *  allowlisted implicitly. Network-egress tools (web_search/web_fetch/lsp) and anything
 *  that executes commands or changes files/remote state stay denied. */
export const READONLY_TOOLS = Object.freeze(new Set([
  'read', 'read_file', 'read_image', 'glob', 'grep',
  'job_list', 'job_output',
  'list_agents', 'list_subagent_models', 'get_goal',
  'schedule_list', 'schedule_view',
  'terminal_read', 'terminal_list',
  'timeline_read', 'timeline_pull', 'timeline_tree', 'timeline_tasks',
  'team_task_list', 'team_task_get',
  'session_event_read', 'session_event_search', 'session_event_trace', 'session_search', 'session_trace',
  'cordis_inspect', 'load_workspace_dependencies',
  'list_tools', 'search_tools', 'show_tool',
  'list_mcp_resources', 'read_mcp_resource', 'list_mcp_resource_templates',
  'ask_user_question',
]))

const READONLY_REASON = '当前处于首席顾问的只读诊断阶段，该工具会修改状态、执行命令或访问外部网络。请向用户说明建议动作与预期影响，由用户确认后通过「按此建议执行」交接给原执行模型；不要尝试绕过限制。'

export function isReadOnlyTool(name) {
  return typeof name === 'string' && READONLY_TOOLS.has(name)
}

function safeClose(disposer) {
  try { if (typeof disposer === 'function') return disposer() } catch { /* already disposed */ }
}

function buildToolDefinition(run) {
  return {
    name: 'advisor',
    description: ADVISOR_TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        focus: { type: 'string', description: ADVISOR_TOOL_FOCUS_DESCRIPTION },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          text: { type: 'string' },
          modelLabel: { type: 'string' },
          truncated: { type: 'boolean' },
        },
        required: ['status', 'text', 'modelLabel'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: (value && typeof value.text === 'string' && value.text) || '（顾问没有返回内容）' }],
    },
    guidance: { section: 'tool:advisor', order: 'TOOLS_SDK', text: ADVISOR_TOOL_GUIDANCE },
    async execute(args, exec) {
      return run(args && typeof args === 'object' ? args : {}, exec)
    },
  }
}

/**
 * One live Agent <-> advisor state binding. Owns every agent-scoped registration
 * (tool, prompt section, tool guard) and the per-session step/time trigger hooks.
 *
 * Hooks are installed once per binding and read current state on every call, so
 * switching modes never leaves stale callbacks behind.
 */
export class AgentBinding {
  constructor({ agent, store, runner, logger = noop, now = Date.now, onModelSelected, timers }) {
    this.agent = agent
    this.sessionId = agent.session.id
    this.store = store
    this.runner = runner
    this.log = logger
    this.now = now
    // Timer injection keeps the step/time triggers testable without real waits.
    this.setTimeoutFn = timers?.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimeoutFn = timers?.clearTimeout ?? ((id) => clearTimeout(id))
    this.onModelSelected = onModelSelected ?? (() => {})
    this.disposers = []
    this.toolDispose = null
    this.ledPromptDispose = null
    this.ledGuardDispose = null
    this.ledActive = false
    this.ledReadonly = null
    this.ledModelKey = null
    this.timeTimer = null
    this.timeDelay = null
    this.reconcileWanted = false
    this.reconcilePromise = null
    this.closed = false
    this.#installHooks()
  }

  get state() { return this.store.getSessionState(this.sessionId) }
  get global() { return this.store.getSettings() }
  get runtime() { return this.store.getRuntime(this.sessionId) }
  get ctx() { return this.agent.ctx }

  #installHooks() {
    const ctx = this.ctx
    if (typeof ctx?.on === 'function') {
      this.#track(ctx.on('session/event', (session, event) => {
        try {
          if (session?.id !== this.sessionId) return
          this.#onSessionEvent(event)
        } catch (error) { this.log('warn', 'session-event-failed', { error: String(error?.message ?? error).slice(0, 200) }) }
      }))
      this.#track(ctx.on('agent/pre-step', async (payload, next) => {
        const decision = await next()
        try { return await this.#onPreStep(payload, decision) }
        catch (error) {
          this.log('warn', 'pre-step-failed', { error: String(error?.message ?? error).slice(0, 200) })
          return decision
        }
      }))
    }
  }

  #track(disposer) {
    if (typeof disposer === 'function') this.disposers.push(disposer)
    return disposer
  }

  #log(level, event, data) { try { this.log(level, event, data) } catch { /* ignore */ } }

  // ------------------------------------------------------------ state events

  #onSessionEvent(event) {
    const rt = this.runtime
    switch (event?.type) {
      case 'turn/start':
        rt.turnNumber = (rt.turnNumber || 0) + 1
        rt.turnStartedAt = this.now()
        rt.reviewsThisTurn = 0
        rt.stepCounter = 0
        rt.stepsSeen = 0
        rt.humanVersion = (rt.humanVersion || 0) + 1
        rt.lastAdvisorDigest = null
        this.scheduleTimeReview()
        break
      case 'turn/end':
        rt.turnStartedAt = null
        this.clearTimeReview()
        break
      case 'step/start':
        rt.stepsSeen = (rt.stepsSeen || 0) + 1
        break
      case 'user/message': {
        const source = event.data?.source
        if (source?.kind === 'user') {
          // The step counter is reset by the atomic pre-step decision below, not by
          // this log event: durable user/message events may be appended after the
          // pre-step for the same step, which would skip one review interval.
          rt.humanVersion = (rt.humanVersion || 0) + 1
          rt.lastAdvisorDigest = null
        }
        break
      }
      default: break
    }
  }

  scheduleTimeReview() {
    if (this.closed) return
    const state = this.state
    if (!state.enabled || state.intervention !== 'time') { this.clearTimeReview(); return }
    const rt = this.runtime
    if (rt.turnStartedAt == null) { this.clearTimeReview(); return }
    if ((rt.reviewsThisTurn || 0) >= this.global.maxReviewsPerTurn) { this.clearTimeReview(); return }
    const delay = Math.max(15_000, state.intervalSeconds * 1000)
    // A settings change reschedules the next tick; an unchanged interval leaves it alone.
    if (this.timeTimer && this.timeDelay === delay) return
    this.clearTimeReview()
    this.timeDelay = delay
    this.timeTimer = this.setTimeoutFn(() => {
      this.timeTimer = null
      this.timeDelay = null
      void this.#onTimeTick()
    }, delay)
    this.timeTimer?.unref?.()
  }

  clearTimeReview() {
    if (this.timeTimer) { this.clearTimeoutFn(this.timeTimer); this.timeTimer = null }
    this.timeDelay = null
  }

  async #onTimeTick() {
    const state = this.state
    if (this.closed || !state.enabled || state.intervention !== 'time' || this.agent.status !== 'running') return
    const rt = this.runtime
    if (rt.turnStartedAt == null) return
    if ((rt.reviewsThisTurn || 0) >= this.global.maxReviewsPerTurn) return
    if (rt.inFlightTime) { this.scheduleTimeReview(); return }
    rt.inFlightTime = true
    const startSteps = rt.stepsSeen || 0
    const startVersion = rt.humanVersion || 0
    const startTurn = rt.turnNumber || 0
    try {
      const messages = this.agent.session.deriveMessages()
      const transcript = renderConversation(messages, { advisorSource: ADVISOR_SOURCE })
      if (!transcript.text) return
      const images = this.global.includeImages ? collectRecentImages(messages, 2) : []
      const res = await this.runner.run({
        sessionId: this.sessionId,
        mode: 'review',
        trigger: 'time',
        transcript: transcript.text,
        images,
        timeoutMs: state.timeoutMs,
      })
      if (res.status !== 'ok') return
      const current = this.runtime
      const fresh = !this.closed && this.agent.status === 'running'
        && current.turnStartedAt != null && (current.turnNumber || 0) === startTurn
        && (current.humanVersion || 0) === startVersion
        && (current.stepsSeen || 0) - startSteps <= 2
      if (fresh) {
        try {
          this.agent.inject(createAdvisorMessage(res.text, { kind: 'time', reviewId: res.id }))
          this.store.setHostFields(this.sessionId, { lastReview: { ...res, delivered: true, stale: false } })
        } catch (error) {
          this.#log('warn', 'time-inject-failed', { error: String(error?.message ?? error).slice(0, 200) })
          this.store.setHostFields(this.sessionId, { lastReview: { ...res, delivered: false, stale: true } })
        }
      } else {
        // Turn ended or the conversation moved on: keep the advice visible in the Dock, never wake the agent.
        this.store.setHostFields(this.sessionId, { lastReview: { ...res, delivered: false, stale: true } })
      }
    } catch (error) {
      this.#log('warn', 'time-review-failed', { error: String(error?.message ?? error).slice(0, 200) })
    } finally {
      rt.inFlightTime = false
      this.scheduleTimeReview()
    }
  }

  // ------------------------------------------------------------ step trigger

  async #onPreStep(payload, decision) {
    if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
    if (payload?.signal?.aborted) return decision
    const state = this.state
    if (!state.enabled || state.intervention !== 'step') return decision
    const rt = this.runtime
    if (Array.isArray(payload.messages) && payload.messages.some(isHumanMessage)) rt.stepCounter = 0
    rt.stepCounter = (rt.stepCounter || 0) + 1
    if (rt.stepCounter < state.stepInterval) return decision
    rt.stepCounter = 0
    if (rt.reviewsThisTurn >= this.global.maxReviewsPerTurn) return decision
    const messages = this.agent.session.deriveMessages()
    const transcript = renderConversation(messages, { advisorSource: ADVISOR_SOURCE })
    if (!transcript.text) return decision
    // The runner owns the timeout from before capability lookup, so a hanging
    // adapter can never hold the main loop's pre-step open indefinitely.
    const res = await this.runner.run({
      sessionId: this.sessionId,
      mode: 'review',
      trigger: 'step',
      transcript: transcript.text,
      timeoutMs: state.timeoutMs,
      callerSignal: payload.signal,
    })
    if (res.status !== 'ok' || payload?.signal?.aborted) return decision
    this.store.setHostFields(this.sessionId, { lastReview: { ...res, delivered: true, stale: false } })
    return { ...decision, messages: [...decision.messages, createAdvisorMessage(res.text, { kind: 'step', reviewId: res.id })] }
  }

  // ------------------------------------------------------------ auto tool

  #ensureAdvisorTool() {
    if (this.toolDispose) return
    const definition = buildToolDefinition(async (args, exec) => {
      const state = this.state
      if (!state.enabled || state.intervention !== 'auto') {
        return { status: 'disabled', text: '顾问模式当前未开启（按需模式已关闭），请自行推进当前工作，不要再次调用 advisor。', modelLabel: modelLabelOf(state) }
      }
      const messages = this.agent.session.deriveMessages()
      const snapshot = renderConversation(messages, { advisorSource: ADVISOR_SOURCE })
      if (!snapshot.text) return { status: 'skipped', text: '还没有可供顾问审阅的对话内容。', modelLabel: modelLabelOf(state) }
      const focus = typeof args.focus === 'string' ? args.focus.trim().slice(0, 1500) : ''
      const digest = transcriptDigest(snapshot.text + '\0' + focus)
      const rt = this.runtime
      if (rt.lastAdvisorDigest === digest && state.lastReview?.text) {
        return { status: 'unchanged', text: `自上次顾问审阅以来对话没有实质变化。继续沿用已有建议，不要重复咨询：\n\n${state.lastReview.text}`, modelLabel: state.lastReview.modelLabel || modelLabelOf(state) }
      }
      const images = this.global.includeImages ? collectRecentImages(messages, 2) : []
      const res = await this.runner.run({
        sessionId: this.sessionId, mode: 'review', trigger: 'auto', transcript: snapshot.text, focus,
        images, timeoutMs: state.timeoutMs, callerSignal: exec?.signal, markDelivered: true,
      })
      if (res.status === 'ok') rt.lastAdvisorDigest = digest
      return { status: res.status, text: res.text || res.message || '顾问不可用，请按你的判断继续。', modelLabel: res.modelLabel || modelLabelOf(state), ...(res.truncated ? { truncated: true } : {}) }
    })
    try {
      this.toolDispose = this.ctx.tools.register(definition)
    } catch (error) {
      this.#log('warn', 'advisor-tool-register-failed', { error: String(error?.message ?? error).slice(0, 240) })
      this.toolDispose = null
    }
  }

  #removeAdvisorTool() {
    if (!this.toolDispose) return
    safeClose(this.toolDispose)
    this.toolDispose = null
  }

  // ------------------------------------------------------------ consultant-led

  #currentModel() {
    try {
      const model = this.agent.model?.current?.()
      if (model?.provider && model?.model) {
        return { provider: model.provider, model: model.model, ...(model.reasoningEffort ? { reasoningEffort: model.reasoningEffort } : {}) }
      }
    } catch { /* fall through */ }
    return null
  }

  #mainModelSnapshot() {
    const current = this.#currentModel()
    if (current) return current
    try {
      const header = this.agent.session.requestHeader?.()
      const cfg = header?.header?.config ?? header?.config
      if (cfg?.provider && cfg?.model) {
        return { provider: cfg.provider, model: cfg.model, ...(cfg.reasoningEffort ? { reasoningEffort: cfg.reasoningEffort } : {}) }
      }
    } catch { /* optional */ }
    return null
  }

  #modelEquals(a, b) {
    return !!a && !!b && a.provider === b.provider && a.model === b.model
      && (a.reasoningEffort ?? null) === (b.reasoningEffort ?? null)
  }

  /** Same provider+model regardless of reasoning effort. Used for "is the live
   *  model the advisor target?" checks: a restart or adapter default may materialize
   *  a reasoningEffort that was never part of the saved selection. */
  #sameModelId(a, b) {
    return !!a && !!b && a.provider === b.provider && a.model === b.model
  }

  #ledTarget(state) {
    if (!state || state.modelSource !== 'explicit' || !state.provider || !state.model) return null
    return { provider: state.provider, model: state.model, ...(state.reasoningEffort ? { reasoningEffort: state.reasoningEffort } : {}) }
  }

  /** Resolve the target's capabilities, bounded by a timer so a hanging adapter cannot
   *  block reconcile (and therefore the UI's request) indefinitely. */
  async #resolveLedTarget(state) {
    const ms = Math.min(15_000, Math.max(1_000, Number(state.timeoutMs) || 0))
    let timer = null
    try {
      return await Promise.race([
        this.runner.resolveTarget(state, this.sessionId),
        new Promise((_, reject) => { timer = this.setTimeoutFn(() => reject(new Error('解析顾问模型超时')), ms) }),
      ])
    } finally { if (timer) this.clearTimeoutFn(timer) }
  }

  #removeLedPromptAndGuard() {
    safeClose(this.ledPromptDispose); this.ledPromptDispose = null
    safeClose(this.ledGuardDispose); this.ledGuardDispose = null
    this.ledReadonly = null
  }

  #installLedPromptAndGuard(readonly) {
    if (this.ledPromptDispose && this.ledReadonly === readonly && (!readonly || this.ledGuardDispose)) return
    this.#removeLedPromptAndGuard()
    let ok = true
    try {
      this.ledPromptDispose = this.ctx.systemPrompt.section({
        name: 'advisor:consultant-led', order: 450, text: buildLedGuidance({ readonlyFirst: readonly }), interpolate: false,
      })
    } catch (error) { ok = false; this.#log('warn', 'led-prompt-failed', { error: String(error?.message ?? error).slice(0, 200) }) }
    if (readonly) {
      try {
        this.ledGuardDispose = this.ctx.on('tools/pre-execute', async (exec, next) => {
          if (isReadOnlyTool(exec?.name)) return next()
          return { kind: 'deny', reason: READONLY_REASON }
        })
      } catch (error) { ok = false; this.#log('warn', 'led-guard-failed', { error: String(error?.message ?? error).slice(0, 200) }) }
    }
    // Only record a fully installed configuration; a failed install is retried on
    // the next reconcile instead of being remembered as active.
    this.ledReadonly = ok ? readonly : null
  }

  async #enterLedIfNeeded() {
    const state = this.state
    const target = this.#ledTarget(state)
    if (!target) return
    const liveBefore = this.#currentModel() || this.#mainModelSnapshot()
    if (this.ledActive && this.ledModelKey === modelLabelOf(target) && this.#modelEquals(liveBefore, target)) {
      this.#installLedPromptAndGuard(this.global.consultantReadonlyFirst !== false)
      return
    }
    try { await this.#resolveLedTarget(state) } catch (error) {
      if (this.closed) return
      this.store.setHostFields(this.sessionId, {
        lastAttempt: { status: 'unavailable', message: `顾问模型不可用：${String(error?.message ?? error).slice(0, 240)}`, trigger: 'led', time: this.now(), modelLabel: modelLabelOf(state) },
      })
      return
    }
    if (this.closed) return
    // Re-read after the await: the user may have switched mode/model/off while we waited.
    const fresh = this.state
    if (!fresh.enabled || fresh.intervention !== 'led' || fresh.modelSource !== 'explicit') return
    const freshTarget = this.#ledTarget(fresh)
    if (!freshTarget || !this.#modelEquals(freshTarget, target)) return // the queued reconcile handles the new state
    const live = this.#currentModel() || this.#mainModelSnapshot()

    // Preserve an original execution model across restarts, retries, and target changes.
    // Only when we are not actually active and the live model is a third choice made
    // by the user after a pending restore does that newer choice become the baseline.
    let baseline = fresh.previousMainModel ?? null
    if (!this.ledActive && baseline && live && !this.#sameModelId(live, baseline) && !this.#sameModelId(live, target)) baseline = null
    if (!baseline) baseline = this.#mainModelSnapshot() ?? live
    if (!baseline?.provider || !baseline?.model) {
      this.store.setHostFields(this.sessionId, { lastAttempt: { status: 'unavailable', message: '无法确定原执行模型，未切换主模型。', trigger: 'led', time: this.now(), modelLabel: modelLabelOf(fresh) } })
      return
    }
    this.store.setHostFields(this.sessionId, { previousMainModel: baseline, ledStartedAt: fresh.ledStartedAt ?? this.now() })

    if (!this.#modelEquals(live, target)) {
      try {
        if (!this.agent.model?.select) throw new Error('agent.model.select is unavailable in this DSH version')
        this.agent.model.select(target)
        this.onModelSelected(this.sessionId, target)
      } catch (error) {
        this.#log('warn', 'led-select-failed', { error: String(error?.message ?? error).slice(0, 240) })
        this.store.setHostFields(this.sessionId, { lastAttempt: { status: 'unavailable', message: `无法切换主模型：${String(error?.message ?? error).slice(0, 200)}`, trigger: 'led', time: this.now(), modelLabel: modelLabelOf(fresh) } })
        return
      }
    }
    this.ledActive = true
    this.ledModelKey = modelLabelOf(target)
    this.#installLedPromptAndGuard(this.global.consultantReadonlyFirst !== false)
  }

  /** Leave consultant-led mode and restore the original execution model. Returns true
   *  when no restore is pending any more. On failure the original-model record is KEPT
   *  so a retry (or the next bind after restart) can still switch back. */
  #restoreIfNeeded({ keepRecord = false } = {}) {
    const state = this.state
    const prev = state.previousMainModel
    const wasActive = this.ledActive
    this.#removeLedPromptAndGuard()
    if (!prev) {
      this.ledActive = false
      this.ledModelKey = null
      return true
    }
    const live = this.#currentModel() || this.#mainModelSnapshot()
    if (this.#modelEquals(live, prev)) {
      this.ledActive = false
      this.ledModelKey = null
      if (!keepRecord) this.store.setHostFields(this.sessionId, { previousMainModel: null, ledStartedAt: null })
      return true
    }
    const target = this.#ledTarget(state)
    // A manual model switch after a failed/pending restore is the user's intent; keep it.
    if (!wasActive && target && live && !this.#sameModelId(live, target)) {
      this.ledActive = false
      this.ledModelKey = null
      if (!keepRecord) this.store.setHostFields(this.sessionId, { previousMainModel: null, ledStartedAt: null })
      return true
    }
    try {
      if (!this.agent.model?.select) throw new Error('agent.model.select is unavailable in this DSH version')
      this.agent.model.select(prev)
      this.onModelSelected(this.sessionId, prev)
    } catch (error) {
      this.#log('warn', 'led-restore-failed', { error: String(error?.message ?? error).slice(0, 200) })
      this.ledActive = false
      this.ledModelKey = null
      this.store.setHostFields(this.sessionId, { lastAttempt: {
        status: 'unavailable', message: `无法切回原执行模型：${String(error?.message ?? error).slice(0, 200)}。原模型记录已保留，可重试。`, trigger: 'led', time: this.now(), modelLabel: modelLabelOf(prev),
      } })
      return false
    }
    this.ledActive = false
    this.ledModelKey = null
    if (!keepRecord) this.store.setHostFields(this.sessionId, { previousMainModel: null, ledStartedAt: null })
    return true
  }

  // ------------------------------------------------------------ reconcile

  /**
   * Serialized + coalesced reconciliation. Concurrent callers share one loop; every
   * loop pass re-reads the LATEST state. A mode/model change that happens while a
   * previous transition awaits is never swallowed: it sets reconcileWanted again,
   * and the loop performs one more pass once the in-flight pass finishes.
   */
  reconcile() {
    if (this.closed) return Promise.resolve()
    this.reconcileWanted = true
    if (!this.reconcilePromise) {
      this.reconcilePromise = (async () => {
        try {
          while (this.reconcileWanted && !this.closed) {
            this.reconcileWanted = false
            try { await this.#reconcileOnce() } catch (error) {
              this.#log('warn', 'reconcile-failed', { error: String(error?.message ?? error).slice(0, 240) })
            }
          }
        } finally { this.reconcilePromise = null }
      })()
    }
    return this.reconcilePromise
  }

  async #reconcileOnce() {
    if (this.closed) return
    const state = this.state
    const enabled = !!state.enabled
    const wantAuto = enabled && state.intervention === 'auto'
    const wantLed = enabled && state.intervention === 'led' && state.modelSource === 'explicit'
    if (wantAuto) this.#ensureAdvisorTool(); else this.#removeAdvisorTool()
    if (wantLed) await this.#enterLedIfNeeded()
    else this.#restoreIfNeeded()
    if (this.closed) return
    // Re-read: a mode change during the await above may have switched to/from time mode.
    const current = this.state
    if (current.enabled && current.intervention === 'time') this.scheduleTimeReview(); else this.clearTimeReview()
    if (!current.enabled) this.runner.abortSession(this.sessionId)
  }

  dispose() {
    if (this.closed) return
    this.closed = true
    this.reconcileWanted = false
    this.clearTimeReview()
    safeClose(this.toolDispose); this.toolDispose = null
    try {
      // Best effort: give the user their execution model back. ALWAYS keep the
      // previousMainModel record during dispose: DSH may be shutting down, and a
      // model selection persisted during teardown may not survive (observed with
      // 0.3.0-rc.5). The next bind re-enters led from the saved original and
      // restores / re-selects accordingly; clearing only happens on a live exit.
      this.#restoreIfNeeded({ keepRecord: true })
    } catch (error) { this.#log('warn', 'dispose-restore-failed', { error: String(error?.message ?? error).slice(0, 200) }) }
    for (const disposer of this.disposers.splice(0)) safeClose(disposer)
    try { this.runner.abortSession(this.sessionId) } catch { /* ignore */ }
  }
}
