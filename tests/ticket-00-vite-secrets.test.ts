import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { checkProcessEnv, checkSource, looksLikeSecretValue, scanRepo } from '../scripts/check-vite-secrets'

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

describe('ticket 0: VITE_ secret check, review fixes', () => {
  it('scans nested folders named like skipped root folders (src/archive, src/tests)', () => {
    const issues = scanRepo(join(fixtures, 'nested-repo'), {})
    expect(issues.map((i) => i.where).sort()).toEqual(['src/archive/old.ts', 'src/tests/helper.ts'])
  })

  it('catches lowercase VITE_ names in source', () => {
    expect(checkSource('import.meta.env.VITE_api_token', 'x.ts').map((i) => i.name)).toEqual(['VITE_api_token'])
  })

  it('ignores Vercel system VITE_VERCEL_* variables in the build environment, e.g. a commit SHA', () => {
    const sha = 'a'.repeat(8) + '0123456789abcdef0123456789abcdef'
    expect(checkProcessEnv({ VITE_VERCEL_GIT_COMMIT_SHA: sha, VITE_VERCEL_ENV: 'preview' })).toEqual([])
  })

  it('still flags a VITE_VERCEL_* secret if source code references it', () => {
    expect(checkSource('import.meta.env.VITE_VERCEL_AUTOMATION_BYPASS_SECRET', 'x.ts')).toHaveLength(1)
  })

  it('flags a changed envPrefix in vite.config.ts', () => {
    expect(checkSource("export default { envPrefix: 'APP_' }", 'vite.config.ts').map((i) => i.name)).toEqual(['envPrefix'])
  })

  it('the CLI really scans: it exits non-zero on a leaky repo (no silent pass)', () => {
    const script = join(import.meta.dirname, '..', 'scripts', 'check-vite-secrets.ts')
    const run = spawnSync(process.execPath, [script], { cwd: join(fixtures, 'leaky-repo'), env: { PATH: process.env.PATH }, encoding: 'utf8' })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('VITE_DATABASE_URL')
    expect(run.stderr).not.toContain('not-a-real-password')
    const clean = spawnSync(process.execPath, [script], { cwd: join(fixtures, 'clean-repo'), env: { PATH: process.env.PATH }, encoding: 'utf8' })
    expect(clean.status).toBe(0)
  })
})
