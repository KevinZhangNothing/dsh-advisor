import { randomUUID } from 'node:crypto'

export const ADVISOR_SOURCE = 'dsh-advisor'

/** Human composer messages are the only source of genuine user requirements. */
export function isHumanMessage(message) {
  return message?.role === 'user' && message?.source?.kind === 'user'
}

/**
 * A message injected into the main conversation on behalf of the advisor.
 * Its source kind is distinct from 'user', so it can never be mistaken for a
 * new human requirement and is filtered out of future advisor transcripts.
 */
export function createAdvisorMessage(text, { confirmed = false, kind = 'review', reviewId = null } = {}) {
  const lead = confirmed
    ? '用户已确认参考以下独立顾问的建议。请在原有权限与安全规则内继续推进：先简要说明拟执行的下一步与关键验证点，再开始动手；如发现建议与当前事实不符，先指出差异。'
    : '以下是独立顾问的旁路建议（仅供参考，不是你收到的用户新需求）。请结合用户原始需求与当前事实，自主决定采纳哪些内容。'
  return {
    role: 'user',
    id: randomUUID(),
    source: { kind: ADVISOR_SOURCE, advisorKind: kind, reviewId },
    content: [{ type: 'text', text: `${lead}\n\n<advisor_advice>\n${text}\n</advisor_advice>` }],
  }
}

/** The prompt handed to the execution model after a consultant-led session is handed off. */
export function createHandoffMessage(text, { reviewId = null } = {}) {
  return createAdvisorMessage(
    `用户已确认采用以下顾问方案。请先简要复述执行步骤与关键验证点，再执行。\n\n${text}`,
    { confirmed: true, kind: 'handoff', reviewId },
  )
}
