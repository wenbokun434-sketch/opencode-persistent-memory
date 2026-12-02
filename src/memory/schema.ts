/**
 * 记忆实体 Schema — 跨会话持久记忆的核心数据结构
 */
export type MemoryScope = "session" | "project" | "global"

export const MEMORY_STATUSES = ["PENDING", "ACTIVE", "INVALID"] as const
export type MemoryStatus = (typeof MEMORY_STATUSES)[number]

export const MEMORY_ENTITY_TYPES = [
  "preference",
  "architecture",
  "error_solution",
  "convention",
  "decision",
  "fact",
] as const
export type MemoryEntityType = (typeof MEMORY_ENTITY_TYPES)[number]

export interface MemoryRecord {
  id: string
  entity: string
  relation: string
  value: string
  entityType: MemoryEntityType
  scope: MemoryScope
  projectId: string
  status: MemoryStatus
  confidence: number
  source: string
  timestamp: number
  pendingSince?: number
  lastAccessed: number
  vector?: number[]
}

export interface MemoryQueryResult {
  record: MemoryRecord
  similarity: number
  weightedScore: number
  daysSinceAccess: number
}

export interface ExtractionInput {
  messages: Array<{ role: string; content: string }>
  projectId: string
  directory: string
}

export interface ExtractionOutput {
  memories: Array<{
    entity: string
    relation: string
    value: string
    entityType: MemoryEntityType
    scope: MemoryScope
    confidence: number
    source: string
  }>
}

export const TIME_DECAY_LAMBDA = 0.0231

export const FORGETTING_WEIGHT_THRESHOLD = 0.65

export function computeWeightedScore(
  similarity: number,
  daysSinceAccess: number,
): number {
  return similarity * Math.exp(-TIME_DECAY_LAMBDA * daysSinceAccess)
}

import { randomUUID } from "node:crypto"

export function generateMemoryId(): string {
  return `mem_${randomUUID().replace(/-/g, "").slice(0, 16)}`
}
