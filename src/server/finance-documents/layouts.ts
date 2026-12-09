// Page drawings for Finance print templates (ticket 17). The drawing is code;
// what goes in each slot comes from the template row (`document_templates`).
// pdf-lib only: pure TypeScript, no headless browser, so it runs on Vercel
// and on premise alike.
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib'

export type SlotValue = { kind: 'text'; text: string } | { kind: 'lines'; lines: string[] } | { kind: 'hand'; note: string }

export interface LayoutInput {
  formRef: string
  title: string
  values: Record<string, SlotValue>
  /** Small print at the foot of every page: reference, template version, print id. */
  footer: string
}

export interface Layout {
  slots: readonly string[]
  draw: (doc: PDFDocument, input: LayoutInput) => Promise<void>
}

/**
 * The standard PDF fonts only cover Latin-1 (WinAnsi). Anything else is
 * replaced, so an unusual character in a name can't break a print.
 */
export function pdfSafe(text: string): string {
  return text.replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const words = pdfSafe(text).split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const w of words) {
    const next = line ? `${line} ${w}` : w
    if (font.widthOfTextAtSize(next, size) <= width || !line) line = next
    else {
      lines.push(line)
      line = w
    }
  }
  if (line) lines.push(line)
  return lines
}

const GREY = rgb(0.45, 0.45, 0.45)
const BLACK = rgb(0, 0, 0)

interface Fonts {
  regular: PDFFont
  bold: PDFFont
  italic: PDFFont
}

function text(page: PDFPage, s: string, x: number, y: number, font: PDFFont, size = 10, color = BLACK) {
  page.drawText(pdfSafe(s), { x, y, size, font, color })
}

/** Draws a slot's value at (x, y) within `width`; returns the y below it. */
function slot(page: PDFPage, f: Fonts, v: SlotValue | undefined, x: number, y: number, width: number, size = 10): number {
  if (!v) return y - size - 4
  if (v.kind === 'hand') {
    page.drawRectangle({ x, y: y - 4, width: Math.min(width, 200), height: size + 8, borderColor: GREY, borderWidth: 0.6, borderDashArray: [2, 2] })
    text(page, `[${v.note}]`, x + 4, y, f.italic, size - 1, GREY)
    return y - size - 10
  }
  const lines = v.kind === 'lines' ? v.lines.flatMap((l) => wrap(l, f.regular, size, width)) : wrap(v.text, f.regular, size, width)
  if (lines.length === 0) return y - size - 4
  for (const l of lines) {
    text(page, l, x, y, f.regular, size)
    y -= size + 3
  }
  return y - 1
}

function footer(page: PDFPage, f: Fonts, s: string) {
  for (const [i, l] of wrap(s, f.regular, 7, 515).entries()) text(page, l, 40, 24 - i * 9, f.regular, 7, GREY)
}

