// Drizzle schema for ARCHITECTURE §5 (ticket 1).
//
// Rules this file must keep (AGENTS.md):
// - Money is whole sen: every amount is an `integer` column ending in `_sen`.
// - HRMIS is the System of Record: `personnel_ref` is a read-only copy.
// - The audit log (`workflow_events`) is append-only. The guard is in the
//   database, not here: see the custom migration `*_guards.sql`.
// - Service rules live in data (`service_rule_versions`, `route_steps`), not code.
import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/** RC location type. Feeds the accessibility KPI (PILOT-REFERENCE §5). */
export const locationType = pgEnum('location_type', ['hq', 'state_base', 'remote_station'])

/**
 * Roles (PILOT-REFERENCE §2). Approver labels KP, KJ, PSM are unconfirmed
 * (decision 5), so the pilot uses one generic `approver` role.
 */
export const role = pgEnum('role', ['applicant', 'verifier', 'approver', 'finance', 'management', 'auditor', 'admin'])

export const serviceStatus = pgEnum('service_status', ['open', 'closed'])

/** ARCHITECTURE §6 states. Claims show `completed` as "Paid". */
export const applicationStatus = pgEnum('application_status', [
  'draft',
  'submitted',
  'under_verification',
  'returned',
  'verified',
  'pending_approval',
  'approved',
  'rejected',
  'sent_to_finance',
  'handed_over',
  'completed',
])

/** Actions recorded in the audit trail. `create` and `submit` are the applicant's. */
export const workflowAction = pgEnum('workflow_action', [
  'create',
  'submit',
  'verify',
  'return',
  'approve',
  'reject',
  'mark_paid',
  'hand_over',
  /**
   * A Finance print document (e.g. Kew.8) was generated (ticket 17). Not a
   * transition: from_status = to_status, and TAT views must ignore it.
   */
  'generate_document',
])

export const documentSensitivity = pgEnum('document_sensitivity', ['normal', 'medical'])

/** Device channel of an action. Feeds the accessibility KPI. */
export const channel = pgEnum('channel', ['phone', 'desktop'])

export const outboxTarget = pgEnum('outbox_target', ['hrmis', 'jpa', 'finance'])
export const outboxStatus = pgEnum('outbox_status', ['pending', 'exported'])

// ---------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------

/**
 * The paying office for an RC, printed in a Kew.8 header (ticket 17). Reference
 * data (addresses of government offices), not personal data.
 */
export interface FinanceOffice {
  /** Alamat Negeri */
  state: string
  /** Bandaran/Negeri */
  town: string
  /** Alamat Perbendaharaan: the paying JANM office */
  treasuryAddress: string
}

