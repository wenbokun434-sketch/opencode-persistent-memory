import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Plugin } from "@opencode-ai/plugin"
import { afterEach, expect, it, vi } from "vitest"
import plugin from "../index.js"
import { hashProjectPath } from "../hooks/session-hooks.js"
import type { MemoryRecord } from "../memory/schema.js"
import { RuvectorStore } from "../storage/ruvector-store.js"

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it("手动添加、分页查看和恢复记忆都遵循项目隔离和审批要求", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencode-memory-management-"))
  try {
    const project = join(root, "project")
    const otherProject = join(root, "other")
    const oldTime = Date.now() - 120 * 24 * 60 * 60 * 1000
    const expired: MemoryRecord = {
      id: "mem_expired_abcdef12",
      entity: "依赖安装",
      relation: "使用",
      value: "pnpm",
      entityType: "convention",
      scope: "project",
      projectId: hashProjectPath(project),
      status: "ACTIVE",
      confidence: 0.9,
      source: "legacy",
      timestamp: oldTime,
      lastAccessed: oldTime,
    }
    const forgotten: MemoryRecord = {
      ...expired,
      id: "mem_forgotten_abcdef12",
      status: "INVALID",
    }
    const foreign: MemoryRecord = {
      ...forgotten,
      id: "mem_foreign",
      value: "private to other project",
      projectId: hashProjectPath(otherProject),
    }
    const storeFile = join(root, "vectorvault_memories.json")
    await writeFile(storeFile, JSON.stringify([expired, forgotten, foreign].map((record) => ({
      id: record.id,
      record,
      vector: [],
    }))))

    vi.stubEnv("OPENCODE_MEMORY_STORE_PATH", root)
    vi.spyOn(RuvectorStore.prototype, "initialize").mockRejectedValue(new Error("test JSON fallback"))
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    const hooks = await plugin.server({ directory: project } as Parameters<Plugin>[0])
    const other = await plugin.server({ directory: otherProject } as Parameters<Plugin>[0])
    const tools = hooks.tool!
    const context = {} as Parameters<(typeof tools)[string]["execute"]>[1]
    const beforeModel = hooks["experimental.chat.system.transform"]!
    const request = { sessionID: "ses_management" } as Parameters<typeof beforeModel>[0]

    expect(await tools.memory_list.execute({}, context)).toContain("没有符合条件")
    const firstPage = await tools.memory_list.execute({ status: "INVALID", limit: 1 }, context)
    expect(firstPage).toContain(expired.id)
    expect(firstPage).toContain("共 2 条")
    expect(firstPage).toContain("offset=1")
    const secondPage = await tools.memory_list.execute({ status: "INVALID", offset: 1 }, context)
    expect(secondPage).toContain(forgotten.id)
    expect(secondPage).not.toContain(foreign.id)
    expect(await tools.memory_restore.execute({ id: "abcdef12" }, context)).toContain("匹配多条")
    expect(await tools.memory_restore.execute({ id: foreign.id }, context)).toContain("未找到")

    expect(await tools.memory_restore.execute({ id: expired.id }, context)).toContain("恢复到待审批")
    expect(await tools.memory_restore.execute({ id: forgotten.id }, context)).toContain(expired.id)
    expect(await tools.memory_search.execute({ query: "pnpm" }, context)).toContain("未找到")
    const pendingSystem = { system: [] as string[] }
    await beforeModel(request, pendingSystem)
    expect(pendingSystem.system).toEqual([])
    const restored = (JSON.parse(await readFile(storeFile, "utf-8")) as Array<{ record: MemoryRecord }>)
      .find(({ record }) => record.id === expired.id)?.record
    expect(restored).toMatchObject({ id: expired.id, timestamp: oldTime, status: "PENDING" })
    expect(restored?.pendingSince).toBeGreaterThan(oldTime)
    expect(await tools.memory_approve.execute({ ids: expired.id }, context)).toContain("激活 1 条")
    expect(await tools.memory_search.execute({ query: "PNPM" }, context)).toContain(expired.id)
    const activeSystem = { system: [] as string[] }
    await beforeModel(request, activeSystem)
    expect(activeSystem.system.join(" ")).toContain("pnpm")

    const manual = { entity: "文档", relation: "使用", value: "Markdown" }
    const results = await Promise.all([
      tools.memory_add.execute(manual, context),
      tools.memory_add.execute({ ...manual, entity: " 文档 " }, context),
    ])
    expect(results.filter((result) => String(result).includes("已将记忆"))).toHaveLength(1)
    expect(await tools.memory_add.execute({ ...manual, scope: "global" }, context)).toContain("（global）")
    const pending = await tools.memory_list.execute({ status: "PENDING", scope: "project", query: "markdown 文档" }, context)
    expect(pending).toContain("共 1 条")
    expect(await other.tool!.memory_list.execute({ status: "PENDING", query: "Markdown" }, context)).toContain("| global |")
    expect(await other.tool!.memory_list.execute({ status: "PENDING", scope: "project" }, context)).toContain("没有符合条件")
    expect(await tools.memory_restore.execute({ id: expired.id }, context)).toContain("ACTIVE")
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
