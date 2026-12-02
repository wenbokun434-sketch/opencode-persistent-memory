import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { IMemoryStore, SearchOptions, StorageConfig } from "./interface.js"
import type { MemoryRecord, MemoryQueryResult } from "../memory/schema.js"
import { computeWeightedScore, generateMemoryId } from "../memory/schema.js"

interface VaultRecord {
  id: string
  record: MemoryRecord
  vector: number[]
}

export class VectorvaultStore implements IMemoryStore {
  private records = new Map<string, VaultRecord>()
  private projectId = "default"
  private filePath: string | undefined
  private pendingWrite: Promise<void> = Promise.resolve()

  async initialize(config: StorageConfig): Promise<void> {
    const path = join(config.storePath, "vectorvault_memories.json")
    let raw: string | undefined
    try {
      raw = await readFile(path, "utf-8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }

    const data: unknown = raw === undefined ? [] : JSON.parse(raw)
    if (!Array.isArray(data) || data.some((entry) =>
      !entry || typeof entry.id !== "string" || !entry.record ||
      typeof entry.record !== "object" || Array.isArray(entry.record))) {
      throw new Error(`[VectorvaultStore] 记忆文件格式无效: ${path}`)
    }

    const entries = data as VaultRecord[]
    this.records = new Map(entries.map((entry) => [entry.id, {
      id: entry.id,
      record: { ...entry.record, id: entry.id },
      vector: Array.isArray(entry.vector) ? entry.vector : entry.record.vector ?? [],
    }]))
    this.projectId = config.projectId ?? "default"
    this.filePath = path
    console.log("[VectorvaultStore] JSON 存储已就绪")
  }

  async insert(record: MemoryRecord): Promise<string> {
    const id = record.id || generateMemoryId()
    await this.commit((records) => records.set(id, {
      id,
      record: { ...record, id },
      vector: record.vector ?? [],
    }))
    return id
  }

  async search(options: SearchOptions): Promise<MemoryQueryResult[]> {
    this.ensureInit()
    const projectId = options.projectId ?? this.projectId
    const candidates: MemoryQueryResult[] = []
    const now = Date.now()

    for (const { record, vector } of this.records.values()) {
      if (options.status && record.status !== options.status) continue
      if (options.scope && record.scope !== options.scope) continue
      if (options.minConfidence !== undefined && record.confidence < options.minConfidence) continue
      if (record.scope !== "global" && record.projectId !== projectId) continue
      const similarity = this.cosineSimilarity(options.vector, vector)
      const daysSinceAccess = (now - record.lastAccessed) / 86_400_000
      candidates.push({
        record,
        similarity,
        weightedScore: computeWeightedScore(similarity, daysSinceAccess),
        daysSinceAccess,
      })
    }

    return candidates.sort((a, b) => b.similarity - a.similarity).slice(0, options.limit ?? 10)
  }

  async update(id: string, updates: Partial<MemoryRecord>): Promise<void> {
    await this.commit((records) => {
      const entry = records.get(id)
      if (!entry) throw new Error(`记录不存在: ${id}`)
      records.set(id, {
        id,
        record: { ...entry.record, ...updates, id },
        vector: updates.vector ?? entry.vector,
      })
    })
  }

  async delete(id: string): Promise<void> {
    await this.commit((records) => records.delete(id))
  }

  async markInvalid(id: string): Promise<void> {
    await this.update(id, { status: "INVALID" })
  }

  async listByStatus(status: string | readonly string[], projectId?: string): Promise<MemoryRecord[]> {
    this.ensureInit()
    const statuses = typeof status === "string" ? [status] : status
    const results: MemoryRecord[] = []
    for (const { record } of this.records.values()) {
      if (!statuses.includes(record.status)) continue
      if (projectId && record.projectId !== projectId && record.scope !== "global") continue
      results.push(record)
    }
    return results
  }

  async countByProject(projectId: string): Promise<number> {
    this.ensureInit()
    let count = 0
    for (const { record } of this.records.values()) {
      if (record.projectId === projectId) count++
    }
    return count
  }

  async close(): Promise<void> {
    await this.pendingWrite
    this.records.clear()
    this.filePath = undefined
  }

  private cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length || a.length === 0) return 0
    let dot = 0
    let na = 0
    let nb = 0
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i]
      na += a[i] * a[i]
      nb += b[i] * b[i]
    }
    const denom = Math.sqrt(na) * Math.sqrt(nb)
    return denom === 0 ? 0 : dot / denom
  }

  private commit(change: (records: Map<string, VaultRecord>) => void): Promise<void> {
    const write = this.pendingWrite.then(async () => {
      const path = this.ensureInit()
      const records = new Map(this.records)
      change(records)
      const temporary = `${path}.${randomUUID()}.tmp`
      await mkdir(dirname(path), { recursive: true })
      try {
        await writeFile(temporary, JSON.stringify([...records.values()], null, 2), {
          encoding: "utf-8",
          flag: "wx",
          mode: 0o600,
        })
        await rename(temporary, path)
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined)
        throw error
      }
      this.records = records
    })
    this.pendingWrite = write.catch(() => undefined)
    return write
  }

  private ensureInit(): string {
    if (!this.filePath) throw new Error("存储未初始化")
    return this.filePath
  }
}
