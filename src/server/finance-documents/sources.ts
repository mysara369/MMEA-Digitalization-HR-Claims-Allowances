// What a Finance print template may read (ticket 17). A fixed allow-list in
// code, so a template row in the database can't pull anything else: no
// medical document content, no dependant data, no salary. Each source is
// resolved from data that can't change after approval (pinned rule version,
// approved amount, append-only events, the read-only HRMIS copy).

/** Everything the sources read, loaded once per print (see service.ts). */
export interface PrintContext {
  reference: string
  approvedSen: number
  /** Malaysian date (YYYY-MM-DD) of the approve event, or null if there isn't one. */
  approvalDate: string | null
  officer: { fullName: string; post: string | null; grade: string | null }
  financeOffice: { state: string; town: string; treasuryAddress: string } | null
  changeLabel: string
  /** HR verifications, oldest first. */
  verifications: { name: string; serviceNo: string; rcCode: string; at: Date }[]
  /** Documents going to Finance with the Kew.8 (only those Finance may open). */
  enclosures: { label: string; uploadedAt: Date; pageCount: number | null; sha256: string }[]
  printedAt: Date
  printId: string
}

export type SourceValue = string | string[]

/** Formats whole sen as "RM1,234.56". Never a float on the way. */
export function formatSen(sen: number): string {
  if (!Number.isSafeInteger(sen) || sen < 0) throw new Error('Amount must be whole, non-negative sen')
  const ringgit = String(Math.floor(sen / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const cents = String(sen % 100).padStart(2, '0')
  return `RM${ringgit}.${cents}`
}

/** Malaysian date and time (UTC+8) as "DD/MM/YYYY" or "DD/MM/YYYY HH:MM". */
export function malaysiaDateTime(d: Date, withTime = false): string {
  const m = new Date(d.getTime() + 8 * 60 * 60 * 1000).toISOString()
  const date = `${m.slice(8, 10)}/${m.slice(5, 7)}/${m.slice(0, 4)}`
  return withTime ? `${date} ${m.slice(11, 16)}` : date
}

const isoToMy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`

export const SOURCES = {
  'ref.full_name': (c: PrintContext) => c.officer.fullName,
  'ref.post_and_grade': (c: PrintContext) => [c.officer.post, c.officer.grade && `Gred ${c.officer.grade}`].filter(Boolean).join(', '),
  'rc.finance_state': (c: PrintContext) => c.financeOffice?.state ?? '',
  'rc.finance_town': (c: PrintContext) => c.financeOffice?.town ?? '',
  'rc.treasury_address': (c: PrintContext) => c.financeOffice?.treasuryAddress ?? '',
  'rule.change_label': (c: PrintContext) => c.changeLabel,
  'claim.approval_date': (c: PrintContext) => (c.approvalDate ? isoToMy(c.approvalDate) : ''),
  'claim.approved_amount': (c: PrintContext) => formatSen(c.approvedSen),
  'claim.reference': (c: PrintContext) => c.reference,
  'claim.remarks': (c: PrintContext) => `Amaun diluluskan ${formatSen(c.approvedSen)}. Rujukan eHARMONY ${c.reference}.`,
  'claim.enclosures': (c: PrintContext) =>
    c.enclosures.map(
      (e) => `${e.label} | dimuat naik ${malaysiaDateTime(e.uploadedAt)} | ${e.pageCount ?? '?'} muka surat | SHA-256 ${e.sha256.slice(0, 12)}`,
    ),
  'event.verifications': (c: PrintContext) =>
    c.verifications.map((v) => `${v.name} (${v.serviceNo}), Penyemak HR, ${v.rcCode}, ${malaysiaDateTime(v.at, true)}`),
  'system.print_date': (c: PrintContext) => malaysiaDateTime(c.printedAt),
} as const satisfies Record<string, (c: PrintContext) => SourceValue>

export type SourceName = keyof typeof SOURCES
/** `const` (fixed text in the template) and `hand` (a blank box) aren't read from data. */
export const SOURCE_NAMES = [...(Object.keys(SOURCES) as SourceName[]), 'const', 'hand'] as const
