import { readServerEnv } from '../server/env.ts'
import type { MockHrmisConfig } from './handler.ts'

/** On Vercel (preview or pilot) the mock serves nothing until HRMIS_API_KEY is set. */
export function mockHrmisConfig(source: Record<string, string | undefined> = process.env): MockHrmisConfig {
  const env = readServerEnv(source)
  return { apiKey: env.HRMIS_API_KEY, requireKey: env.VERCEL_ENV !== undefined && env.VERCEL_ENV !== 'development' }
}
