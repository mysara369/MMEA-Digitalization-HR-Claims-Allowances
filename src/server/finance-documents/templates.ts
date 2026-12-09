// Finance print templates (ticket 17, ARCHITECTURE §5 `document_templates`).
// Versioned like rule versions: publishing always inserts the next version,
// and the database refuses any edit (0005_document_template_guards.sql).
import { and, desc, eq, max } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { z } from 'zod'
import * as schema from '../../db/schema.ts'
import { LAYOUTS } from './layouts.ts'
import { SOURCE_NAMES } from './sources.ts'

type Db = PgDatabase<PgQueryResultHKT, typeof schema>
export type TemplateRow = typeof schema.documentTemplates.$inferSelect

const field = z
  .strictObject({
    slot: z.string().regex(/^[a-z][a-z_.]{0,39}$/),
    source: z.enum(SOURCE_NAMES),
    value: z.string().trim().min(1).max(300).optional(),
    note: z.string().trim().min(1).max(60).optional(),
  })
  .refine((f) => (f.source === 'const') === (f.value !== undefined), { message: 'Fixed text goes in `value`, and only for source `const`' })
  .refine((f) => f.source === 'hand' || f.note === undefined, { message: '`note` is only for a hand-filled box' })

export const templateInput = z
  .strictObject({
    code: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
    title: z.string().trim().min(1).max(200),
    formRef: z.string().trim().min(1).max(100),
    layout: z.enum(Object.keys(LAYOUTS) as [keyof typeof LAYOUTS, ...(keyof typeof LAYOUTS)[]]),
    fields: z.array(field).min(1).max(60),
    changeReason: z.string().trim().min(1).max(1000),
  })
  .superRefine((t, ctx) => {
    const slots = t.fields.map((f) => f.slot)
    if (new Set(slots).size !== slots.length) ctx.addIssue({ code: 'custom', path: ['fields'], message: 'A slot is listed twice' })
    const known: readonly string[] = LAYOUTS[t.layout].slots
    for (const s of slots) if (!known.includes(s)) ctx.addIssue({ code: 'custom', path: ['fields'], message: `Layout ${t.layout} has no slot ${s}` })
  })

export type TemplateInput = z.input<typeof templateInput>

/** Inserts the next version of a template. Earlier versions stay as they were. */
export async function publishTemplate(db: Db, input: TemplateInput): Promise<TemplateRow> {
  const t = templateInput.parse(input)
  return db.transaction(async (tx) => {
    const [{ top } = { top: null }] = await tx
      .select({ top: max(schema.documentTemplates.version) })
      .from(schema.documentTemplates)
      .where(eq(schema.documentTemplates.code, t.code))
    const [row] = await tx
      .insert(schema.documentTemplates)
      .values({ ...t, version: (top ?? 0) + 1 })
      .returning()
    if (!row) throw new Error('Template insert returned nothing')
    return row
  })
}

/** The newest published version of a template, or null. */
export async function latestTemplate(db: Db, code: string): Promise<TemplateRow | null> {
  const [row] = await db
    .select()
    .from(schema.documentTemplates)
    .where(and(eq(schema.documentTemplates.code, code)))
    .orderBy(desc(schema.documentTemplates.version))
    .limit(1)
  return row ?? null
}
