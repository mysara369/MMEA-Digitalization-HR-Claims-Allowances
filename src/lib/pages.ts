// Which roles may open each signed-in page, and each role's home page. Shared
// by the server (which enforces it) and the pages (which only display it), so
// it holds no data and imports nothing from the server.

/** Same values as the `role` enum in src/db/schema.ts (a test keeps them equal). */
export const ROLES = ['applicant', 'verifier', 'approver', 'finance', 'management', 'auditor', 'admin'] as const
export type Role = (typeof ROLES)[number]

/** Each role's home page (ticket 3 done-check: every account lands on its role's home). */
export const HOME_BY_ROLE: Record<Role, GuardedPage> = {
  verifier: '/queue',
  approver: '/queue',
  finance: '/queue',
  management: '/dashboard',
  auditor: '/audit',
  admin: '/admin',
  applicant: '/applications',
}

/** Work first, then oversight, then own applications. */
export const HOME_PRIORITY: readonly Role[] = ['verifier', 'approver', 'finance', 'management', 'auditor', 'admin', 'applicant']

export const PAGE_ROLES = {
  '/applications': ['applicant'],
  '/queue': ['verifier', 'approver', 'finance'],
  '/dashboard': ['management'],
  '/audit': ['auditor'],
  '/admin': ['admin'],
  /** Services and guidelines (ticket 5): every signed-in role. */
  '/services': ROLES,
} as const satisfies Record<string, readonly Role[]>

export type GuardedPage = keyof typeof PAGE_ROLES
export const GUARDED_PAGES = Object.keys(PAGE_ROLES) as [GuardedPage, ...GuardedPage[]]