export const responsibilityCentres = pgTable('responsibility_centres', {
  id: smallint('id').primaryKey().generatedAlwaysAsIdentity(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  locationType: locationType('location_type').notNull(),
  state: text('state'),
  /** Null until HR sets it; a Kew.8 then prints those header lines blank. */
  financeOffice: jsonb('finance_office').$type<FinanceOffice>(),
})

/**
 * Read-only copy from (mock) HRMIS (ARCHITECTURE §2.1). Only the personnel
 * adapter sync writes here; nobody edits it in eHARMONY.
 * Pilot guard: service numbers must start `SYN-` (synthetic data only, §8).
 */
export const personnelRef = pgTable(
  'personnel_ref',
  {
    serviceNo: text('service_no').primaryKey(),
    fullName: text('full_name').notNull(),
    rcId: smallint('rc_id')
      .notNull()
      .references(() => responsibilityCentres.id),
    grade: text('grade'),
    post: text('post'),
    source: text('source').notNull(),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull(),
  },
  (t) => [check('personnel_ref_synthetic_only', sql`${t.serviceNo} LIKE 'SYN-%'`)],
)

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Neon Auth subject (pilot). Set by ticket 3. */
  authSubject: text('auth_subject').unique(),
  serviceNo: text('service_no')
    .notNull()
    .unique()
    .references(() => personnelRef.serviceNo),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const services = pgTable('services', {
  id: smallint('id').primaryKey().generatedAlwaysAsIdentity(),
  /** Masterlist code, e.g. `a`, `b2`, `b1`. */
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  status: serviceStatus('status').notNull().default('closed'),
  description: text('description'),
})

/**
 * Who may act where. A null RC or service scope means "all". Separation of
 * duties (decision 15) is checked by tickets 8 and 12.
 */
export const roleAssignments = pgTable(
  'role_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: role('role').notNull(),
    rcId: smallint('rc_id').references(() => responsibilityCentres.id),
    serviceId: smallint('service_id').references(() => services.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('role_assignments_unique').on(t.userId, t.role, t.rcId, t.serviceId).nullsNotDistinct()],
)

// ---------------------------------------------------------------------------
// Service rules (versioned: a change creates a new version, never edits one)
// ---------------------------------------------------------------------------

/** Checklist item, each with its control tag (PILOT-REFERENCE §1). */
export interface ChecklistItem {
  key: string
  label: string
  required: boolean
  /**
   * Optional condition on a required item: it is needed only when the form
   * field `field` has one of the values in `in` (e.g. the clinical report only
   * when `claim_form` is `2_09`). Absent means "always", when `required` is true.
   */
  requiredWhen?: { field: string; in: string[] }
  sensitivity: 'normal' | 'medical'
  controlTag: 'mandatory_control' | 'configurable_control' | 'inherited_practice' | 'digital_redesign_opportunity'
}

/**
 * A print document a service produces for Finance (ticket 17), e.g. the Kew.8.
 * Part of the versioned rule, so switching the Kew.8 off when JANM changes the
 * rule is a new rule version, not a code change.
 */
export interface FinanceDocumentRule {
  /** `document_templates.code`, e.g. `kew8`. The newest published template version is used. */
  template: string
  /** The earliest status at which it can be printed, e.g. `sent_to_finance`. */
  fromStatus: 'pending_approval' | 'sent_to_finance' | 'completed'
  /** Who may print it, within their RC and service scope. Never the applicant. */
  roles: ('verifier' | 'approver' | 'finance')[]
  /** "Butir-butir Perubahan" text, e.g. "Elaun-elaun: Bantuan Pakaian Panas (bayaran sekali)". */
  changeLabel: string
  /**
   * Checklist items whose uploaded documents go with it to Finance (the medical
   * Finance pack). Items Finance may not open (`documentAccess`) are always left out.
   */
  attach: string[]
}

export interface ReasonCode {
  code: string
  label: string
}

export const serviceRuleVersions = pgTable(
  'service_rule_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    serviceId: smallint('service_id')
      .notNull()
      .references(() => services.id),
    version: integer('version').notNull(),
    checklist: jsonb('checklist').$type<ChecklistItem[]>().notNull().default([]),
    /** Entitlement cap in whole sen. Null means the rule has no cap. */
    entitlementCapSen: bigint('entitlement_cap_sen', { mode: 'number' }),
    /** End-to-end SLA. Stays empty until decision 6. */
    slaDays: smallint('sla_days'),
    circularRef: text('circular_ref'),
    /** Which roles may open each document sensitivity, e.g. { medical: ['verifier', 'approver'] }. */
    documentAccess: jsonb('document_access').$type<Record<string, string[]>>().notNull().default({}),
    returnReasonCodes: jsonb('return_reason_codes').$type<ReasonCode[]>().notNull().default([]),
    /** Print documents for Finance (ticket 17). Empty means none. */
    financeDocuments: jsonb('finance_documents').$type<FinanceDocumentRule[]>().notNull().default([]),
    effectiveFrom: date('effective_from').notNull(),
    /**
     * Separation of duties (decision 15, proposed): the approver may not be the
     * user who verified the same application. Versioned so HR and audit can
     * change it without a code release (ticket 4).
     */
    separateVerifierApprover: boolean('separate_verifier_approver').notNull().default(true),
    /** Why this version exists. For v1 it also names the placeholder values. */
    changeReason: text('change_reason'),
    /**
     * Null while a draft. Once set, the version and its route steps are frozen:
     * a trigger refuses every UPDATE and DELETE (see `*_rule_guards.sql`).
     */
    publishedAt: timestamp('published_at', { withTimezone: true }),
    /** Null for the synthetic seed; the admin who published, from ticket 12. */
    publishedBy: uuid('published_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('service_rule_versions_published_has_reason', sql`${t.publishedAt} IS NULL OR coalesce(length(btrim(${t.changeReason})), 0) > 0`),
    index('service_rule_versions_in_force_idx').on(t.serviceId, t.effectiveFrom),
    unique('service_rule_versions_service_version').on(t.serviceId, t.version),
    check('service_rule_versions_version_positive', sql`${t.version} > 0`),
    check('service_rule_versions_cap_non_negative', sql`${t.entitlementCapSen} IS NULL OR ${t.entitlementCapSen} >= 0`),
    check('service_rule_versions_sla_positive', sql`${t.slaDays} IS NULL OR ${t.slaDays} > 0`),
  ],
)

export const routeSteps = pgTable(
  'route_steps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ruleVersionId: uuid('rule_version_id')
      .notNull()
      .references(() => serviceRuleVersions.id),
    stepOrder: smallint('step_order').notNull(),
    role: role('role').notNull(),
    allowedActions: workflowAction('allowed_actions').array().notNull(),
    slaDays: smallint('sla_days'),
  },
  (t) => [
    unique('route_steps_version_order').on(t.ruleVersionId, t.stepOrder),
    check('route_steps_order_positive', sql`${t.stepOrder} > 0`),
    check('route_steps_sla_positive', sql`${t.slaDays} IS NULL OR ${t.slaDays} > 0`),
    check('route_steps_has_action', sql`cardinality(${t.allowedActions}) > 0`),
  ],
)

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

