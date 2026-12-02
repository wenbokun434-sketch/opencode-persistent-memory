import { join } from "node:path"
import { homedir } from "node:os"
import { tool } from "@opencode-ai/plugin"
import type { Hooks, Plugin } from "@opencode-ai/plugin"
import { RuvectorStore } from "./storage/ruvector-store.js"
import { VectorvaultStore } from "./storage/vectorvault-store.js"
import { isExpired, MemoryConsolidator } from "./memory/consolidator.js"
import { extractMemories } from "./memory/extractor.js"
import { buildMemoryContextBlock, hashProjectPath } from "./hooks/session-hooks.js"
import {
  createMemoryDigestTool,
  createMemoryApproveTool,
  createMemoryForgetTool,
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
  const digest = createMemoryDigestTool(store)
  const approve = createMemoryApproveTool(store)
  const forget = createMemoryForgetTool(store)
  const search = createMemorySearchTool(store)

  return {
    tool: {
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
