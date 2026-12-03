/**
 * Fails if any VITE_ variable looks like a secret (ticket 0, AGENTS.md).
 * Anything prefixed VITE_ is shipped to every browser, so it must never hold
 * a password, token, key or connection string.
 *
 * Checks: VITE_ names used in source, VITE_ entries in .env files, and VITE_
 * variables in the current process environment (so a Vercel build fails too).
 * Run: node scripts/check-vite-secrets.ts
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

export interface Issue {
  where: string
  name: string
  reason: string
}

const SECRET_NAME = /(SECRET|TOKEN|PASSWORD|PASSWD|PWD|PRIVATE|API_?KEY|ACCESS_?KEY|_KEY$|^VITE_KEY|DATABASE|DB_URL|POSTGRES|CONNECTION|CREDENTIAL|SESSION|COOKIE|SALT|SIGNING|BLOB|NEON)/i
const VITE_NAME = /\bVITE_[A-Z0-9_]+\b/g
const SKIP_DIRS = new Set(['node_modules', '.git', '.output', '.nitro', '.tanstack', '.vercel', 'dist', 'coverage', 'mockups', 'archive', 'fixtures', 'tests'])
const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|json|html)$/

export function looksLikeSecretValue(value: string): string | null {
  const v = value.trim().replace(/^['"]|['"]$/g, '')
  if (v === '') return null
  if (/^(postgres|postgresql|mysql|mongodb(\+srv)?|redis):\/\//i.test(v)) return 'value is a database connection string'
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i.test(v)) return 'value is a URL with a password in it'
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(v)) return 'value is a private key'
  if (/^(sk|rk|pk_live|sk_live|ghp|gho|github_pat|xox[abp]|npg|AKIA)[-_A-Za-z0-9]{8,}/.test(v)) return 'value has a known secret-token prefix'
  if (/^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./.test(v)) return 'value is a JWT'
  if (v.length >= 32 && /^[A-Za-z0-9+/=_-]+$/.test(v) && entropy(v) >= 3.5) return 'value is a long random-looking string'
  return null
}

function entropy(s: string): number {
  const counts = new Map<string, number>()
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let h = 0
  for (const n of counts.values()) {
    const p = n / s.length
    h -= p * Math.log2(p)
  }
  return h
}

export function checkName(name: string, where: string): Issue | null {
  const bare = name.replace(/^VITE_/, '')
  return SECRET_NAME.test(bare) ? { where, name, reason: 'name looks like a secret' } : null
}

export function checkEnvFile(text: string, where: string): Issue[] {
  const issues: Issue[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?(VITE_[A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(line)
    if (!m) continue
    const [, name = '', value = ''] = m
    const byName = checkName(name, where)
    if (byName) issues.push(byName)
    const reason = looksLikeSecretValue(value.replace(/\s+#.*$/, ''))
    if (reason) issues.push({ where, name, reason })
  }
  return issues
}

export function checkSource(text: string, where: string): Issue[] {
  const issues: Issue[] = []
  for (const name of new Set(text.match(VITE_NAME) ?? [])) {
    const issue = checkName(name, where)
    if (issue) issues.push(issue)
  }
  return issues
}

export function checkProcessEnv(env: Record<string, string | undefined>): Issue[] {
  const issues: Issue[] = []
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith('VITE_')) continue
    const byName = checkName(name, 'build environment')
    if (byName) issues.push(byName)
    const reason = value ? looksLikeSecretValue(value) : null
    if (reason) issues.push({ where: 'build environment', name, reason })
  }
  return issues
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue
    const path = join(dir, entry)
    const st = statSync(path)
    if (st.isDirectory()) walk(path, out)
    else out.push(path)
  }
  return out
}

export function scanRepo(root: string, env: Record<string, string | undefined>): Issue[] {
  const issues: Issue[] = []
  for (const file of walk(root)) {
    const rel = relative(root, file)
    const base = rel.split(/[\\/]/).pop() ?? ''
    if (rel === 'scripts/check-vite-secrets.ts') continue
    if (base === '.env' || base.startsWith('.env.')) issues.push(...checkEnvFile(readFileSync(file, 'utf8'), rel))
    else if (SOURCE_EXT.test(base) && base !== 'package-lock.json') issues.push(...checkSource(readFileSync(file, 'utf8'), rel))
  }
  issues.push(...checkProcessEnv(env))
  return issues
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const issues = scanRepo(process.cwd(), process.env)
  if (issues.length > 0) {
    console.error('VITE_ secret check failed. VITE_ variables are sent to every browser:')
    // Print names and reasons only, never the values.
    for (const i of issues) console.error(`  ${i.where}: ${i.name}: ${i.reason}`)
    console.error('Move the value to a server-only variable (no VITE_ prefix) and read it in server code.')
    process.exit(1)
  }
  console.log('VITE_ secret check passed.')
}