/** Kew. B.-P.a. 16/6, front page, plus an enclosure list when documents go with it. */
const kew8FrontV1: Layout = {
  slots: [
    'header.state',
    'header.town',
    'header.treasury',
    'header.ministry',
    'header.addressee',
    'intro',
    'officer.name',
    'officer.post',
    'officer.pay_no',
    'row.details',
    'row.date',
    'row.monthly_pay',
    'row.remarks',
    'row.approval_ref',
    'footer.date',
    'attestation',
    'enclosures',
  ],
  async draw(doc, { formRef, title, values: v, footer: foot }) {
    const f: Fonts = {
      regular: await doc.embedFont(StandardFonts.Helvetica),
      bold: await doc.embedFont(StandardFonts.HelveticaBold),
      italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    }
    const page = doc.addPage([595.28, 841.89]) // A4
    const W = 595.28
    const centre = (s: string, y: number, font: PDFFont, size: number) => text(page, s, (W - font.widthOfTextAtSize(pdfSafe(s), size)) / 2, y, font, size)

    text(page, `(${formRef})`, W - 40 - f.regular.widthOfTextAtSize(`(${formRef})`, 9), 805, f.regular, 9)
    centre('KERAJAAN MALAYSIA', 785, f.bold, 10)
    centre(title.toUpperCase(), 768, f.bold, 12)

    // Header: label, colon, value.
    let y = 740
    const header: [string, string][] = [
      ['Alamat Negeri', 'header.state'],
      ['Bandaran/Negeri', 'header.town'],
      ['Alamat Perbendaharaan', 'header.treasury'],
      ['Kementerian/Jabatan', 'header.ministry'],
    ]
    for (const [label, key] of header) {
      text(page, label, 60, y, f.bold, 9)
      text(page, ':', 205, y, f.regular, 9)
      y = Math.min(y - 14, slot(page, f, v[key], 215, y, 330, 9) + 2)
    }
    // The addressee lines printed on the form. Data, so a misread wording is a new template version.
    y = slot(page, f, v['header.addressee'], 60, y, 480, 9) - 14
    y = slot(page, f, v['intro'], 60, y, 480, 9) - 8

    // Officer.
    const officer: [string, string][] = [
      ['Nama Pegawai', 'officer.name'],
      ['Jawatan', 'officer.post'],
      ['Nombor Gaji Berkhidmatan', 'officer.pay_no'],
    ]
    for (const [label, key] of officer) {
      text(page, label, 75, y, f.regular, 9)
      text(page, ':', 205, y, f.regular, 9)
      page.drawLine({ start: { x: 215, y: y - 3 }, end: { x: 545, y: y - 3 }, thickness: 0.4, color: GREY })
      y = Math.min(y - 20, slot(page, f, v[key], 218, y, 320, 9) - 4)
    }

    // Change table: five columns, one row.
    y -= 6
    const cols = [
      { h: 'Butir-butir Perubahan', w: 170, key: 'row.details' },
      { h: 'Tarikh', w: 60, key: 'row.date' },
      { h: 'Gaji Bulanan', w: 70, key: 'row.monthly_pay' },
      { h: 'Catatan', w: 120, key: 'row.remarks' },
      { h: 'No. Surat Kebenaran', w: 95, key: 'row.approval_ref' },
    ]
    const tableTop = y
    const headH = 26
    const bodyH = 170
    let x = 40
    for (const c of cols) {
      page.drawRectangle({ x, y: tableTop - headH, width: c.w, height: headH, borderColor: BLACK, borderWidth: 0.7 })
      page.drawRectangle({ x, y: tableTop - headH - bodyH, width: c.w, height: bodyH, borderColor: BLACK, borderWidth: 0.7 })
      const hl = wrap(c.h, f.bold, 8, c.w - 6)
      hl.forEach((l, i) => text(page, l, x + (c.w - f.bold.widthOfTextAtSize(l, 8)) / 2, tableTop - 11 - i * 9, f.bold, 8))
      const cell = v[c.key]
      if (cell?.kind === 'hand') text(page, `[${cell.note}]`, x + 4, tableTop - headH - 14, f.italic, 7, GREY)
      else slot(page, f, cell, x + 4, tableTop - headH - 14, c.w - 8, 8)
      x += c.w
    }
    y = tableTop - headH - bodyH - 26

    // Date and the Ketua Jabatan's signature (by hand: decision 11).
    text(page, 'Tarikh', 40, y, f.regular, 9)
    slot(page, f, v['footer.date'], 80, y, 120, 9)
    page.drawLine({ start: { x: 75, y: y - 3 }, end: { x: 220, y: y - 3 }, thickness: 0.4, color: GREY })
    page.drawLine({ start: { x: 360, y: y - 3 }, end: { x: 555, y: y - 3 }, thickness: 0.4, color: GREY })
    text(page, 'Tandatangan Ketua Jabatan', 400, y - 15, f.regular, 9)
    text(page, 'Cop Rasmi Jabatan', 412, y - 27, f.regular, 9)
    y -= 56

    // HR verifier's electronic attestation (decided 9 Dec 2026). Not a legal signature.
    page.drawRectangle({ x: 40, y: y - 72, width: 515, height: 84, borderColor: GREY, borderWidth: 0.6 })
    text(page, 'Disemak dan disahkan oleh (eHARMONY)', 48, y, f.bold, 9)
    let ay = y - 13
    const att = v['attestation']
    const attLines = att?.kind === 'lines' ? att.lines : []
    if (attLines.length === 0) text(page, '(Tiada rekod semakan HR)', 48, ay, f.italic, 8, GREY)
    for (const l of attLines.slice(0, 4)) {
      text(page, l, 48, ay, f.regular, 8)
      ay -= 11
    }
    text(page, 'Pengesahan elektronik eHARMONY daripada jejak audit. Bukan tandatangan digital di bawah Akta Tandatangan Digital 1997.', 48, y - 66, f.italic, 7, GREY)

    footer(page, f, foot)

    // Enclosures for Finance (the medical Finance pack), when the rule lists any.
    const enc = v['enclosures']
    if (enc?.kind === 'lines' && enc.lines.length > 0) {
      const p2 = doc.addPage([595.28, 841.89])
      p2.drawText(pdfSafe(`Lampiran kepada ${formRef}: dokumen sokongan untuk Kewangan`), { x: 40, y: 800, size: 11, font: f.bold })
      let py = 778
      for (const l of enc.lines) {
        for (const w of wrap(`- ${l}`, f.regular, 9, 515)) {
          text(p2, w, 40, py, f.regular, 9)
          py -= 12
        }
        py -= 2
        if (py < 60) break
      }
      footer(p2, f, foot)
    }
  },
}

export const LAYOUTS = { 'kew8-front-v1': kew8FrontV1 } as const satisfies Record<string, Layout>
