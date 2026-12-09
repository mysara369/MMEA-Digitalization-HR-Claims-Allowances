// Finance print documents, e.g. the Kew.8 (ticket 17, ARCHITECTURE §3
// Application review, §4, §5; design: docs/finance-documents-kew8.md).
//
// A transitional paper bridge while JANM still requires a Kew.8: HRMIS stays
// the System of Record, nothing is sent anywhere, and the PDF is not stored.
// It is drawn on demand from data that can't change after approval: the
// pinned rule version, a frozen template version, the approved amount and
// the append-only audit trail.
//
// Rules kept here:
// - Role and scope (the rule version's `roles`, in the application's RC and
//   service), never the applicant, and only from the rule's `fromStatus`.
//   Anything the caller may not see is "not found", so ids can't be probed.
// - No salary or pay number: those slots are blank boxes for HR (HRMIS-only).
// - Enclosures only for documents Finance may open (`documentAccess`), so a
//   wrong setting can't put a medical report in the Finance pack.
// - Every print writes a `generate_document` audit event before the PDF is
//   returned. If the event can't be written, no PDF is returned.
import { createHash, randomUUID } from 'node:crypto'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { PDFDocument } from 'pdf-lib'
import * as schema from '../../db/schema.ts'
import type { Principal } from '../auth/principal.ts'
import { hasRole } from '../auth/principal.ts'
import type { AppDb } from '../rate-limit.ts'
import { malaysiaDate } from '../rules.ts'
import { LAYOUTS, type SlotValue } from './layouts.ts'
import { SOURCES, type PrintContext, type SourceName } from './sources.ts'
import { latestTemplate, type TemplateRow } from './templates.ts'

type Status = (typeof schema.applicationStatus.enumValues)[number]
type Channel = (typeof schema.channel.enumValues)[number]

export type PrintRefusal = 'not_found' | 'not_ready'

export type PrintResult =
  | { ok: true; pdf: Uint8Array; fileName: string; documentRef: string; eventId: number }
  | { ok: false; refusal: PrintRefusal; message: string }

/** Forward order of the statuses a print can follow. Returned, rejected and draft are never printable. */
const STATUS_RANK: Partial<Record<Status, number>> = {
  submitted: 1,
  under_verification: 2,
  verified: 3,
  pending_approval: 4,
  approved: 5,
  sent_to_finance: 6,
  handed_over: 7,
  completed: 8,
}

/** At or after `from` on the forward path. */
export function reachedStatus(status: Status, from: Status): boolean {
  const s = STATUS_RANK[status]
  const f = STATUS_RANK[from]
  return s !== undefined && f !== undefined && s >= f
}

/** "APP-1A2B3C4D": the short reference printed on paper. */
export function applicationReference(id: string): string {
  return `APP-${id.replace(/-/g, '').slice(0, 8).toUpperCase()}`
}

/** Phone or desktop, for the accessibility KPI. */
export function channelOf(request: Request): Channel {
  if (request.headers.get('sec-ch-ua-mobile') === '?1') return 'phone'
  return /Mobi|Android|iPhone/i.test(request.headers.get('user-agent') ?? '') ? 'phone' : 'desktop'
}

const NOT_FOUND: PrintResult = { ok: false, refusal: 'not_found', message: 'Not found.' }

/** Resolves every slot of a template from the context. */
export function slotValues(template: Pick<TemplateRow, 'fields'>, ctx: PrintContext): Record<string, SlotValue> {
  const out: Record<string, SlotValue> = {}
  for (const f of template.fields) {
    if (f.source === 'hand') out[f.slot] = { kind: 'hand', note: f.note ?? '' }
    else if (f.source === 'const') out[f.slot] = { kind: 'text', text: f.value ?? '' }
    else {
      const read = SOURCES[f.source as SourceName]
      if (!read) throw new Error(`Template field ${f.slot} uses an unknown source`)
      const v = read(ctx)
      out[f.slot] = Array.isArray(v) ? { kind: 'lines', lines: v } : { kind: 'text', text: v }
    }
  }
  return out
}

/** Draws the PDF. Fixed metadata, so the bytes depend only on the inputs. */
export async function renderTemplate(template: TemplateRow, ctx: PrintContext): Promise<Uint8Array> {
  const layout = LAYOUTS[template.layout as keyof typeof LAYOUTS]
  if (!layout) throw new Error(`Template ${template.code} v${template.version} has an unknown layout`)
  const doc = await PDFDocument.create()
  doc.setTitle(`${template.title} (${template.formRef}) ${ctx.reference}`)
  doc.setProducer('eHARMONY')
  doc.setCreator('eHARMONY')
  doc.setCreationDate(ctx.printedAt)
  doc.setModificationDate(ctx.printedAt)
  await layout.draw(doc, {
    formRef: template.formRef,
    title: template.title,
    values: slotValues(template, ctx),
    footer: `Dijana oleh eHARMONY | ${ctx.reference} | templat ${template.code} v${template.version} | cetakan ${ctx.printId} | ${ctx.printedAt.toISOString()} | Salinan cetakan; rekod induk dalam HRMIS dan jejak audit eHARMONY.`,
  })
  return doc.save({ useObjectStreams: false })
}

/**
 * Prints a Finance document for an application, if the principal may, and
 * records it in the audit trail.
 */
