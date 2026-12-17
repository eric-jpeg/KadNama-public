import type { ScanRecord } from './types'
import { TRANSFER_XLSX_MIME } from './transfer'

const HEADERS = ['Card ID', 'Captured At', 'Confidence (%)', 'Source', 'Raw OCR Text']
const FILENAME_EXTENSION = '.xlsx'
const MAX_FILENAME_STEM_LENGTH = 120

function exportRows(records: ScanRecord[]): (string | number)[][] {
  return records.map((record) => [
    record.identifier,
    record.createdAt,
    record.confidence,
    record.source,
    record.rawText.replace(/\s+/g, ' ').trim(),
  ])
}

export function exportTimestamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
  ].join('')
}

/** Sanitised user-supplied name without the `.xlsx` extension. */
export function sanitizeFilenameStem(raw: string): string {
  return raw
    .normalize('NFC')
    .trim()
    .replace(/\.xlsx$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/-+/g, '-')
    .replace(/^[-. ]+|[-. ]+$/g, '')
    .slice(0, MAX_FILENAME_STEM_LENGTH)
    .trim()
    .replace(/[-. ]+$/g, '')
}

export function defaultExportFilename(date = new Date()): string {
  return `kadnama-identifiers-${exportTimestamp(date)}${FILENAME_EXTENSION}`
}

/** Return a safe `.xlsx` filename, falling back to the timestamped default when blank. */
export function normalizeExportFilename(raw?: string, date = new Date()): string {
  const stem = raw ? sanitizeFilenameStem(raw) : ''
  return stem
    ? `${stem}${FILENAME_EXTENSION}`
    : defaultExportFilename(date)
}

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export interface PreparedXlsx {
  blob: Blob
  filename: string
}

export async function buildXlsxBlob(
  records: ScanRecord[],
  filename?: string,
): Promise<PreparedXlsx> {
  if (!records.length) throw new Error('There are no cards to export.')
  const XLSX = await import('xlsx')
  const rows = exportRows(records)
  const sheet = XLSX.utils.aoa_to_sheet([HEADERS, ...rows])
  sheet['!cols'] = [{ wch: 24 }, { wch: 26 }, { wch: 16 }, { wch: 10 }, { wch: 32 }]
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, sheet, 'Cards')
  const output = XLSX.write(workbook, { type: 'array', bookType: 'xlsx', compression: true })
  const bytes = output instanceof Uint8Array ? output : new Uint8Array(output)
  return {
    blob: new Blob([bytes], { type: TRANSFER_XLSX_MIME }),
    filename: normalizeExportFilename(filename),
  }
}

export async function exportXlsx(records: ScanRecord[], filename?: string): Promise<string> {
  const prepared = await buildXlsxBlob(records, filename)
  triggerDownload(prepared.blob, prepared.filename)
  return prepared.filename
}
