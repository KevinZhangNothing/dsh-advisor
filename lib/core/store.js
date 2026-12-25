import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  AdvisorError, VERSION, createSessionFromGlobal, invalid, normalizeLastAsk, normalizeLastAttempt,
  normalizeLoadedGlobal, normalizeLoadedSession, normalizeReviewMeta, validateGlobalPatch,
  validateModelRef, validateSessionPatch,
} from './state.js'

const DEFAULT_RUNTIME = () => ({
  stepCounter: 0,
  reviewsThisTurn: 0,
  turnNumber: 0,
  turnStartedAt: null,
  lastPromptHash: null,
  inFlightTime: false,
})

/**
 * Two small local JSON stores:
 *   <DSH_HOME>/advisor/settings.json          global defaults for NEW sessions
 *   <DSH_HOME>/advisor/sessions/<sha256>.json per-session state, independent of global edits
 *
 * State lives here, never in the DSH session log: no custom replayable event types.
 * Emits only scalar JSON events to subscribers (the SSE route forwards them).
 */
export class AdvisorStore {
  constructor({ homeDir, now = Date.now, logger, defaults } = {}) {
    this.homeDir = homeDir ?? process.env.DSH_HOME ?? join(homedir(), '.dsh')
    this.dir = join(this.homeDir, 'advisor')
    this.sessionsDir = join(this.dir, 'sessions')
    this.settingsFile = join(this.dir, 'settings.json')
    this.now = now
    this.logger = logger ?? (() => {})
    this.sessions = new Map()
    this.runtime = new Map()
    this.subscribers = new Set()
    // Precedence: home settings file > bundle config seed > built-in defaults.
    const loaded = this.#readJson(this.settingsFile, 'settings.json')
    const seed = defaults && typeof defaults === 'object' ? defaults : {}
    this.global = normalizeLoadedGlobal(loaded && typeof loaded === 'object' ? { ...seed, ...loaded } : seed)
  }

  // ---------------------------------------------------------------- files

