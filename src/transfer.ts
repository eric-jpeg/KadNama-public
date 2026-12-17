export const TRANSFER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ123456789'
export const TRANSFER_CODE_LENGTH = 6
export const TRANSFER_TTL_MS = 10 * 60 * 1000
export const TRANSFER_API_PATH = '/api/transfer'
export const TRANSFER_XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
export const MAX_TRANSFER_BYTES = 2 * 1024 * 1024

export interface TransferCodeCheck {
  valid: boolean
  code: string
  message: string
}

export function normalizeTransferCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export function validateTransferCode(raw: string): TransferCodeCheck {
  const code = normalizeTransferCode(raw)
  if (!code) {
    return {
      valid: false,
      code,
      message: 'Enter the 6-character code shown on your phone or tablet.',
    }
  }
  if (code.length !== TRANSFER_CODE_LENGTH) {
    return { valid: false, code, message: 'The code must be exactly 6 characters.' }
  }
  const allowed = new Set(TRANSFER_CODE_ALPHABET)
  if ([...code].some((char) => !allowed.has(char))) {
    return {
      valid: false,
      code,
      message: 'Codes use A-Z (no I or O) and digits 1-9.',
    }
  }
  return { valid: true, code, message: 'Code format looks good.' }
}

export function generateTransferCode(randomSource?: (bytes: Uint8Array) => void): string {
  const alphabetLength = TRANSFER_CODE_ALPHABET.length
  const maxUnbiased = Math.floor(256 / alphabetLength) * alphabetLength
  let code = ''
  while (code.length < TRANSFER_CODE_LENGTH) {
    const bytes = new Uint8Array(TRANSFER_CODE_LENGTH - code.length + 8)
    if (randomSource) {
      randomSource(bytes)
    } else {
      globalThis.crypto.getRandomValues(bytes)
    }
    for (const byte of bytes) {
      if (byte >= maxUnbiased) continue
      code += TRANSFER_CODE_ALPHABET[byte % alphabetLength]
      if (code.length === TRANSFER_CODE_LENGTH) break
    }
  }
  return code
}

export async function hashTransferCode(code: string): Promise<string> {
  const data = new TextEncoder().encode(code)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function transferBlobPathname(codeHash: string): string {
  return `transfers/${codeHash}.xlsx`
}

export function transferExpiresAt(uploadedAt: Date): number {
  return uploadedAt.getTime() + TRANSFER_TTL_MS
}

export function isTransferExpired(uploadedAt: Date, now = Date.now()): boolean {
  const uploaded = uploadedAt.getTime()
  if (!Number.isFinite(uploaded)) return true
  return now >= uploaded + TRANSFER_TTL_MS
}

export function formatTransferCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export interface CachedTransfer {
  code: string
  expiresAt: number
  filename: string
  collectionRevision: number
}

/**
 * Reuse an existing transfer code when the card list revision and export
 * filename are unchanged and the code is still valid. Any list mutation bumps
 * the revision, so removing then re-adding the same card still yields a new code.
 */
export function canReuseTransfer(
  cached: CachedTransfer | null,
  expected: { filename: string; collectionRevision: number; now?: number },
): cached is CachedTransfer {
  if (!cached) return false
  const now = expected.now ?? Date.now()
  return (
    cached.collectionRevision === expected.collectionRevision &&
    cached.filename === expected.filename &&
    cached.expiresAt > now
  )
}
