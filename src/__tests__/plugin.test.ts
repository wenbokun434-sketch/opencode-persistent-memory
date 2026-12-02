import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import type { Plugin } from "@opencode-ai/plugin"
import plugin from "../index.js"
import { authResolver } from "../security/auth-resolver.js"
import { RuvectorStore } from "../storage/ruvector-store.js"

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it("通过插件钩子提取、去重、审批、搜索、注入和遗忘记忆", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencode-memory-flow-"))
  try {
    vi.stubEnv("OPENCODE_MEMORY_STORE_PATH", root)
    vi.stubEnv("OPENCODE_MEMORY_PROVIDER", "openai")
    vi.spyOn(RuvectorStore.prototype, "initialize").mockRejectedValue(new Error("test JSON fallback"))
    const authPath = join(root, "auth.json")
    await writeFile(authPath, JSON.stringify({ openai: { key: "test-key" } }))
    vi.spyOn(authResolver, "resolveAuthPaths").mockReturnValue([authPath])
    expect(authResolver.loadCredentials()).toHaveLength(1)

    const memory = {
      entity: "项目构建",
      relation: "使用",
      value: "TypeScript",
      entityType: "decision",
      scope: "project",
      confidence: 0.9,
      source: "tool output",
    }
    const content = JSON.stringify([
      null,
      memory,
      { ...memory, scope: "session", value: "仅本轮" },
      { ...memory, scope: "global", value: "全局规范" },
      { ...memory, value: [] },
    ])
    const fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content } }] }),
    })
    vi.stubGlobal("fetch", fetch)

    const project = await plugin.server({
      directory: join(root, "project"),
    } as Parameters<Plugin>[0])
    const other = await plugin.server({
      directory: join(root, "other"),
    } as Parameters<Plugin>[0])
    const context = {} as Parameters<NonNullable<typeof project.tool>[string]["execute"]>[1]
    const tool = project.tool!
    const after = project["tool.execute.after"]!
    const beforeModel = project["experimental.chat.system.transform"]!
    const request = { sessionID: "ses_example" } as Parameters<typeof beforeModel>[0]
    const system = { system: ["base"] }

    await Promise.all(Array.from({ length: 2 }, () => after(
      { tool: "write", args: { name: "sample.ts" }, sessionID: "ses_example", callID: "call_example" },
      { title: "example", output: "ok", metadata: {} },
    )))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetch.mock.calls[0][1].body)).not.toHaveProperty("tools")
    expect(await tool.memory_digest.execute({}, context)).toContain("共 2 条")
    expect(await tool.memory_search.execute({ query: "typescript" }, context)).toContain("未找到")
    await beforeModel(request, system)
    expect(system.system).toEqual(["base"])

    expect(await tool.memory_approve.execute({ ids: "  " }, context)).toContain("请提供")
    expect(await tool.memory_approve.execute({ ids: "ALL" }, context)).toContain("激活 2 条")
    expect(await tool.memory_search.execute({ query: "构建 typescript" }, context)).toContain("TypeScript")
    expect(await other.tool!.memory_search.execute({ query: "typescript" }, context)).toContain("未找到")
    expect(await other.tool!.memory_search.execute({ query: "全局" }, context)).toContain("全局规范")
    await beforeModel(request, system)
    expect(system.system[1]).toContain("TypeScript")
    expect(system.system[1]).not.toContain("仅本轮")

    const persisted = JSON.parse(await readFile(join(root, "vectorvault_memories.json"), "utf-8"))
    const id = persisted.find((entry: { record: { value: string } }) => entry.record.value === "TypeScript").id
    expect(await tool.memory_forget.execute({ id: id.slice(-8) }, context)).toContain("已标记")
    const nextSystem = { system: [] as string[] }
    await beforeModel(request, nextSystem)
    expect(nextSystem.system[0]).toContain("全局规范")
    expect(nextSystem.system[0]).not.toContain("TypeScript")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
