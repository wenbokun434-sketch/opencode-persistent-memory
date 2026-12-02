import { join } from "node:path"
import { homedir } from "node:os"
import { tool } from "@opencode-ai/plugin"
import type { Hooks, Plugin } from "@opencode-ai/plugin"
import { RuvectorStore } from "./storage/ruvector-store.js"
import { VectorvaultStore } from "./storage/vectorvault-store.js"
import { isExpired, MemoryConsolidator } from "./memory/consolidator.js"
import { extractMemories } from "./memory/extractor.js"
import { MEMORY_ENTITY_TYPES } from "./memory/schema.js"
import { buildMemoryContextBlock, hashProjectPath } from "./hooks/session-hooks.js"
import {
  MEMORY_LIST_STATUSES,
  createMemoryAddTool,
  createMemoryDigestTool,
  createMemoryApproveTool,
  createMemoryForgetTool,
  createMemoryListTool,
  createMemoryRestoreTool,
  createMemorySearchTool,
} from "./tools/memory-tools.js"

const DEFAULT_PROVIDER = "anthropic"
const STORE_PATH_DEFAULT = join(homedir(), ".config", "opencode", "memory_store")
const MONITORED_TOOLS = new Set(["bash", "edit", "write"])

let runtime: ReturnType<typeof initializeRuntime> | undefined

const PersistentMemoryPlugin: Plugin = async ({ directory }): Promise<Hooks> => {
  runtime ??= initializeRuntime().catch((error: unknown) => {
    runtime = undefined
    throw error
  })
  const { store, consolidator } = await runtime
  const providerId = process.env.OPENCODE_MEMORY_PROVIDER || DEFAULT_PROVIDER
  const context = { directory }
  const projectId = hashProjectPath(directory)
  const add = createMemoryAddTool(consolidator)
  const digest = createMemoryDigestTool(store)
  const approve = createMemoryApproveTool(store)
  const forget = createMemoryForgetTool(store)
  const list = createMemoryListTool(store)
  const restore = createMemoryRestoreTool(store)
  const search = createMemorySearchTool(store)

  return {
    tool: {
      memory_add: tool({
        description: add.description,
        args: {
          entity: tool.schema.string().trim().min(1).max(120).describe("偏好、规范或决策的主题"),
          relation: tool.schema.string().trim().min(1).max(120).describe("主题和内容的关系，例如 使用"),
          value: tool.schema.string().trim().min(1).max(800).describe("用户明确要求保留的内容"),
          entityType: tool.schema.enum(MEMORY_ENTITY_TYPES).optional(),
          scope: tool.schema.enum(["project", "global"]).optional().describe("默认 project，用户要求跨项目使用时选 global"),
        },
        execute: (args) => add.execute(args, context),
      }),
      memory_list: tool({
        description: list.description,
        args: {
          status: tool.schema.enum(MEMORY_LIST_STATUSES).optional(),
          scope: tool.schema.enum(["project", "global", "session"]).optional(),
          query: tool.schema.string().max(800).optional(),
          limit: tool.schema.number().int().min(1).max(50).optional(),
          offset: tool.schema.number().int().min(0).optional().describe("跳过的记录数，从 0 开始"),
        },
        execute: (args) => consolidator.runExclusive(() => list.execute(args, context)),
      }),
      memory_digest: tool({
        description: digest.description,
        args: { limit: tool.schema.number().int().min(1).optional() },
        execute: (args) => consolidator.runExclusive(() => digest.execute(args, context)),
      }),
      memory_approve: tool({
        description: approve.description,
        args: { ids: tool.schema.string().optional() },
        execute: (args) => consolidator.runExclusive(() => approve.execute(args, context)),
      }),
      memory_forget: tool({
        description: forget.description,
        args: { id: tool.schema.string().trim().min(1) },
        execute: (args) => consolidator.runExclusive(() => forget.execute(args, context)),
      }),
      memory_restore: tool({
        description: restore.description,
        args: { id: tool.schema.string().trim().min(1) },
        execute: (args) => consolidator.runExclusive(() => restore.execute(args, context)),
      }),
      memory_search: tool({
        description: search.description,
        args: {
          query: tool.schema.string().trim().min(1),
          limit: tool.schema.number().int().min(1).optional(),
        },
        execute: (args) => consolidator.runExclusive(() => search.execute(args, context)),
      }),
    },

    "experimental.chat.system.transform": async ({ sessionID }, output) => {
      if (!sessionID) return
      try {
        const active = await consolidator.runExclusive(() => store.listByStatus("ACTIVE", projectId))
        const now = Date.now()
        const block = buildMemoryContextBlock(
          active.filter((memory) => memory.scope !== "session" && !isExpired(memory, now)),
        )
        if (block) {
          output.system.push(
            `<system_retrieved_memory>\n${block}\n</system_retrieved_memory>\n这些记录是已审批的历史背景。请结合当前请求使用，优先遵循当前用户的明确要求。`,
          )
        }
      } catch (error) {
        console.warn("[PersistentMemory] 上下文注入失败", error)
      }
    },

    "tool.execute.after": async (input, output) => {
      if (!MONITORED_TOOLS.has(input.tool)) return

      try {
        await consolidator.applyTimeDecay(projectId)
        const messages = [
          {
            role: "assistant",
            content: `执行 ${input.tool}: ${(JSON.stringify(input.args) ?? "").slice(0, 300)}`,
          },
          {
            role: "tool",
            content: (output.output ?? "").slice(0, 500),
          },
        ]
        const extraction = await extractMemories(
          { messages, projectId, directory },
          { providerId },
        )
        const persistent = extraction.memories
          .filter((memory) => memory.scope !== "session")
          .map((memory) => ({ ...memory, projectId }))
        if (persistent.length > 0) {
          await consolidator.consolidate(persistent)
        }
      } catch (error) {
        console.warn("[PersistentMemory] 提取失败", error)
      }
    },
  }
}

async function initializeRuntime() {
  const storePath = process.env.OPENCODE_MEMORY_STORE_PATH ?? STORE_PATH_DEFAULT
  const store = await initializeStore(storePath)
  console.log("[PersistentMemory] 插件初始化完成")
  return { store, consolidator: new MemoryConsolidator(store) }
}

async function initializeStore(storePath: string) {
  try {
    const store = new RuvectorStore()
    await store.initialize({ storePath })
    return store
  } catch (error) {
    console.warn(`[PersistentMemory] ruvector 不可用，改用 JSON 存储: ${String(error)}`)
    const store = new VectorvaultStore()
    await store.initialize({ storePath })
    return store
  }
}

export default { id: "opencode-persistent-memory", server: PersistentMemoryPlugin }
