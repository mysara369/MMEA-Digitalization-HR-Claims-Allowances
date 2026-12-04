// The one personnel adapter interface (ARCHITECTURE §2.2). Domain code depends
// on this and nothing else, so the mock can be swapped for a real HRMIS
// adapter with no change to the domain.
//
// Read-only by design: there is no create, update or delete method, because
// eHARMONY never writes to HRMIS (BRIEF, rule "never writes to an external
// system"). Field names follow docs/data-dictionary.md.

export interface Personnel {
  serviceNo: string
  fullName: string
  /** Responsibility centre code, e.g. RC20. */
  rcCode: string
  grade: string | null
  post: string | null
}

export type DependantRelationship = 'spouse' | 'child'

/** Read on demand from the HRMIS family record; never stored by eHARMONY. */
export interface Dependant {
  dependantId: string
  fullName: string
  relationship: DependantRelationship
}

export interface PersonnelSource {
  /** Written to `personnel_ref.source` on refresh, e.g. "mock-hrmis". */
  readonly sourceName: string
  /** `null` when HRMIS has no such officer. */
  getByServiceNo(serviceNo: string): Promise<Personnel | null>
  /** `null` when HRMIS has no such responsibility centre. */
  listByRc(rcCode: string): Promise<Personnel[] | null>
  /** `null` when HRMIS has no such officer; `[]` when the officer has no dependants. */
  getDependants(serviceNo: string): Promise<Dependant[] | null>
}

/**
 * HRMIS could not be reached or sent something we don't understand. The
 * message is generic on purpose: it never carries a response body, which may
 * contain personal data.
 */
export class PersonnelSourceError extends Error {
  constructor(
    readonly reason: 'unavailable' | 'unauthorized' | 'bad_response',
    readonly status?: number,
  ) {
    super(`Personnel source error: ${reason}${status ? ` (HTTP ${status})` : ''}`)
    this.name = 'PersonnelSourceError'
  }
}
