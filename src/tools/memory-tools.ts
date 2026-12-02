import type { IMemoryStore } from "../storage/interface.js"
import { MEMORY_STATUSES } from "../memory/schema.js"
import type { MemoryEntityType, MemoryRecord, MemoryScope, MemoryStatus } from "../memory/schema.js"
import { isExpired, memoryKey } from "../memory/consolidator.js"
import type { MemoryConsolidator } from "../memory/consolidator.js"
import { hashProjectPath } from "../hooks/session-hooks.js"

type ToolContext = { directory: string }

export const MEMORY_LIST_STATUSES = ["ALL", ...MEMORY_STATUSES] as const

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

async function loadCatalog(store: IMemoryStore, projectId: string): Promise<MemoryRecord[]> {
  const now = Date.now()
  const records = await store.listByStatus(MEMORY_STATUSES, projectId)
  return records.map((memory) =>
    isExpired(memory, now) ? { ...memory, status: "INVALID" } : memory,
  )
}

export function createMemoryAddTool(consolidator: MemoryConsolidator) {
  return {
    description: "根据用户明确指定的内容添加一条待审批记忆，默认限当前项目",
    async execute(
      args: {
        entity: string
        relation: string
        value: string
        entityType?: MemoryEntityType
        scope?: "project" | "global"
      },
      { directory }: ToolContext,
    ) {
      const entity = args.entity.trim()
      const relation = args.relation.trim()
      const value = args.value.trim()
      if (!entity || !relation || !value) return "实体、关系和内容都需要填写。"

      const [memory] = await consolidator.consolidate([{
        entity,
        relation,
        value,
        entityType: args.entityType ?? "preference",
        scope: args.scope ?? "project",
        projectId: hashProjectPath(directory),
        confidence: 1,
        source: "manual",
      }])
      if (!memory) return "已有相同内容和作用域的待审批或已激活记忆。"
      return `已将记忆 \`${memory.id}\` 加入待审批列表（${memory.scope}）。`
    },
  }
}

export function createMemoryListTool(store: IMemoryStore) {
  return {
    description: "分批查看当前项目及全局记忆。支持筛选状态、作用域和关键词，默认查看已激活记忆",
    async execute(
      args: {
        status?: MemoryStatus | "ALL"
        scope?: MemoryScope
        query?: string
        limit?: number
        offset?: number
      },
      { directory }: ToolContext,
    ) {
      const status = args.status ?? "ACTIVE"
      const limit = args.limit ?? 10
      const offset = args.offset ?? 0
      const score = keywordScore(args.query ?? "")
      const records = status === "ALL" || status === "INVALID"
        ? await loadCatalog(store, hashProjectPath(directory))
        : await listVisible(store, directory, status)
      const matches = records.filter((memory) =>
        (status === "ALL" || memory.status === status) &&
        (!args.scope || memory.scope === args.scope) &&
        score(memory) > 0,
      ).sort((a, b) => reviewTimestamp(b) - reviewTimestamp(a) || a.id.localeCompare(b.id))
      if (matches.length === 0) return "没有符合条件的记忆。"
      const page = matches.slice(offset, offset + limit)
      if (page.length === 0) return `该页没有记录，共 ${matches.length} 条匹配记忆。`
      const end = offset + page.length
      const rows = page.map((memory) =>
        `| \`${memory.id}\` | ${memory.status} | ${memory.scope} | ${tableCell(memory.entity)} | ${tableCell(memory.relation)} | ${tableCell(memory.value)} |`,
      )
      return [
        "| ID | 状态 | 作用域 | 实体 | 关系 | 内容 |",
        "|---|---|---|---|---|---|",
        ...rows,
        "",
        `第 ${offset + 1}–${end} 条，共 ${matches.length} 条。`,
        ...(end < matches.length ? [`下一页可使用 offset=${end}。`] : []),
      ].join("\n")
    },
  }
}

