import type { IMemoryStore } from "../storage/interface.js"
import type { MemoryRecord } from "../memory/schema.js"
import { isExpired } from "../memory/consolidator.js"
import { hashProjectPath } from "../hooks/session-hooks.js"

type ToolContext = { directory: string }

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString("zh-CN")
}

function tableCell(value: unknown): string {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ")
}

function findMemory(records: MemoryRecord[], input: string): MemoryRecord {
  const exact = records.find((memory) => memory.id === input)
  if (exact) return exact
  const matches = input ? records.filter((memory) => memory.id.endsWith(input)) : []
  if (matches.length > 1) throw new Error(`ID ${input} 匹配多条记忆，请提供完整 ID。`)
  if (matches.length === 0) throw new Error(`未找到记忆 ID ${input || "（空）"}。`)
  return matches[0]
}

async function listVisible(
  store: IMemoryStore,
  directory: string,
  status: "PENDING" | "ACTIVE",
): Promise<MemoryRecord[]> {
  const now = Date.now()
  const records = await store.listByStatus(status, hashProjectPath(directory))
  return records.filter((memory) => !isExpired(memory, now))
}

export function createMemoryDigestTool(store: IMemoryStore) {
  return {
    description: "按时间显示最近捕获的待审批记忆",
    async execute(args: { limit?: number }, { directory }: ToolContext) {
      const records = await listVisible(store, directory, "PENDING")
      if (records.length === 0) return "当前没有待审批的记忆。"

      const rows = records.sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, args.limit ?? 10)
        .map((memory) => {
          const content = tableCell(`${memory.entity}: ${memory.value}`)
          const shortId = memory.id.slice(-8)
          const displayId = records.some((other) => other.id !== memory.id && other.id.endsWith(shortId))
            ? memory.id : shortId
          return `| \`${displayId}\` | ${content} | ${memory.entityType} | ${Number(memory.confidence).toFixed(2)} | ${formatDate(memory.timestamp)} |`
        })
      return [
        "| ID | 内容 | 类型 | 置信度 | 日期 |",
        "|---|---|---|---|---|",
        ...rows,
        "",
        `共 ${records.length} 条待审批记忆。`,
      ].join("\n")
    },
  }
}

export function createMemoryApproveTool(store: IMemoryStore) {
  return {
    description: "审批并激活待审批记忆。传入逗号分隔的 ID，或用 all 审批全部",
    async execute(args: { ids?: string }, { directory }: ToolContext) {
      const pending = await listVisible(store, directory, "PENDING")
      const approveAll = args.ids === undefined || args.ids.trim().toLowerCase() === "all"
      const records = new Map<string, MemoryRecord>()
      const errors: string[] = []
      if (approveAll) {
        for (const memory of pending) records.set(memory.id, memory)
      } else {
        const enteredIds = (args.ids ?? "").split(",").map((id) => id.trim()).filter(Boolean)
        if (enteredIds.length === 0) return "请提供要审批的记忆 ID 或 all。"
        for (const id of new Set(enteredIds)) {
          try {
            const memory = findMemory(pending, id)
            records.set(memory.id, memory)
          } catch (error) {
            errors.push((error as Error).message)
          }
        }
      }

      let count = 0
      for (const memory of records.values()) {
        try {
          await store.update(memory.id, { status: "ACTIVE", lastAccessed: Date.now() })
          count++
        } catch (error) {
          console.warn(`[PersistentMemory] 无法审批 ${memory.id}`, error)
          errors.push(`记忆 ${memory.id} 保存失败。`)
        }
      }
      return [`已审批并激活 ${count} 条记忆。`, ...errors].join("\n")
    },
  }
}

export function createMemoryForgetTool(store: IMemoryStore) {
  return {
    description: "用完整 ID 或唯一 ID 后缀将指定记忆标记为无效",
    async execute(args: { id: string }, { directory }: ToolContext) {
      const projectId = hashProjectPath(directory)
      const pending = await store.listByStatus("PENDING", projectId)
      const active = await store.listByStatus("ACTIVE", projectId)
      let memory: MemoryRecord
      try {
        memory = findMemory([...pending, ...active], args.id.trim())
      } catch (error) {
        return (error as Error).message
      }
      await store.markInvalid(memory.id)
      return `已标记记忆 \`${memory.id}\` 为无效。`
    },
  }
}

function normalizeSearchText(value: unknown): string {
  return String(value ?? "").normalize("NFKC").toLowerCase()
}

export function createMemorySearchTool(store: IMemoryStore) {
  return {
    description: "按关键词检索当前项目和全局已激活记忆",
    async execute(args: { query: string; limit?: number }, { directory }: ToolContext) {
      const query = normalizeSearchText(args.query).trim()
      if (!query) return "请输入搜索关键词。"
      const terms = [...new Set(query.split(/\s+/))]
      const active = await listVisible(store, directory, "ACTIVE")
      const matches = active.flatMap((memory) => {
        if (memory.scope === "session") return []
        const text = normalizeSearchText(
          [memory.entity, memory.relation, memory.value, memory.entityType].join(" "),
        )
        if (!terms.every((term) => text.includes(term))) return []
        return [{ memory, phraseMatch: Number(text.includes(query)) }]
      })
      if (matches.length === 0) return "未找到相关记忆。"

      const rows = matches.sort((a, b) =>
        b.phraseMatch - a.phraseMatch ||
        b.memory.confidence - a.memory.confidence ||
        b.memory.lastAccessed - a.memory.lastAccessed,
      ).slice(0, args.limit ?? 5).map(({ memory }) =>
        `| \`${memory.id}\` | ${tableCell(memory.entity)} | ${tableCell(memory.relation)} | ${tableCell(memory.value)} |`,
      )
      return ["| ID | 实体 | 关系 | 内容 |", "|---|---|---|---|", ...rows].join("\n")
    },
  }
}
