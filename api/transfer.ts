import type { IncomingMessage, ServerResponse } from 'node:http'
import { BlobNotFoundError, del, get, head, list, put } from '@vercel/blob'

const TRANSFER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ123456789'
const TRANSFER_CODE_LENGTH = 6
const TRANSFER_TTL_MS = 10 * 60 * 1000
const TRANSFER_XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MAX_TRANSFER_BYTES = 2 * 1024 * 1024
const MAX_BODY_BYTES = 3_500_000
const MAX_CODE_ATTEMPTS = 8
const MAX_FILENAME_STEM_LENGTH = 120

type RequestWithBody = IncomingMessage & { body?: unknown }

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly code = 'REQUEST_ERROR',
  ) {
    super(message)
  }
}

function normalizeTransferCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function validateTransferCode(raw: string): { valid: boolean; code: string; message: string } {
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

function generateTransferCode(): string {
  const alphabetLength = TRANSFER_CODE_ALPHABET.length
  const maxUnbiased = Math.floor(256 / alphabetLength) * alphabetLength
  let code = ''
  while (code.length < TRANSFER_CODE_LENGTH) {
    const bytes = new Uint8Array(TRANSFER_CODE_LENGTH - code.length + 8)
    globalThis.crypto.getRandomValues(bytes)
    for (const byte of bytes) {
      if (byte >= maxUnbiased) continue
      code += TRANSFER_CODE_ALPHABET[byte % alphabetLength]
      if (code.length === TRANSFER_CODE_LENGTH) break
    }
  }
  return code
}

async function hashTransferCode(code: string): Promise<string> {
  const data = new TextEncoder().encode(code)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function transferBlobPathname(codeHash: string): string {
  return `transfers/${codeHash}.xlsx`
}

function transferNamePathname(codeHash: string): string {
  return `transfers/${codeHash}.name.txt`
}

function sanitizeFilename(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const stem = raw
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
  return stem ? `${stem}.xlsx` : null
}

function isTransferExpired(uploadedAt: Date, now = Date.now()): boolean {
  const uploaded = uploadedAt.getTime()
  if (!Number.isFinite(uploaded)) return true
  return now >= uploaded + TRANSFER_TTL_MS
}

function setNoStore(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store')
}

function sendJson(res: ServerResponse, statusCode: number, payload: Record<string, unknown>): void {
  setNoStore(res)
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

async function readJsonBody(req: RequestWithBody): Promise<unknown> {
  const existing = req.body
  if (existing !== undefined) {
    if (typeof existing === 'string') return JSON.parse(existing)
    if (Buffer.isBuffer(existing)) return JSON.parse(existing.toString('utf8'))
    return existing
  }

  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'The Excel file is too large to send.')
    chunks.push(buffer)
  }
  if (!chunks.length) throw new HttpError(400, 'Missing request body.')
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'Invalid JSON request body.')
  }
}

function decodeXlsx(data: unknown): Buffer {
  if (typeof data !== 'string' || !data) {
    throw new HttpError(400, 'Missing Excel file data.')
  }
  let bytes: Buffer
  try {
    bytes = Buffer.from(data, 'base64')
  } catch {
    throw new HttpError(400, 'Invalid Excel file data.')
  }
  if (!bytes.length) throw new HttpError(400, 'The Excel file is empty.')
  if (bytes.length > MAX_TRANSFER_BYTES) {
    throw new HttpError(413, 'The Excel file is too large to send.')
  }
  // XLSX files are ZIP archives; reject unrelated payloads early.
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw new HttpError(400, 'Only XLSX Excel files can be sent.')
  }
  return bytes
}

async function cleanupExpiredTransfers(): Promise<void> {
  try {
    const result = await list({ prefix: 'transfers/', limit: 100 })
    const expired = result.blobs
      .filter((blob) => isTransferExpired(blob.uploadedAt))
      .map((blob) => blob.pathname)
    if (expired.length) await del(expired)
  } catch {
    // Opportunistic cleanup; expiry is always enforced on download.
  }
}

