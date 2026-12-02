/**
 * 会话事件钩子
 *
 * 生成随模型请求发送的已审批记忆上下文。
 */
function contextField(value: unknown): string {
  return String(value ?? "")
    .slice(0, 800)
    .replace(/[\r\n]+/g, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
}

export function buildMemoryContextBlock(
  memories: Array<{
    entity: string
    relation: string
    value: string
    entityType: string
    scope: string
    confidence: number
  }>,
): string {
  const sorted = [...memories]
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 15)

  return sorted
    .map((m) => {
      const tags = [m.entityType, m.scope].filter(Boolean).map(contextField).join(", ")
      const fields = [m.entity, m.relation, m.value].map(contextField).join(" → ")
      const confidence = Number.isFinite(m.confidence) ? m.confidence : 0.5
      return `- [${tags}] ${fields} (置信度: ${confidence.toFixed(2)})`
    })
    .join("\n")
}

export function hashProjectPath(path: string): string {
  let hash = 0
  for (let i = 0; i < path.length; i++) {
    const char = path.charCodeAt(i)
    hash = (hash << 5) - hash + char
    hash |= 0
  }
  return `proj_${Math.abs(hash).toString(36)}`
}