/**
 * One application. Pinned to the rule version in force when submitted.
 * Guards: amounts >= 0, approved <= claimed (check constraints), and
 * approved <= the pinned version's cap (trigger, see `*_guards.sql`).
 */
export const applications = pgTable(
  'applications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicantUserId: uuid('applicant_user_id')
      .notNull()
      .references(() => users.id),
    rcId: smallint('rc_id')
      .notNull()
      .references(() => responsibilityCentres.id),
    serviceId: smallint('service_id')
      .notNull()
      .references(() => services.id),
    /** Null only while Draft; set at submit and never changed after. */
    ruleVersionId: uuid('rule_version_id').references(() => serviceRuleVersions.id),
    status: applicationStatus('status').notNull().default('draft'),
    currentStep: smallint('current_step'),
    claimedSen: bigint('claimed_sen', { mode: 'number' }).notNull().default(0),
    approvedSen: bigint('approved_sen', { mode: 'number' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
  },
  (t) => [
    check('applications_claimed_non_negative', sql`${t.claimedSen} >= 0`),
    check('applications_approved_non_negative', sql`${t.approvedSen} IS NULL OR ${t.approvedSen} >= 0`),
    check('applications_approved_within_claimed', sql`${t.approvedSen} IS NULL OR ${t.approvedSen} <= ${t.claimedSen}`),
    check('applications_pinned_after_draft', sql`${t.status} = 'draft' OR ${t.ruleVersionId} IS NOT NULL`),
    index('applications_applicant_idx').on(t.applicantUserId),
    index('applications_queue_idx').on(t.status, t.rcId, t.serviceId),
  ],
)

/** File metadata only. The file itself is in private object storage (§7). */
export const applicationDocuments = pgTable(
  'application_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id),
    storageKey: text('storage_key').notNull().unique(),
    /** The checklist item key this document satisfies. */
    docType: text('doc_type').notNull(),
    sensitivity: documentSensitivity('sensitivity').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    /** Feeds the paper-avoided KPI (estimate). */
    pageCount: smallint('page_count'),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('application_documents_size_positive', sql`${t.sizeBytes} > 0`),
    check('application_documents_page_count_non_negative', sql`${t.pageCount} IS NULL OR ${t.pageCount} >= 0`),
    check('application_documents_sha256_hex', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    index('application_documents_application_idx').on(t.applicationId),
  ],
)

/**
 * Append-only audit trail and the source of every TAT figure.
 * UPDATE, DELETE and TRUNCATE are refused by trigger and by grants.
 */
export const workflowEvents = pgTable(
  'workflow_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    actorRole: role('actor_role').notNull(),
    action: workflowAction('action').notNull(),
    fromStatus: applicationStatus('from_status'),
    toStatus: applicationStatus('to_status').notNull(),
    comment: text('comment'),
    /** From the pinned rule version's reason codes. Required for return and reject. */
    reasonCode: text('reason_code'),
    channel: channel('channel'),
    /**
     * For `generate_document` only (ticket 17): template code and version, the
     * print id shown on the paper, the PDF's SHA-256, and any attached document ids.
     */
    documentRef: text('document_ref'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'workflow_events_document_ref_only_for_documents',
      // Compared as text: Postgres won't let a migration use a new enum value
      // in the same transaction that adds it.
      sql`(${t.action}::text = 'generate_document') = (${t.documentRef} IS NOT NULL) AND (${t.action}::text <> 'generate_document' OR ${t.fromStatus} = ${t.toStatus})`,
    ),
    check(
      'workflow_events_return_reject_reasoned',
      sql`${t.action} NOT IN ('return', 'reject') OR (${t.reasonCode} IS NOT NULL AND coalesce(length(btrim(${t.comment})), 0) > 0)`,
    ),
    index('workflow_events_application_idx').on(t.applicationId, t.createdAt),
    index('workflow_events_actor_idx').on(t.actorUserId, t.createdAt),
  ],
)

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    recipientUserId: uuid('recipient_user_id')
      .notNull()
      .references(() => users.id),
    workflowEventId: bigint('workflow_event_id', { mode: 'number' })
      .notNull()
      .references(() => workflowEvents.id),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('notifications_recipient_event').on(t.recipientUserId, t.workflowEventId),
    index('notifications_recipient_idx').on(t.recipientUserId, t.readAt),
  ],
)