export function createMemoryRestoreTool(store: IMemoryStore) {
  return {
    description: "按完整 ID 或唯一 ID 后缀，将已遗忘或过期的记忆恢复到待审批状态",
    async execute(args: { id: string }, { directory }: ToolContext) {
      const records = await loadCatalog(store, hashProjectPath(directory))
      let memory: MemoryRecord
      try {
        memory = findMemory(records, args.id.trim())
      } catch (error) {
        return (error as Error).message
      }
      if (memory.status !== "INVALID") return `记忆 \`${memory.id}\` 当前为 ${memory.status}。`
      if (memory.scope === "session") return "会话级旧记忆无法恢复为跨会话记忆。"
      const identity = memoryKey(memory)
      const duplicate = records.find((other) =>
        other.status !== "INVALID" && memoryKey(other) === identity,
      )
      if (duplicate) return `已有相同内容的记忆 \`${duplicate.id}\`（${duplicate.status}）。`

      await store.update(memory.id, { status: "PENDING", pendingSince: Date.now() })
      return `已将记忆 \`${memory.id}\` 恢复到待审批列表。`
    },
  }
}

function reviewTimestamp(memory: MemoryRecord): number {
  return memory.status === "PENDING" ? memory.pendingSince ?? memory.timestamp : memory.timestamp
}

export function createMemoryDigestTool(store: IMemoryStore) {
  return {
    description: "按时间显示最近捕获的待审批记忆",
    async execute(args: { limit?: number }, { directory }: ToolContext) {
      const records = await listVisible(store, directory, "PENDING")
      if (records.length === 0) return "当前没有待审批的记忆。"

      const rows = records.sort((a, b) => reviewTimestamp(b) - reviewTimestamp(a))
        .slice(0, args.limit ?? 10)
        .map((memory) => {
          const content = tableCell(`${memory.entity}: ${memory.value}`)
          const shortId = memory.id.slice(-8)
          const displayId = records.some((other) => other.id !== memory.id && other.id.endsWith(shortId))
            ? memory.id : shortId
          return `| \`${displayId}\` | ${content} | ${memory.entityType} | ${Number(memory.confidence).toFixed(2)} | ${formatDate(reviewTimestamp(memory))} |`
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
      const records = await store.listByStatus(["PENDING", "ACTIVE"], projectId)
      let memory: MemoryRecord
      try {
        memory = findMemory(records, args.id.trim())
      } catch (error) {
        return (error as Error).message
      }
      await store.markInvalid(memory.id)
      return `已标记记忆 \`${memory.id}\` 为无效。`
    },
  }
}

function keywordScore(input: string): (memory: MemoryRecord) => number {
  const query = input.normalize("NFKC").toLowerCase().trim()
  if (!query) return () => 1
  const terms = [...new Set(query.split(/\s+/))]
  return (memory) => {
    const text = [memory.entity, memory.relation, memory.value, memory.entityType]
      .join(" ").normalize("NFKC").toLowerCase()
    if (!terms.every((term) => text.includes(term))) return 0
    return text.includes(query) ? 2 : 1
  }
}

export function createMemorySearchTool(store: IMemoryStore) {
  return {
    description: "按关键词检索当前项目和全局已激活记忆",
    async execute(args: { query: string; limit?: number }, { directory }: ToolContext) {
      if (!args.query.normalize("NFKC").trim()) return "请输入搜索关键词。"
      const score = keywordScore(args.query)
      const active = await listVisible(store, directory, "ACTIVE")
      const matches = active.flatMap((memory) => {
        if (memory.scope === "session") return []
        const relevance = score(memory)
        return relevance === 0 ? [] : [{ memory, relevance }]
      })
      if (matches.length === 0) return "未找到相关记忆。"

      const rows = matches.sort((a, b) =>
        b.relevance - a.relevance ||
        b.memory.confidence - a.memory.confidence ||
        b.memory.lastAccessed - a.memory.lastAccessed,
      ).slice(0, args.limit ?? 5).map(({ memory }) =>
        `| \`${memory.id}\` | ${tableCell(memory.entity)} | ${tableCell(memory.relation)} | ${tableCell(memory.value)} |`,
      )
      return ["| ID | 实体 | 关系 | 内容 |", "|---|---|---|---|", ...rows].join("\n")
    },
  }
}
