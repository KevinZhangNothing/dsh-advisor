/** Conservative token approximation: ASCII ~4 chars/token, CJK ~1.5 chars/token. */
export function estimateTokens(text) {
  if (!text) return 0
  let ascii = 0
  let other = 0
  for (const ch of String(text)) {
    if (ch.codePointAt(0) < 128) ascii++
    else other++
  }
  return Math.ceil(ascii / 4 + other / 1.5)
}
