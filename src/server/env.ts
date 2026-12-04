import { z } from 'zod'

/**
 * Server-only environment. Read per request, never at module scope, and never
 * from the browser. Secrets must never use the VITE_ prefix (AGENTS.md).
 */
const serverEnvSchema = z.object({
  DATABASE_URL: z
    .string()
    .trim()
    .refine((v) => v === '' || /^postgres(ql)?:\/\//.test(v), 'DATABASE_URL must be a postgres:// URL')
    .optional()
    .transform((v) => (v ? v : undefined)),
  VERCEL_ENV: z.enum(['production', 'preview', 'development']).optional(),
  VERCEL_GIT_COMMIT_SHA: z.string().optional(),
  VERCEL_GIT_COMMIT_REF: z.string().optional(),
  /** Deployment host Vercel sets (no scheme). The adapter's default HRMIS base URL. */
  VERCEL_URL: z.string().optional(),
  /** Personnel source (ARCHITECTURE §2.2). Unset: this deployment's own mock at /mock-hrmis/v1. */
  HRMIS_BASE_URL: z
    .string()
    .trim()
    .refine((v) => v === '' || /^https?:\/\//.test(v), 'HRMIS_BASE_URL must be an http(s) URL')
    .optional()
    .transform((v) => (v ? v : undefined)),
  /** Shared key between the adapter and the mock HRMIS. Required on Vercel (preview and pilot). */
  HRMIS_API_KEY: z
    .string()
    .trim()
    .refine((v) => v === '' || v.length >= 32, 'HRMIS_API_KEY must be at least 32 characters')
    .optional()
    .transform((v) => (v ? v : undefined)),
})

export type ServerEnv = z.infer<typeof serverEnvSchema>

export function readServerEnv(source: Record<string, string | undefined> = process.env): ServerEnv {
  return serverEnvSchema.parse(source)
}
