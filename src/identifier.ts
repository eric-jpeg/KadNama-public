import type { AppSettings, IdentifierCheck } from './types'

export const DEFAULT_PATTERN = '^[0-9A-F]{14}$'
export const DEFAULT_WHITELIST = '0123456789ABCDEF'

export const DEFAULT_SETTINGS: AppSettings = {
  pattern: DEFAULT_PATTERN,
  whitelist: DEFAULT_WHITELIST,
  stripSpaces: true,
  autoCapture: true,
  confidenceThreshold: 55,
}

const DASHES = /[\u2010-\u2015\u2212]/g

/** Keep a whitelist deterministic: uppercase, unique, no whitespace. */
export function sanitizeWhitelist(value: string): string {
  const seen = new Set<string>()
  let result = ''
  for (const char of value.replace(/\s+/g, '').toUpperCase()) {
    if (seen.has(char)) continue
    seen.add(char)
    result += char
  }
  return result
}

/**
 * Normalise a user-entered identifier. This intentionally does not restrict
 * characters to the OCR whitelist; that restriction is for OCR output only.
 */
export function normalizeIdentifier(raw: string, settings: Pick<AppSettings, 'stripSpaces'>): string {
  let text = raw.replace(/\r?\n/g, ' ').replace(DASHES, '-').trim().toUpperCase()
  if (settings.stripSpaces) {
    text = text.replace(/\s+/g, '')
  } else {
    text = text.replace(/\s+/g, ' ')
  }
  return text
}

/**
 * Common printed-character confusions made by OCR. Each alternative is applied
 * only if the untouched identifier fails the expected format and exactly one
 * substitution candidate matches it.
 */
const OCR_CONFUSIONS: Record<string, string> = {
  '0': 'O',
  O: '0',
  '1': 'I',
  I: '1',
  L: '1',
  '2': 'Z',
  Z: '2',
  '5': 'S',
  S: '5',
  '6': 'G',
  G: '6',
  '8': 'B',
  B: '8',
}

/**
 * Turn raw Tesseract output into an identifier candidate. Newlines and spaces
 * are handled first, then any character outside the configured whitelist is
 * dropped. Confusable characters that map onto a whitelisted character are
 * kept so the safe correction step can evaluate them.
 */
export function cleanOcrText(raw: string, settings: Pick<AppSettings, 'stripSpaces' | 'whitelist'>): string {
  let text = raw.replace(/\r?\n/g, ' ').replace(DASHES, '-').trim().toUpperCase()
  if (settings.stripSpaces) {
    text = text.replace(/\s+/g, '')
  } else {
    text = text.replace(/\s+/g, ' ')
  }

  const whitelist = sanitizeWhitelist(settings.whitelist)
  if (whitelist) {
    const allowed = new Set(whitelist)
    text = [...text]
      .filter((char) => {
        if (allowed.has(char)) return true
        if (!settings.stripSpaces && char === ' ') return true
        const alternative = OCR_CONFUSIONS[char]
        return Boolean(alternative && allowed.has(alternative))
      })
      .join('')
  }

  return settings.stripSpaces ? text.replace(/\s+/g, '') : text.trim()
}

export function compilePattern(pattern: string): RegExp | null {
  const source = pattern.trim()
  if (!source) return null
  try {
    return new RegExp(source)
  } catch {
    return null
  }
}

export function validateIdentifier(identifier: string, pattern: string): IdentifierCheck {
  if (!identifier) {
    return { valid: false, message: 'Enter the identifier printed on the card.' }
  }

  const source = pattern.trim()
  if (!source) {
    return { valid: false, message: 'Set an expected format in Settings.' }
  }

  const regex = compilePattern(source)
  if (!regex) {
    return { valid: false, message: 'The expected format in Settings is not a valid regular expression.' }
  }

  if (!regex.test(identifier)) {
    return { valid: false, message: 'Does not match the expected format in Settings.' }
  }

  return { valid: true, message: 'Matches the expected format.' }
}

export function correctOcrIdentifier(
  identifier: string,
  pattern: string,
): { value: string; corrected: boolean } {
  const regex = compilePattern(pattern)
  if (!regex || !identifier) return { value: identifier, corrected: false }
  if (regex.test(identifier)) return { value: identifier, corrected: false }

  const chars = [...identifier]
  const confusableCount = chars.filter((char) => OCR_CONFUSIONS[char]).length
  if (confusableCount === 0 || confusableCount > 11) {
    return { value: identifier, corrected: false }
  }

  let candidates = ['']
  for (const char of chars) {
    const alternative = OCR_CONFUSIONS[char]
    if (!alternative) {
      candidates = candidates.map((prefix) => prefix + char)
    } else {
      candidates = candidates.flatMap((prefix) => [prefix + char, prefix + alternative])
    }
  }

  const matches = candidates.filter((candidate) => candidate !== identifier && regex.test(candidate))
  if (matches.length === 1) return { value: matches[0], corrected: true }
  return { value: identifier, corrected: false }
}

export function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(99, Math.round(value)))
}
