// Recording that Finance paid a claim (ticket 9; ARCHITECTURE §2.3, §6).
//
// No money moves here: Finance pays through its own system, then records the
// date and that system's reference. The record goes to `integration_outbox`
// for a person to export later (ticket 13); nothing is sent anywhere.
// Pure functions: review.ts writes the row inside the action transaction.
import { z } from 'zod'

/** `integration_outbox.record_type` of a paid claim. */
export const CLAIM_PAID = 'claim_paid'

/**
 * Letters, digits, spaces and / . - only, with at least one digit. Together
 * with the IC-number check below this catches a name or an IC number typed by
 * mistake; it can't rule out every kind of personal data.
 */
export const PAYMENT_REFERENCE_PATTERN = /^(?=.*\d)[A-Za-z0-9][A-Za-z0-9/. -]{1,38}[A-Za-z0-9]$/
const IC_NUMBER = /\d{6}-\d{2}-\d{4}/

/**
 * What the outbox holds for a paid claim (docs/data-dictionary.md). Service
 * number only: no officer's or patient's name, no form answers, no documents.
 */
export const claimPaidPayload = z.strictObject({
  applicationId: z.uuid(),
  serviceNo: z.string(),
  rcCode: z.string(),
  serviceCode: z.string(),
  ruleVersion: z.number().int(),
  circularRef: z.string().nullable(),
  /** Whole sen. */
  claimedSen: z.number().int(),
  paidSen: z.number().int().positive(),
  /** Malaysian dates, YYYY-MM-DD. */
  approvedOn: z.iso.date(),
  paidOn: z.iso.date(),
  paymentReference: z.string(),
})

export type ClaimPaidPayload = z.infer<typeof claimPaidPayload>

export type PaymentCheck = { ok: true; paidOn: string; paymentReference: string } | { ok: false; message: string }

/** The payment date (from the approval to today, Malaysian dates) and the Finance system's reference, both required. */
export function checkPayment(paidOn: string | undefined, reference: string | undefined, approvedOn: string, today: string): PaymentCheck {
  if (!paidOn) return { ok: false, message: 'Enter the date the payment was made.' }
  if (!z.iso.date().safeParse(paidOn).success) return { ok: false, message: 'Enter the payment date as a real date.' }
  // ISO dates compare correctly as text.
  if (paidOn > today) return { ok: false, message: "The payment date can't be in the future." }
  if (paidOn < approvedOn) return { ok: false, message: "The payment date can't be before the claim was approved." }
  if (!reference) return { ok: false, message: 'Enter the payment reference from the Finance system.' }
  if (!PAYMENT_REFERENCE_PATTERN.test(reference)) return { ok: false, message: 'The payment reference can have 3 to 40 letters, digits, spaces, and / . - only, with at least one digit.' }
  if (IC_NUMBER.test(reference)) return { ok: false, message: 'That looks like an IC number. Enter the payment reference from the Finance system.' }
  return { ok: true, paidOn, paymentReference: reference }
}
