import { describe, expect, it } from 'vitest'
import {
  TRANSFER_CODE_ALPHABET,
  TRANSFER_CODE_LENGTH,
  TRANSFER_TTL_MS,
  canReuseTransfer,
  formatTransferCountdown,
  generateTransferCode,
  hashTransferCode,
  isTransferExpired,
  normalizeTransferCode,
  transferBlobPathname,
  validateTransferCode,
} from './transfer'

describe('transfer helpers', () => {
  it('uses 6 uppercase alphanumeric characters excluding 0, O and I', () => {
    expect(TRANSFER_CODE_LENGTH).toBe(6)
    expect(TRANSFER_CODE_ALPHABET).toHaveLength(33)
    expect(TRANSFER_CODE_ALPHABET).not.toMatch(/[0OI]/)
    expect(TRANSFER_CODE_ALPHABET).toMatch(/^[A-Z1-9]+$/)
  })

  it('normalises and validates codes', () => {
    expect(normalizeTransferCode(' ab-c 12d ')).toBe('ABC12D')
    expect(validateTransferCode('abc12d')).toMatchObject({ valid: true, code: 'ABC12D' })
    expect(validateTransferCode('ABC12')).toMatchObject({ valid: false })
    expect(validateTransferCode('ABC120')).toMatchObject({ valid: false })
    expect(validateTransferCode('ABCDEO')).toMatchObject({ valid: false })
    expect(validateTransferCode('ABCDEI')).toMatchObject({ valid: false })
    expect(validateTransferCode('')).toMatchObject({ valid: false })
  })

  it('generates valid codes from a deterministic byte source', () => {
    const codes = new Set<string>()
    for (let i = 0; i < 100; i += 1) {
      codes.add(generateTransferCode((bytes) => bytes.fill(i)))
    }
    for (const code of codes) {
      expect(validateTransferCode(code).valid).toBe(true)
    }
    expect(codes.size).toBeGreaterThan(1)
  })

  it('hashes codes into deterministic private blob pathnames', async () => {
    const first = await hashTransferCode('ABC12D')
    const second = await hashTransferCode('ABC12D')
    const other = await hashTransferCode('ABC12E')
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(first).toBe(second)
    expect(other).not.toBe(first)
    expect(transferBlobPathname(first)).toBe(`transfers/${first}.xlsx`)
  })

  it('expires codes after 10 minutes and formats the countdown', () => {
    const uploaded = new Date('2026-12-16T08:00:00.000Z')
    const uploadedMs = uploaded.getTime()
    expect(isTransferExpired(uploaded, uploadedMs)).toBe(false)
    expect(isTransferExpired(uploaded, uploadedMs + TRANSFER_TTL_MS - 1)).toBe(false)
    expect(isTransferExpired(uploaded, uploadedMs + TRANSFER_TTL_MS)).toBe(true)
    expect(formatTransferCountdown(10 * 60 * 1000)).toBe('10:00')
    expect(formatTransferCountdown(59_001)).toBe('01:00')
    expect(formatTransferCountdown(0)).toBe('00:00')
    expect(formatTransferCountdown(-5_000)).toBe('00:00')
  })
})

describe('transfer reuse predicate', () => {
  const cached = {
    code: 'K7M2QX',
    expiresAt: 10_000,
    filename: 'kadnama-identifiers.xlsx',
    collectionRevision: 3,
  }

  it('reuses an unexpired transfer for the same list revision and filename', () => {
    expect(canReuseTransfer(cached, { filename: cached.filename, collectionRevision: 3, now: 9_999 })).toBe(true)
  })

  it('rejects reuse after any list mutation revision', () => {
    expect(canReuseTransfer(cached, { filename: cached.filename, collectionRevision: 4, now: 5_000 })).toBe(false)
  })

  it('rejects reuse when the export filename changed', () => {
    expect(canReuseTransfer(cached, { filename: 'other.xlsx', collectionRevision: 3, now: 5_000 })).toBe(false)
  })

  it('rejects reuse once the transfer has expired', () => {
    expect(canReuseTransfer(cached, { filename: cached.filename, collectionRevision: 3, now: 10_000 })).toBe(false)
  })

  it('does not reuse when no transfer is cached', () => {
    expect(canReuseTransfer(null, { filename: cached.filename, collectionRevision: 3, now: 5_000 })).toBe(false)
  })
})
