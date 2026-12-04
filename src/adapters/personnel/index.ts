// Picks the personnel source for this deployment. The pilot only has the mock;
// a real HRMIS adapter is added here later, and nothing else changes.
import { readServerEnv } from '../../server/env.ts'
import { MockHrmisAdapter } from './mock-hrmis-adapter.ts'
import type { PersonnelSource } from './personnel-source.ts'

export type { Dependant, DependantRelationship, Personnel, PersonnelSource } from './personnel-source.ts'
export { PersonnelSourceError } from './personnel-source.ts'

/** Where the adapter finds HRMIS: HRMIS_BASE_URL, else this deployment's own mock. */
export function hrmisBaseUrl(source: Record<string, string | undefined> = process.env): string {
  const env = readServerEnv(source)
  if (env.HRMIS_BASE_URL) return env.HRMIS_BASE_URL
  if (env.VERCEL_URL) return `https://${env.VERCEL_URL}/mock-hrmis/v1`
  return 'http://localhost:3000/mock-hrmis/v1'
}

export function createPersonnelSource(source: Record<string, string | undefined> = process.env): PersonnelSource {
  const env = readServerEnv(source)
  return new MockHrmisAdapter({ baseUrl: hrmisBaseUrl(source), apiKey: env.HRMIS_API_KEY })
}
