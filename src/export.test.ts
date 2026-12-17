import { describe, expect, it } from 'vitest'
import { buildXlsxBlob, exportTimestamp, normalizeExportFilename, sanitizeFilenameStem } from './export'
import type { ScanRecord } from './types'

const records: ScanRecord[] = [
  {
    id: 'one',
    identifier: '012345679ACD10',
    rawText: '012345679ACD10\n',
    confidence: 93,
    createdAt: '2026-12-16T08:10:00.000Z',
    source: 'camera',
  },
  {
    id: 'two',
    identifier: 'ACDEF0123456D0',
    rawText: 'ACDEF0123456D0',
    confidence: 51,
    createdAt: '2026-12-16T08:11:00.000Z',
    source: 'upload',
  },
]

describe('exports', () => {
  it('builds an XLSX workbook with the expected headers, rows and order', async () => {
    const prepared = await buildXlsxBlob(records, 'test.xlsx')
    expect(prepared.filename).toBe('test.xlsx')
    expect(prepared.blob.type).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    expect(prepared.blob.size).toBeGreaterThan(0)

    const XLSX = await import('xlsx')
    const workbook = XLSX.read(await prepared.blob.arrayBuffer(), { type: 'array' })
    const sheet = workbook.Sheets[workbook.SheetNames[0]]
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 }) as (string | number)[][]
    expect(rows).toEqual([
      ['Card ID', 'Captured At', 'Confidence (%)', 'Source', 'Raw OCR Text'],
      ['012345679ACD10', '2026-12-16T08:10:00.000Z', 93, 'camera', '012345679ACD10'],
      ['ACDEF0123456D0', '2026-12-16T08:11:00.000Z', 51, 'upload', 'ACDEF0123456D0'],
    ])
  })

  it('rejects an empty collection', async () => {
    await expect(buildXlsxBlob([])).rejects.toThrow('There are no cards to export.')
  })

  it('formats export timestamps as YYYYMMDD-HHmm', () => {
    expect(exportTimestamp(new Date(2026, 11, 16, 9, 5))).toBe('20261216-0905')
  })

  it('uses a custom .xlsx filename and falls back to the default when blank', async () => {
    const custom = await buildXlsxBlob(records, 'November batch')
    expect(custom.filename).toBe('November batch.xlsx')
    const withExtension = await buildXlsxBlob(records, '  cards.XLSX  ')
    expect(withExtension.filename).toBe('cards.xlsx')
    expect(sanitizeFilenameStem('Q4/cards: final?.xlsx')).toBe('Q4-cards- final')
    expect(normalizeExportFilename('***')).toMatch(/^kadnama-identifiers-\d{8}-\d{4}\.xlsx$/)
    expect(normalizeExportFilename('', new Date(2026, 11, 16, 9, 5))).toBe(
      'kadnama-identifiers-20261216-0905.xlsx',
    )
  })
})