export const guidelines = pgTable(
  'guidelines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    serviceId: smallint('service_id')
      .notNull()
      .references(() => services.id),
    title: text('title').notNull(),
    circularRef: text('circular_ref'),
    url: text('url'),
    storageKey: text('storage_key'),
    sortOrder: smallint('sort_order').notNull().default(0),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('guidelines_has_target', sql`${t.url} IS NOT NULL OR ${t.storageKey} IS NOT NULL`)],
)

/** One slot on a template's page, and where its value comes from (ticket 17). */
export interface TemplateField {
  /** Slot the layout draws, e.g. `officer.name`. */
  slot: string
  /**
   * An allow-listed source (src/server/finance-documents/sources.ts), `const`
   * for fixed text in `value`, or `hand` for a blank box filled in on paper.
   */
  source: string
  value?: string
  /** For `hand`: the note printed in the box, e.g. "Isi dari HRMIS". */
  note?: string
}

/**
 * Finance print templates, e.g. the Kew.8 (ticket 17). Versioned and frozen:
 * a trigger refuses UPDATE, DELETE and TRUNCATE (`0005_document_template_guards.sql`).
 * The page drawing is code (`layout`); what goes in each slot is data (`fields`).
 */
export const documentTemplates = pgTable(
  'document_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(),
    version: integer('version').notNull(),
    title: text('title').notNull(),
    /** The official form number, e.g. "Kew. B.-P.a. 16/6". */
    formRef: text('form_ref').notNull(),
    /** Which drawing in code renders it, e.g. `kew8-front-v1`. */
    layout: text('layout').notNull(),
    fields: jsonb('fields').$type<TemplateField[]>().notNull(),
    changeReason: text('change_reason').notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('document_templates_code_version').on(t.code, t.version),
    check('document_templates_version_positive', sql`${t.version} > 0`),
    check('document_templates_code_format', sql`${t.code} ~ '^[a-z][a-z0-9_]{0,39}$'`),
  ],
)

/** Outcomes due to HRMIS, JPA or Finance. Exported by hand in version 1 (§2.3). */
export const integrationOutbox = pgTable(
  'integration_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id),
    target: outboxTarget('target').notNull(),
    recordType: text('record_type').notNull(),
    payload: jsonb('payload').notNull(),
    status: outboxStatus('status').notNull().default('pending'),
    exportedAt: timestamp('exported_at', { withTimezone: true }),
    exportedBy: uuid('exported_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'integration_outbox_exported_complete',
      sql`(${t.status} = 'exported') = (${t.exportedAt} IS NOT NULL AND ${t.exportedBy} IS NOT NULL)`,
    ),
    index('integration_outbox_status_idx').on(t.status, t.target),
  ],
)

/** Fixed-window counters for sign-in, upload and API limits (ticket 3). */
export const rateLimitBucket = pgTable(
  'rate_limit_bucket',
  {
    key: text('key').notNull(),
    windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] }), check('rate_limit_bucket_count_non_negative', sql`${t.count} >= 0`)],
)
