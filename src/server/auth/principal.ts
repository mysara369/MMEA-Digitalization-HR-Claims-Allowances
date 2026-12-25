// Who is signed in and what they may do (ARCHITECTURE §5: roles are decided in
// `role_assignments`, not in screens). Loaded fresh on every request.
import { and, eq } from 'drizzle-orm'
import * as schema from '../../db/schema.ts'
import type { AppDb } from '../rate-limit.ts'

import { HOME_BY_ROLE, HOME_PRIORITY, type Role } from '../../lib/pages.ts'

export type { Role }

export interface RoleAssignment {
  role: Role
  /** Null means every RC. */
  rcId: number | null
  /** Null means every service. */
  serviceId: number | null
}

export interface Principal {
  userId: string
  serviceNo: string
  fullName: string
  /** The officer's own RC, from the read-only HRMIS copy. */
  rcId: number
  roles: RoleAssignment[]
}

/** The active user with this id and their role assignments, or null. */
export async function loadPrincipal(db: AppDb, userId: string): Promise<Principal | null> {
  const [u] = await db
    .select({ userId: schema.users.id, serviceNo: schema.users.serviceNo, fullName: schema.personnelRef.fullName, rcId: schema.personnelRef.rcId })
    .from(schema.users)
    .innerJoin(schema.personnelRef, eq(schema.personnelRef.serviceNo, schema.users.serviceNo))
    .where(and(eq(schema.users.id, userId), eq(schema.users.isActive, true)))
  if (!u) return null
  const roles = await db
    .select({ role: schema.roleAssignments.role, rcId: schema.roleAssignments.rcId, serviceId: schema.roleAssignments.serviceId })
    .from(schema.roleAssignments)
    .where(eq(schema.roleAssignments.userId, userId))
  return { ...u, roles }
}

/** The active user linked to this identity-provider subject, or null. */
export async function findUserIdBySubject(db: AppDb, subject: string): Promise<string | null> {
  const [u] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(and(eq(schema.users.authSubject, subject), eq(schema.users.isActive, true)))
  return u?.id ?? null
}

export interface Scope {
  rcId?: number
  serviceId?: number
}

/**
 * Whether the principal holds `role` for `scope`. A scope field left out means
 * "any": use that only for lists the caller then filters by `scopesFor()`.
 * An assignment with a null RC or service covers every RC or service.
 */
export function hasRole(p: Pick<Principal, 'roles'>, role: Role, scope: Scope = {}): boolean {
  return p.roles.some(
    (a) =>
      a.role === role &&
      (scope.rcId === undefined || a.rcId === null || a.rcId === scope.rcId) &&
      (scope.serviceId === undefined || a.serviceId === null || a.serviceId === scope.serviceId),
  )
}

export function hasAnyRole(p: Principal, roles: readonly Role[], scope: Scope = {}): boolean {
  return roles.some((r) => hasRole(p, r, scope))
}

/** The RC and service scopes in which the principal holds `role` (for filtering lists). */
export function scopesFor(p: Principal, role: Role): RoleAssignment[] {
  return p.roles.filter((a) => a.role === role)
}

/** The page a user lands on after sign-in. Null if they hold no role (sign-in is refused). */
export function homePath(p: Principal): string | null {
  const role = HOME_PRIORITY.find((r) => hasRole(p, r))
  return role ? HOME_BY_ROLE[role] : null
}
