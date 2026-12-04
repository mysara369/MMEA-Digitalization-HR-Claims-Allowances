// Stand-in for HRMIS, the System of Record (ARCHITECTURE §2.1). This is the
// mock's own data, not eHARMONY's: eHARMONY only ever reads it over HTTP
// through the personnel adapter.
//
// Synthetic data only (AGENTS.md): every service number starts `SYN-`, names
// are obvious placeholders, and there are no IC numbers, salaries, medical
// details or dates of birth. The dataset is generated deterministically, so
// every run and every test sees the same people.
import { SYNTHETIC_USERS, syntheticRcs } from '../db/seed.ts'

export type Relationship = 'spouse' | 'child'

export interface MockOfficer {
  serviceNo: string
  fullName: string
  rcCode: string
  grade: string
  post: string
}

export interface MockDependant {
  dependantId: string
  fullName: string
  relationship: Relationship
}

/** MMEA establishment size the pilot plans for (BRIEF): 5,600 personnel. */
export const MOCK_HEADCOUNT = 5600

const GRADES = ['SYN-G1', 'SYN-G2', 'SYN-G3', 'SYN-G4', 'SYN-G5', 'SYN-G6']
const POSTS = ['Synthetic boat crew', 'Synthetic enforcement officer', 'Synthetic clerk', 'Synthetic engineer', 'Synthetic HR officer', 'Synthetic logistics officer']

/** HQ 600, each state base 200, each remote station 120: 600 + 13×200 + 20×120 = 5,600. */
function headcountFor(locationType: string): number {
  return locationType === 'hq' ? 600 : locationType === 'state_base' ? 200 : 120
}

interface Dataset {
  officers: Map<string, MockOfficer>
  byRc: Map<string, MockOfficer[]>
  dependants: Map<string, MockDependant[]>
}

let cached: Dataset | undefined

function syntheticDependants(serviceNo: string, count: number): MockDependant[] {
  const tag = serviceNo.slice('SYN-'.length)
  const out: MockDependant[] = []
  for (let k = 1; k <= count; k++) {
    const relationship: Relationship = k === 1 ? 'spouse' : 'child'
    const fullName = relationship === 'spouse' ? `Pasangan Sintetik ${tag}` : `Anak Sintetik ${tag}-${k - 1}`
    out.push({ dependantId: `SYN-D-${tag}-${k}`, fullName, relationship })
  }
  return out
}

function build(): Dataset {
  const officers = new Map<string, MockOfficer>()
  const byRc = new Map<string, MockOfficer[]>()
  const dependants = new Map<string, MockDependant[]>()
  const add = (o: MockOfficer, dependantCount: number) => {
    officers.set(o.serviceNo, o)
    byRc.get(o.rcCode)!.push(o)
    dependants.set(o.serviceNo, syntheticDependants(o.serviceNo, dependantCount))
  }

  const rcs = syntheticRcs()
  for (const rc of rcs) byRc.set(rc.code, [])

  // The seeded test users exist in "HRMIS" too, with the same details, so a
  // refresh of personnel_ref is a no-op for them. Applicant A has a family
  // (for medical claims on a dependant, ticket 6); applicant B has none.
  for (const u of SYNTHETIC_USERS) {
    add({ serviceNo: u.serviceNo, fullName: u.fullName, rcCode: u.rc, grade: u.grade, post: u.post }, u.serviceNo === 'SYN-0001' ? 3 : 0)
  }

  let n = 1000
  for (const rc of rcs) {
    const target = headcountFor(rc.locationType)
    while (byRc.get(rc.code)!.length < target) {
      const serviceNo = `SYN-${n}`
      add(
        {
          serviceNo,
          fullName: `Pegawai Sintetik ${n}`,
          rcCode: rc.code,
          grade: GRADES[n % GRADES.length]!,
          post: POSTS[n % POSTS.length]!,
        },
        n % 4, // 0 to 3 dependants
      )
      n++
    }
  }
  return { officers, byRc, dependants }
}

export function mockHrmisData(): Dataset {
  cached ??= build()
  return cached
}
