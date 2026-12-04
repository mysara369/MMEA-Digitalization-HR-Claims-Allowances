/**
 * Fails if any VITE_ variable looks like a secret (ticket 0, AGENTS.md).
 * Anything prefixed VITE_ is shipped to every browser, so it must never hold
 * a password, token, key or connection string.
 *
 * Checks: VITE_ names used in source, VITE_ entries in .env files, and VITE_
 * variables in the current process environment (so a Vercel build fails too).
 * Run: node scripts/check-vite-secrets.ts
 */
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export interface Issue {
  where: string
  name: string
  reason: string
}

const SECRET_NAME = /(SECRET|TOKEN|PASSWORD|PASSWD|PWD|PRIVATE|API_?KEY|ACCESS_?KEY|_KEY$|^VITE_KEY|DATABASE|DB_URL|POSTGRES|CONNECTION|CREDENTIAL|SESSION|COOKIE|SALT|SIGNING|BLOB|NEON)/i
const VITE_NAME = /\bVITE_[A-Za-z0-9_]+\b/g
// Skipped at any depth: tool output and dependencies.
const SKIP_ANYWHERE = new Set(['node_modules', '.git', '.output', '.nitro', '.tanstack', '.vercel', 'dist', 'coverage'])
// Skipped only at the repo root: static mockups, archived docs, and tests (whose fixtures are fake leaks on purpose).
const SKIP_AT_ROOT = new Set(['mockups', 'archive', 'tests'])
/**
 * Public VITE_ names reviewed by a person and allowed despite a secret-looking
 * name. Add a name here only in a reviewed PR, with a comment saying why.
 */
const ALLOW = new Set<string>([])
// Vercel sets VITE_VERCEL_* system variables in the build for Vite-based apps.
// Vite only ships a variable that source code references, and the source scan
// still checks any VITE_VERCEL_* name the code uses.
const VERCEL_SYSTEM = /^VITE_VERCEL_/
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
  if (ALLOW.has(name)) return null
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
  if (/^vite\.config\.[cm]?[jt]s$/.test(where.split(/[\\/]/).pop() ?? '') && /\benvPrefix\b/.test(text)) {
    issues.push({ where, name: 'envPrefix', reason: 'changing which variables reach the browser needs a reviewed change to this check' })
  }
  for (const name of new Set(text.match(VITE_NAME) ?? [])) {
    const issue = checkName(name, where)
    if (issue) issues.push(issue)
  }
  return issues
}

export function checkProcessEnv(env: Record<string, string | undefined>): Issue[] {
  const issues: Issue[] = []
  for (const [name, value] of Object.entries(env)) {
    if (!name.toUpperCase().startsWith('VITE_') || VERCEL_SYSTEM.test(name)) continue
    const byName = checkName(name, 'build environment')
    if (byName) issues.push(byName)
    const reason = value ? looksLikeSecretValue(value) : null
    if (reason) issues.push({ where: 'build environment', name, reason })
  }
  return issues
}

function walk(dir: string, atRoot: boolean, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_ANYWHERE.has(entry) || (atRoot && SKIP_AT_ROOT.has(entry))) continue
    const path = join(dir, entry)
    const st = lstatSync(path)
    if (st.isSymbolicLink()) continue
    if (st.isDirectory()) walk(path, false, out)
    else if (st.isFile()) out.push(path)
  }
  return out
}

export function scanRepo(root: string, env: Record<string, string | undefined>): Issue[] {
  const issues: Issue[] = []
  for (const file of walk(root, true)) {
    const rel = relative(root, file)
    const base = rel.split(/[\\/]/).pop() ?? ''
    if (rel === 'scripts/check-vite-secrets.ts') continue
    if (base === '.env' || base.startsWith('.env.')) issues.push(...checkEnvFile(readFileSync(file, 'utf8'), rel))
    else if (SOURCE_EXT.test(base) && base !== 'package-lock.json') issues.push(...checkSource(readFileSync(file, 'utf8'), rel))
  }
  issues.push(...checkProcessEnv(env))
  return issues
}

const invokedPath = process.argv[1]
if (invokedPath && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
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
