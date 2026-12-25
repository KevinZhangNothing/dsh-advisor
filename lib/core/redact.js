/** Remove common credential shapes from user-visible/logged errors. Best effort, never a substitute for not passing secrets. */
export function redact(value, max = 300) {
  let text = String(value ?? '')
  text = text.replace(/\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}/g, '[redacted]')
  text = text.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]')
  text = text.replace(/((?:api[_-]?key|authorization|access[_-]?token|secret|password)\s*[:=]\s*)[^\s,;'"}`]+/gi, '$1[redacted]')
  text = text.replace(/[\r\n\t]+/g, ' ').trim()
  return text.length > max ? text.slice(0, max) : text
}
