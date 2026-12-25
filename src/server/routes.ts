// The routes (ordered steps) of several rule versions at once, for lists.
import { inArray } from 'drizzle-orm'
import * as schema from '../db/schema.ts'
import type { AppDb } from './rate-limit.ts'
import type { StepLike } from './step-access.ts'

/** Loads the steps of these versions in one query; returns a lookup by version id. */
export async function routesOf(db: AppDb, versionIds: readonly (string | null)[]): Promise<(id: string | null) => StepLike[]> {
  const ids = [...new Set(versionIds.filter((id) => id !== null))]
  const rs = schema.routeSteps
  const steps = ids.length ? await db.select({ ruleVersionId: rs.ruleVersionId, stepOrder: rs.stepOrder, role: rs.role }).from(rs).where(inArray(rs.ruleVersionId, ids)) : []
  return (id) => steps.filter((s) => s.ruleVersionId === id)
}
