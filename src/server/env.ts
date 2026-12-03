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
  APP_ENV: z.string().trim().optional(),
  VERCEL_ENV: z.enum(['production', 'preview', 'development']).optional(),
  VERCEL_GIT_COMMIT_SHA: z.string().optional(),
  VERCEL_GIT_COMMIT_REF: z.string().optional(),
  VERCEL_DEPLOYMENT_ID: z.string().optional(),
})

export type ServerEnv = z.infer<typeof serverEnvSchema>

export function readServerEnv(source: Record<string, string | undefined> = process.env): ServerEnv {
  return serverEnvSchema.parse(source)
}
