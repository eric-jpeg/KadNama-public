import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SETTINGS,
  cleanOcrText,
  correctOcrIdentifier,
  normalizeIdentifier,
  sanitizeWhitelist,
  validateIdentifier,
} from './identifier'

describe('identifier helpers', () => {
  it('cleans OCR output with uppercase, space stripping and the hex whitelist', () => {
    const result = cleanOcrText(' 0123 4567 9acd-10\n', {
      stripSpaces: true,
      whitelist: DEFAULT_SETTINGS.whitelist,
    })
    expect(result).toBe('012345679ACD10')
  })

  it('keeps confusable characters that map onto the whitelist for safe correction', () => {
    const cleaned = cleanOcrText(' O12345679ACD1O ', {
      stripSpaces: true,
      whitelist: DEFAULT_SETTINGS.whitelist,
    })
    expect(cleaned).toBe('O12345679ACD1O')
    expect(correctOcrIdentifier(cleaned, DEFAULT_SETTINGS.pattern)).toEqual({
      value: '012345679ACD10',
      corrected: true,
    })
  })

  it('normalises unicode dashes and drops characters outside the whitelist', () => {
    const result = cleanOcrText('ut–trc/0460!', {
      stripSpaces: true,
      whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-',
    })
    expect(result).toBe('UT-TRC0460')
  })

  it('keeps single spaces when requested, even if spaces are not whitelisted', () => {
    const result = cleanOcrText('ab   cd\n12', {
      stripSpaces: false,
      whitelist: 'ABCD0123456789',
    })
    expect(result).toBe('AB CD 12')
  })

  it('normalises manual input without applying the OCR whitelist', () => {
    expect(normalizeIdentifier(' ab/cd–12 ', { stripSpaces: true })).toBe('AB/CD-12')
    expect(normalizeIdentifier(' ab   cd ', { stripSpaces: false })).toBe('AB CD')
  })

  it('validates identifiers against the configured regular expression', () => {
    expect(validateIdentifier('012345679ACD10', DEFAULT_SETTINGS.pattern).valid).toBe(true)
    expect(validateIdentifier('ACDEF0123456D0', DEFAULT_SETTINGS.pattern).valid).toBe(true)
    expect(validateIdentifier('012345679acd10', DEFAULT_SETTINGS.pattern).valid).toBe(false)
    expect(validateIdentifier('012345679ACD1', DEFAULT_SETTINGS.pattern).valid).toBe(false)
    expect(validateIdentifier('012345679ACD100', DEFAULT_SETTINGS.pattern).valid).toBe(false)
    expect(validateIdentifier('012345679ACDG0', DEFAULT_SETTINGS.pattern).valid).toBe(false)
    expect(validateIdentifier('', DEFAULT_SETTINGS.pattern).valid).toBe(false)
    expect(validateIdentifier('012345679ACD10', '[').valid).toBe(false)
  })

  it('sanitises whitelists deterministically', () => {
    expect(sanitizeWhitelist(' a b a-1\n2 ')).toBe('AB-12')
  })

  it('auto-corrects unique OCR confusions that match a precise pattern', () => {
    expect(correctOcrIdentifier('O12345679ACD1O', DEFAULT_SETTINGS.pattern)).toEqual({
      value: '012345679ACD10',
      corrected: true,
    })
    expect(correctOcrIdentifier('ACDEF0I23456D0', DEFAULT_SETTINGS.pattern)).toEqual({
      value: 'ACDEF0123456D0',
      corrected: true,
    })
    expect(correctOcrIdentifier('S12345679ACD10', DEFAULT_SETTINGS.pattern)).toEqual({
      value: '512345679ACD10',
      corrected: true,
    })
    expect(correctOcrIdentifier('01Z345679ACD10', DEFAULT_SETTINGS.pattern)).toEqual({
      value: '012345679ACD10',
      corrected: true,
    })
    expect(correctOcrIdentifier('012345G79ACD10', DEFAULT_SETTINGS.pattern)).toEqual({
      value: '012345679ACD10',
      corrected: true,
    })
  })

  it('does not alter an identifier that already matches the pattern', () => {
    expect(correctOcrIdentifier('012345679ACD10', DEFAULT_SETTINGS.pattern)).toEqual({
      value: '012345679ACD10',
      corrected: false,
    })
    // B and 8 are both valid hex characters, so this ambiguity is not guessed.
    expect(correctOcrIdentifier('012345679ACD1B', DEFAULT_SETTINGS.pattern)).toEqual({
      value: '012345679ACD1B',
      corrected: false,
    })
  })

  it('does not guess when multiple corrections match', () => {
    expect(correctOcrIdentifier('OO', '^(?:O0|0O)$')).toEqual({
      value: 'OO',
      corrected: false,
    })
    expect(correctOcrIdentifier('ABCD', '^[0-9]+$')).toEqual({ value: 'ABCD', corrected: false })
  })
})
