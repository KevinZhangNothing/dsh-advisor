import { AdvisorError } from './state.js'
import { redact } from './redact.js'

const CATALOG_TIMEOUT_MS = 8_000

/** Bound an adapter call so one hung provider cannot stall the whole catalog request. */
function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms)
    timer.unref?.()
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

const cleanText = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

/**
 * Model catalog built from the host LLM registry. No API-key values ever leave
 * the Host; only whitelisted display metadata does.
 *
 * Primary source: llm.listProviders() -> llm.listModels(provider) -> resolveModelInfo().
 * Optional supplements: configured models from settings for custom endpoints that
 * cannot list online (source "config"), and an optional modelController catalog
 * for routability/failure hints. Every source is optional and failure-isolated.
 */
export class ModelCatalog {
  constructor({ getLlm, getModelController, getConfigModels, now = Date.now, ttlMs = 30_000, logger } = {}) {
    this.getLlm = getLlm
    this.getModelController = getModelController ?? (() => undefined)
    this.getConfigModels = getConfigModels ?? (() => [])
    this.now = now
    this.ttlMs = ttlMs
    this.logger = logger ?? (() => {})
    this.cache = null
    this.inflight = null
  }

  invalidate() { this.cache = null }

  /** @returns {Promise<{groups: Array, failures: Array, fetchedAt: number}>} */
  async listModels({ forceRefresh = false } = {}) {
    if (!forceRefresh && this.cache && this.now() - this.cache.fetchedAt < this.ttlMs) return this.cache.data
    if (this.inflight) return this.inflight
    this.inflight = this.#load().finally(() => { this.inflight = null })
    return this.inflight
  }

  async #load() {
    const llm = this.getLlm()
    const groups = []
    const failures = []
    const failedIds = new Set()
    const noteFailure = (id, name, error) => {
      if (failedIds.has(id)) return
      failedIds.add(id)
      failures.push({ id, name: name || id, message: redact(error?.message ?? error, 200) })
    }

    let controllerCatalog = null
    try {
      const controller = this.getModelController()
      if (controller && typeof controller.catalog === 'function') controllerCatalog = await withTimeout(controller.catalog(), CATALOG_TIMEOUT_MS, 'modelController.catalog')
    } catch (error) {
      this.logger('debug', 'catalog-controller-failed', { error: redact(error, 200) })
    }
    for (const f of Array.isArray(controllerCatalog?.failures) ? controllerCatalog.failures : []) {
      if (f && typeof f.id === 'string') noteFailure(f.id.slice(0, 120), cleanText(f.name, 120), f.message)
    }
    const routable = Array.isArray(controllerCatalog?.routableProviders) && controllerCatalog.routableProviders.length > 0
      ? new Set(controllerCatalog.routableProviders) : null

    if (llm) {
      let providers = []
      try { providers = typeof llm.listProviders === 'function' ? llm.listProviders() : [] } catch (error) {
        this.logger('warn', 'catalog-providers-failed', { error: redact(error, 200) })
      }
      const seen = new Set()
      for (const p of Array.isArray(providers) ? providers : []) {
        if (!p || typeof p.id !== 'string' || seen.has(p.id)) continue
        seen.add(p.id)
        if (routable && !routable.has(p.id)) continue
        const group = { id: p.id, name: cleanText(p.name, 120) || p.id, models: [] }
        let listError = null
        try {
          const listed = typeof llm.listModels === 'function'
            ? await withTimeout(llm.listModels(p.id), CATALOG_TIMEOUT_MS, `listModels(${p.id})`)
            : []
          for (const m of Array.isArray(listed) ? listed : []) {
            if (!m || typeof m.id !== 'string' || group.models.some(x => x.model === m.id)) continue
            group.models.push({
              provider: p.id,
              model: m.id,
              modelName: cleanText(m.name, 200) || m.id,
              ...(cleanText(m.description, 300) ? { description: cleanText(m.description, 300) } : {}),
              ...(Array.isArray(m.inputModalities) ? { image: m.inputModalities.includes('image') } : {}),
              reasoningEfforts: [],
              source: 'list',
              metaIncomplete: true,
            })
          }
        } catch (error) {
          listError = error
          noteFailure(p.id, group.name, error)
        }
        // Configured-but-not-listable models (e.g. custom OpenAI-compatible endpoints).
        try {
          const configured = await withTimeout(this.getConfigModels(p.id), CATALOG_TIMEOUT_MS, 'config models')
          for (const m of Array.isArray(configured) ? configured : []) {
            const id = typeof m === 'string' ? m : m?.model ?? m?.id
            if (typeof id !== 'string' || !id || group.models.some(x => x.model === id)) continue
            group.models.push({ provider: p.id, model: id, modelName: cleanText(m?.modelName, 200) || cleanText(m?.name, 200) || id, reasoningEfforts: [], source: 'config', metaIncomplete: true })
          }
        } catch (error) {
          this.logger('debug', 'catalog-config-source-failed', { provider: p.id, error: redact(error, 160) })
        }
        // Enrich every listed/configured entry with reasoning/image/context metadata.
        if (typeof llm.resolveModelInfo === 'function' && group.models.length > 0) {
          let index = 0
          const worker = async () => {
            while (index < group.models.length) {
              const m = group.models[index++]
              try {
                const info = await withTimeout(llm.resolveModelInfo(p.id, m.model), CATALOG_TIMEOUT_MS, `resolveModelInfo(${p.id}/${m.model})`)
                if (Array.isArray(info?.inputModalities)) m.image = info.inputModalities.includes('image')
                m.reasoningEfforts = Array.isArray(info?.reasoning?.efforts)
                  ? info.reasoning.efforts.map(e => typeof e === 'string' ? e : e?.id).filter(Boolean)
                  : []
                if (info?.reasoning?.defaultEffort) m.defaultEffort = info.reasoning.defaultEffort
                if (Number.isFinite(info?.context?.contextWindow)) m.contextWindow = info.context.contextWindow
                m.metaIncomplete = false
              } catch { /* keep the base entry; metaIncomplete stays true */ }
            }
          }
          await Promise.all(Array.from({ length: Math.min(6, group.models.length) }, () => worker()))
        }
        if (group.models.length > 0) {
          if (listError) group.error = redact(listError?.message ?? listError, 180)
          groups.push(group)
        }
      }
    }
    const data = { groups, failures, fetchedAt: this.now() }
    this.cache = { fetchedAt: this.now(), data }
    return data
  }

  /** Resolve one exact target's live metadata; throws a user-facing error if it is unavailable. */
  async inspect(provider, model) {
    const llm = this.getLlm()
    if (!llm) throw new AdvisorError(503, '当前无法访问 DSH 模型服务', 'LLM_UNAVAILABLE')
    try {
      const info = await withTimeout(llm.resolveModelInfo(provider, model), CATALOG_TIMEOUT_MS, 'resolveModelInfo')
      return {
        provider, model,
        name: cleanText(info.name, 200) || model,
        image: Array.isArray(info.inputModalities) ? info.inputModalities.includes('image') : false,
        contextWindow: Number.isFinite(info.context?.contextWindow) ? info.context.contextWindow : undefined,
        reasoningEfforts: Array.isArray(info.reasoning?.efforts)
          ? info.reasoning.efforts.map(e => (typeof e === 'string' ? e : e?.id)).filter(Boolean)
          : [],
        defaultEffort: info.reasoning?.defaultEffort,
      }
    } catch (error) {
      throw new AdvisorError(400, `顾问模型不可用：${redact(error?.message ?? error, 180)}`, 'MODEL_UNAVAILABLE')
    }
  }
}
