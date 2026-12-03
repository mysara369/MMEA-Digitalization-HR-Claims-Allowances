import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { checkProcessEnv, looksLikeSecretValue, scanRepo } from '../scripts/check-vite-secrets'

const fixtures = join(import.meta.dirname, 'fixtures')

describe('ticket 0: VITE_ secret check', () => {
  it('main path: passes a repo whose VITE_ variables are public config', () => {
    expect(scanRepo(join(fixtures, 'clean-repo'), {})).toEqual([])
  })

  it('failure path: flags secret-looking VITE_ names and values in env files and source', () => {
    const issues = scanRepo(join(fixtures, 'leaky-repo'), {})
    const flagged = issues.map((i) => `${i.name}: ${i.reason}`)
    expect(flagged).toContain('VITE_DATABASE_URL: name looks like a secret')
    expect(flagged).toContain('VITE_DATABASE_URL: value is a database connection string')
    expect(flagged).toContain('VITE_BANNER: value is a long random-looking string')
    expect(flagged).toContain('VITE_UPLOAD_TOKEN: name looks like a secret')
    expect(flagged.some((f) => f.startsWith('VITE_APP_NAME'))).toBe(false)
  })

  it('failure path: flags a secret set as a VITE_ variable in the build environment (e.g. on Vercel)', () => {
    const issues = checkProcessEnv({ VITE_API_SECRET: 'x', VITE_TITLE: 'eHARMONY', DATABASE_URL: 'postgres://u:p@h/d' })
    expect(issues.map((i) => i.name)).toEqual(['VITE_API_SECRET'])
  })

  it('never reports the secret value itself', () => {
    const issues = scanRepo(join(fixtures, 'leaky-repo'), {})
    expect(JSON.stringify(issues)).not.toContain('not-a-real-password')
  })

  it('does not flag ordinary short values', () => {
    expect(looksLikeSecretValue('eHARMONY pilot')).toBeNull()
    expect(looksLikeSecretValue('https://eharmony-pilot.vercel.app')).toBeNull()
  })
})