  #readJson(file, label) {
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        this.logger('warn', 'state-read-failed', { file: label, error: String(error?.message ?? error).slice(0, 200) })
        // Keep the unreadable file instead of letting the next save silently destroy it.
        try { renameSync(file, `${file}.corrupt-${this.now()}`) } catch { /* already gone or unwritable */ }
      }
      return null
    }
  }

  #writeJson(file, value) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    try {
      const fd = openSync(tmp, 'w', 0o600)
      try {
        writeSync(fd, `${JSON.stringify(value, null, 2)}\n`)
        fsyncSync(fd)
      } finally { closeSync(fd) }
      renameSync(tmp, file)
      try { chmodSync(file, 0o600) } catch { /* Windows / exotic filesystems */ }
      try {
        // Best-effort directory fsync so the rename itself survives a crash.
        const dfd = openSync(dirname(file), 'r')
        try { fsyncSync(dfd) } finally { closeSync(dfd) }
      } catch { /* not supported on every platform */ }
    } catch (error) {
      try { unlinkSync(tmp) } catch { /* best effort */ }
      throw error
    }
  }

  #fileLabel(sessionId) {
    return `sessions/${this.#sessionFile(sessionId).slice(-64)}`
  }

  #sessionFile(sessionId) {
    return join(this.sessionsDir, `${createHash('sha256').update(sessionId).digest('hex')}.json`)
  }

  #assertSessionId(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length < 1 || sessionId.length > 128
      || /[\u0000-\u0020\u007f]/.test(sessionId)) {
      throw invalid('无效的 sessionId')
    }
  }

  #persistSession(state, strict) {
    try {
      const { sessionId, ...rest } = state
      this.#writeJson(this.#sessionFile(sessionId), { ...rest, sessionId })
    } catch (error) {
      this.logger('error', 'state-write-failed', { file: this.#fileLabel(state.sessionId), error: String(error?.message ?? error).slice(0, 200) })
      if (strict) throw new AdvisorError(500, '无法写入顾问状态文件，请检查磁盘权限', 'STATE_WRITE_FAILED')
    }
  }

  // ---------------------------------------------------------------- events

  subscribe(fn) {
    this.subscribers.add(fn)
    return () => this.subscribers.delete(fn)
  }

  #emit(event) {
    for (const fn of [...this.subscribers]) {
      try { fn(event) } catch (error) {
        this.logger('warn', 'subscriber-failed', { error: String(error?.message ?? error).slice(0, 200) })
      }
    }
  }

  setLogger(logger) { this.logger = logger ?? (() => {}) }

  // ---------------------------------------------------------------- global

  getSettings() { return this.global }

  saveGlobal(patch) {
    const clean = validateGlobalPatch(patch)
    const next = { ...this.global, ...clean }
    this.#writeJson(this.settingsFile, { ...next, version: VERSION })
    this.global = next
    this.#emit({ type: 'global-updated', settings: next })
    return next
  }

  // ---------------------------------------------------------------- sessions

  /** Load or freeze a new session's defaults. A new session is persisted immediately. */
  getSessionState(sessionId) {
    this.#assertSessionId(sessionId)
    let state = this.sessions.get(sessionId)
    if (state) return state
    const file = this.#sessionFile(sessionId)
    const raw = this.#readJson(file, this.#fileLabel(sessionId))
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      state = normalizeLoadedSession(raw, this.global, sessionId, this.now())
    } else {
      state = createSessionFromGlobal(this.global, sessionId, this.now())
      this.#persistSession(state, false)
    }
    this.sessions.set(sessionId, state)
    return state
  }

  /** Read an existing session without creating a file. Used by idempotent GETs. */
  peekSession(sessionId) {
    this.#assertSessionId(sessionId)
    const cached = this.sessions.get(sessionId)
    if (cached) return cached
    const file = this.#sessionFile(sessionId)
    const raw = this.#readJson(file, this.#fileLabel(sessionId))
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return normalizeLoadedSession(raw, this.global, sessionId, this.now())
    }
    return createSessionFromGlobal(this.global, sessionId, this.now())
  }

  updateSession(sessionId, patch) {
    const base = this.getSessionState(sessionId)
    const next = validateSessionPatch(patch, base)
    next.updatedAt = this.now()
    // Commit only after the write succeeds; a failed save must not leave memory
    // diverged from disk (the next mutate/reload would otherwise lose the change).
    this.#persistSession(next, true)
    this.sessions.set(sessionId, next)
    this.#emit({ type: 'session-updated', sessionId, state: next })
    return next
  }

  /**
   * Host-owned state (advice, failures, previous model). Each value is re-sanitized
   * so a runaway model output cannot grow the sidecar without bound.
   * Persistence failures are logged, never thrown into a model turn.
   */
  setHostFields(sessionId, patch) {
    const base = this.getSessionState(sessionId)
    const next = { ...base }
    for (const [key, value] of Object.entries(patch)) {
      switch (key) {
        case 'lastReview': next.lastReview = normalizeReviewMeta(value); break
        case 'lastAttempt': next.lastAttempt = normalizeLastAttempt(value); break
        case 'lastAsk': {
          next.lastAsk = normalizeLastAsk(value)
          break
        }
        case 'previousMainModel':
          next.previousMainModel = value === null ? null : validateModelRef(value, 'previousMainModel')
          break
        case 'ledStartedAt':
          next.ledStartedAt = value === null ? null : (Number.isFinite(value) ? value : null)
          break
        default: throw new AdvisorError(500, `internal: unknown host field ${key}`, 'INTERNAL')
      }
    }
    next.updatedAt = this.now()
    this.#persistSession(next, false)
    this.sessions.set(sessionId, next)
    // Host-only updates (advice text, failure details, original-model bookkeeping)
    // notify the UI but must NOT trigger another reconcile — otherwise recording a
    // failed model switch would immediately retry it forever.
    this.#emit({ type: 'session-host-updated', sessionId, state: next })
    return next
  }

  /** Replace one session with today's global defaults. Used by "reset this session". */
  resetSession(sessionId) {
    this.#assertSessionId(sessionId)
    const prev = this.peekSession(sessionId)
    const state = createSessionFromGlobal(this.global, sessionId, this.now())
    // A pending original-model restore is safety-critical: carry it through a reset
    // so the next reconcile can switch the session back even if it is offline now.
    if (prev.previousMainModel) {
      state.previousMainModel = prev.previousMainModel
      state.ledStartedAt = prev.ledStartedAt
    }
    this.sessions.set(sessionId, state)
    this.runtime.delete(sessionId)
    this.#persistSession(state, true)
    this.#emit({ type: 'session-updated', sessionId, state })
    return state
  }

  getRuntime(sessionId) {
    let rt = this.runtime.get(sessionId)
    if (!rt) { rt = DEFAULT_RUNTIME(); this.runtime.set(sessionId, rt) }
    return rt
  }

  /** Read volatile runtime counters without allocating an entry for an unknown session. */
  peekRuntime(sessionId) {
    return { ...(this.runtime.get(sessionId) ?? DEFAULT_RUNTIME()) }
  }

  /** Forget volatile runtime data when an agent or the plugin is disposed. */
  dropRuntime(sessionId) { this.runtime.delete(sessionId) }

  forgetSession(sessionId) { this.sessions.delete(sessionId); this.runtime.delete(sessionId) }

  dispose() {
    this.subscribers.clear()
    this.sessions.clear()
    this.runtime.clear()
  }
}
