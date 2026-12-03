import { describe, expect, it } from 'vitest'
import { getHealth } from '~/server/health'
import pkg from '../package.json' with { type: 'json' }

const ok = async () => {}
const fail = async () => {
  throw new Error('password authentication failed for user "synthetic" at postgres://secret@host')
}

describe('ticket 0: health page data', () => {
  it('main path: a pilot deploy shows the build version, commit and a connected database', async () => {
    const h = await getHealth(
      {
        VERCEL_ENV: 'production',
        VERCEL_GIT_COMMIT_SHA: 'abcdef1234567890',
        VERCEL_GIT_COMMIT_REF: 'main',
        DATABASE_URL: 'postgres://synthetic@example.invalid/db',
      },
      ok,
    )
    expect(h).toMatchObject({ version: pkg.version, commit: 'abcdef1', branch: 'main', environment: 'pilot', database: 'ok' })
  })

  it('a preview deploy is labelled preview; local has no commit', async () => {
    expect((await getHealth({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_SHA: '1234567xyz' }, ok)).environment).toBe('preview')
    const local = await getHealth({}, ok)
    expect(local).toMatchObject({ environment: 'local', commit: 'local', database: 'not_configured' })
  })

  it('failure path: an unreachable database is reported without leaking the error or connection string', async () => {
    const h = await getHealth({ DATABASE_URL: 'postgres://synthetic:hunter2@example.invalid/db' }, fail)
    expect(h.database).toBe('unreachable')
    const body = JSON.stringify(h)
    expect(body).not.toContain('hunter2')
    expect(body).not.toContain('postgres://')
    expect(body).not.toContain('password authentication')
  })

  it('failure path: a malformed DATABASE_URL is refused by server env validation', async () => {
    await expect(getHealth({ DATABASE_URL: 'not-a-url' }, ok)).rejects.toThrow(/postgres/)
  })
})

describe('ticket 0: health probe timeout', () => {
  it('failure path: a hung database is reported unreachable after the timeout', async () => {
    const hang = () => new Promise<void>(() => {})
    const h = await getHealth({ DATABASE_URL: 'postgres://synthetic@example.invalid/db' }, hang, 50)
    expect(h.database).toBe('unreachable')
  })
})