async function createTransfer(
  bytes: Buffer,
  filename: string | null,
): Promise<{ code: string; expiresAt: number }> {
  await cleanupExpiredTransfers()
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
    const code = generateTransferCode()
    const hash = await hashTransferCode(code)
    const pathname = transferBlobPathname(hash)
    try {
      await put(pathname, bytes, {
        access: 'private',
        addRandomSuffix: false,
        allowOverwrite: false,
        contentType: TRANSFER_XLSX_MIME,
        cacheControlMaxAge: 60,
        ttlDays: 1,
      })
    } catch (error) {
      const maybeConflict =
        error instanceof Error && /exist|overwrite|precondition|conflict/i.test(error.message)
      if (maybeConflict) continue
      throw error
    }

    if (filename) {
      try {
        await put(transferNamePathname(hash), filename, {
          access: 'private',
          addRandomSuffix: false,
          allowOverwrite: false,
          contentType: 'text/plain; charset=utf-8',
          cacheControlMaxAge: 60,
          ttlDays: 1,
        })
      } catch (error) {
        try {
          await del(pathname)
        } catch {
          // Best-effort rollback; the orphaned blob expires automatically.
        }
        throw error
      }
    }
    return { code, expiresAt: Date.now() + TRANSFER_TTL_MS }
  }
  throw new Error('Could not allocate a unique transfer code.')
}

async function readTransferFilename(codeHash: string): Promise<string | null> {
  try {
    const blob = await get(transferNamePathname(codeHash), { access: 'private', useCache: false })
    if (!blob || blob.statusCode !== 200) return null
    const reader = blob.stream.getReader()
    let text = ''
    try {
      const decoder = new TextDecoder()
      while (text.length < 512) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) text += decoder.decode(value, { stream: true })
      }
      text += decoder.decode()
    } finally {
      reader.releaseLock()
    }
    return sanitizeFilename(text)
  } catch {
    return null
  }
}

async function handleUpload(req: RequestWithBody, res: ServerResponse): Promise<void> {
  const body = await readJsonBody(req)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid request body.')
  }
  const payload = body as { data?: unknown; filename?: unknown }
  const bytes = decodeXlsx(payload.data)
  const filename = sanitizeFilename(payload.filename)
  const result = await createTransfer(bytes, filename)
  sendJson(res, 201, { code: result.code, expiresAt: result.expiresAt })
}

async function handleDownload(req: RequestWithBody, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const check = validateTransferCode(url.searchParams.get('code') ?? '')
  if (!check.valid) {
    sendJson(res, 400, { error: 'INVALID_CODE', message: check.message })
    return
  }

  const hash = await hashTransferCode(check.code)
  const pathname = transferBlobPathname(hash)

  let metadata
  try {
    metadata = await head(pathname)
  } catch (error) {
    if (
      error instanceof BlobNotFoundError ||
      (error instanceof Error && /not found|does not exist|404/i.test(error.message))
    ) {
      sendJson(res, 404, { error: 'NOT_FOUND', message: 'Code not found or expired. Ask for a new code.' })
      return
    }
    throw error
  }

  if (isTransferExpired(metadata.uploadedAt)) {
    try {
      await Promise.allSettled([del(pathname), del(transferNamePathname(hash))])
    } catch {
      // Lazy cleanup; the code is still rejected.
    }
    sendJson(res, 410, { error: 'EXPIRED', message: 'This code has expired. Ask for a new code.' })
    return
  }

  const blob = await get(pathname, { access: 'private', useCache: false })
  if (!blob || blob.statusCode !== 200) {
    sendJson(res, 404, { error: 'NOT_FOUND', message: 'Code not found or expired. Ask for a new code.' })
    return
  }

  const chunks: Uint8Array[] = []
  let total = 0
  const reader = blob.stream.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > MAX_TRANSFER_BYTES) {
        throw new HttpError(413, 'The stored Excel file is too large.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const body = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))
  const storedFilename = await readTransferFilename(hash)
  const filename = storedFilename ?? `kadnama-identifiers-${check.code}.xlsx`
  const asciiFilename = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  setNoStore(res)
  res.statusCode = 200
  res.setHeader('Content-Type', TRANSFER_XLSX_MIME)
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  )
  res.setHeader('Content-Length', String(body.length))
  res.end(body)
}

export default async function handler(req: RequestWithBody, res: ServerResponse): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase()
  try {
    if (method === 'POST') {
      await handleUpload(req, res)
      return
    }
    if (method === 'GET') {
      await handleDownload(req, res)
      return
    }
    res.setHeader('Allow', 'GET, POST')
    sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' })
  } catch (error) {
    if (error instanceof HttpError) {
      sendJson(res, error.statusCode, { error: error.code, message: error.message })
      return
    }
    console.error('[api/transfer] request failed', error instanceof Error ? error.message : 'unknown error')
    sendJson(res, 500, { error: 'SERVER_ERROR', message: 'The transfer service is unavailable. Try again.' })
  }
}