export async function printFinanceDocument(
  db: AppDb,
  principal: Principal,
  applicationId: string,
  templateCode: string,
  opts: { channel: Channel | null; now?: Date },
): Promise<PrintResult> {
  const [app] = await db.select().from(schema.applications).where(eq(schema.applications.id, applicationId))
  if (!app || !app.ruleVersionId || app.applicantUserId === principal.userId) return NOT_FOUND

  const [rule] = await db.select().from(schema.serviceRuleVersions).where(eq(schema.serviceRuleVersions.id, app.ruleVersionId))
  const entry = rule?.financeDocuments.find((d) => d.template === templateCode)
  if (!rule || !entry) return NOT_FOUND
  const actingRole = entry.roles.find((r) => hasRole(principal, r, { rcId: app.rcId, serviceId: app.serviceId }))
  if (!actingRole) return NOT_FOUND

  if (!reachedStatus(app.status, entry.fromStatus) || app.approvedSen === null) {
    return { ok: false, refusal: 'not_ready', message: 'This document can be printed once the application has been approved and sent to Finance.' }
  }
  const template = await latestTemplate(db, templateCode)
  if (!template) return NOT_FOUND

  // The officer, from the read-only HRMIS copy, and the RC's paying office.
  const [officer] = await db
    .select({ fullName: schema.personnelRef.fullName, post: schema.personnelRef.post, grade: schema.personnelRef.grade })
    .from(schema.users)
    .innerJoin(schema.personnelRef, eq(schema.personnelRef.serviceNo, schema.users.serviceNo))
    .where(eq(schema.users.id, app.applicantUserId))
  const [rc] = await db.select({ financeOffice: schema.responsibilityCentres.financeOffice }).from(schema.responsibilityCentres).where(eq(schema.responsibilityCentres.id, app.rcId))
  if (!officer || !rc) throw new Error('Application references a missing officer or RC')

  // The audit trail: HR verifications and the approval.
  const events = await db
    .select({
      action: schema.workflowEvents.action,
      at: schema.workflowEvents.createdAt,
      name: schema.personnelRef.fullName,
      serviceNo: schema.personnelRef.serviceNo,
      rcCode: schema.responsibilityCentres.code,
    })
    .from(schema.workflowEvents)
    .innerJoin(schema.users, eq(schema.users.id, schema.workflowEvents.actorUserId))
    .innerJoin(schema.personnelRef, eq(schema.personnelRef.serviceNo, schema.users.serviceNo))
    .innerJoin(schema.responsibilityCentres, eq(schema.responsibilityCentres.id, schema.personnelRef.rcId))
    .where(and(eq(schema.workflowEvents.applicationId, app.id), inArray(schema.workflowEvents.action, ['submit', 'verify', 'approve'])))
    .orderBy(asc(schema.workflowEvents.createdAt), asc(schema.workflowEvents.id))
  // Only the verifications and approval since the last (re)submission count.
  const lastSubmit = events.map((e) => e.action).lastIndexOf('submit')
  const current = events.slice(lastSubmit + 1)
  const approval = current.filter((e) => e.action === 'approve').at(-1)

  // Enclosures: listed checklist items, and only sensitivities Finance may open.
  const financeMayOpen = new Set(
    Object.entries(rule.documentAccess)
      .filter(([, roles]) => roles.includes('finance'))
      .map(([sensitivity]) => sensitivity),
  )
  const attachable = rule.checklist.filter((i) => entry.attach.includes(i.key) && financeMayOpen.has(i.sensitivity))
  const docs = attachable.length
    ? await db
        .select()
        .from(schema.applicationDocuments)
        .where(and(eq(schema.applicationDocuments.applicationId, app.id), inArray(schema.applicationDocuments.docType, attachable.map((i) => i.key))))
        .orderBy(asc(schema.applicationDocuments.createdAt))
    : []
  const enclosed = docs.filter((d) => financeMayOpen.has(d.sensitivity))
  const label = (key: string) => rule.checklist.find((i) => i.key === key)?.label ?? key

  const printedAt = opts.now ?? new Date()
  const ctx: PrintContext = {
    reference: applicationReference(app.id),
    approvedSen: app.approvedSen,
    approvalDate: approval ? malaysiaDate(approval.at) : null,
    officer,
    financeOffice: rc.financeOffice,
    changeLabel: entry.changeLabel,
    verifications: current.filter((e) => e.action === 'verify').map((e) => ({ name: e.name, serviceNo: e.serviceNo, rcCode: e.rcCode, at: e.at })),
    enclosures: enclosed.map((d) => ({ label: label(d.docType), uploadedAt: d.createdAt, pageCount: d.pageCount, sha256: d.sha256 })),
    printedAt,
    printId: randomUUID(),
  }
  const pdf = await renderTemplate(template, ctx)
  const sha256 = createHash('sha256').update(pdf).digest('hex')
  const documentRef = [`${template.code}@v${template.version}`, `print:${ctx.printId}`, `sha256:${sha256}`, ...(enclosed.length ? [`docs:${enclosed.map((d) => d.id).join(',')}`] : [])].join(' ')

  const [event] = await db
    .insert(schema.workflowEvents)
    .values({
      applicationId: app.id,
      actorUserId: principal.userId,
      actorRole: actingRole,
      action: 'generate_document',
      fromStatus: app.status,
      toStatus: app.status,
      channel: opts.channel,
      documentRef,
      createdAt: printedAt,
    })
    .returning({ id: schema.workflowEvents.id })
  if (!event) throw new Error('Audit event insert returned nothing')

  return { ok: true, pdf, fileName: `${template.code}-${ctx.reference}.pdf`, documentRef, eventId: event.id }
}
