import type { ExtractionOutput, MemoryRecord } from "./schema.js"
import {
  FORGETTING_WEIGHT_THRESHOLD,
  computeWeightedScore,
  generateMemoryId,
} from "./schema.js"
import type { IMemoryStore } from "../storage/interface.js"

type ExtractedRecord = ExtractionOutput["memories"][number] & { projectId: string }

const DAY_MS = 24 * 60 * 60 * 1000

function memoryKey(record: ExtractedRecord): string {
  const fields = [record.entity, record.relation, record.value]
  return JSON.stringify([
    record.scope,
    record.scope === "global" ? null : record.projectId,
    ...fields.map((field) => typeof field === "string" ? field.trim().normalize() : null),
  ])
}

export function isExpired(memory: MemoryRecord, now = Date.now()): boolean {
  if (memory.status === "PENDING") {
    return now - memory.timestamp > 90 * DAY_MS
  }
  return memory.status === "ACTIVE" &&
    computeWeightedScore(1, (now - memory.lastAccessed) / DAY_MS) < FORGETTING_WEIGHT_THRESHOLD
}

export class MemoryConsolidator {
  private pendingWrite: Promise<unknown> = Promise.resolve()

  constructor(private readonly store: IMemoryStore) {}

  runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pendingWrite.then(operation)
    this.pendingWrite = result.catch(() => undefined)
    return result
  }

  consolidate(newRecords: ExtractedRecord[]): Promise<MemoryRecord[]> {
    return this.runExclusive(async () => {
      const seen = new Set<string>()
      const projects = new Set(newRecords.map((record) => record.projectId))
      for (const projectId of projects) {
        for (const status of ["PENDING", "ACTIVE"]) {
          for (const record of await this.store.listByStatus(status, projectId)) {
            if (!isExpired(record)) seen.add(memoryKey(record))
          }
        }
      }

      const inserted: MemoryRecord[] = []
      for (const record of newRecords) {
        const key = memoryKey(record)
        if (seen.has(key)) continue
        const now = Date.now()
        const pending: MemoryRecord = {
          ...record,
          id: generateMemoryId(),
          status: "PENDING",
          timestamp: now,
          lastAccessed: now,
        }
        await this.store.insert(pending)
        seen.add(key)
        inserted.push(pending)
      }
      return inserted
    })
  }

  applyTimeDecay(projectId: string): Promise<void> {
    return this.runExclusive(async () => {
      const now = Date.now()
      for (const status of ["ACTIVE", "PENDING"]) {
        for (const memory of await this.store.listByStatus(status, projectId)) {
          if (isExpired(memory, now)) {
            await this.store.markInvalid(memory.id)
          }
        }
      }
    })
  }
}
