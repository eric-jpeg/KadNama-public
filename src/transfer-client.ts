import {
  MAX_TRANSFER_BYTES,
  TRANSFER_API_PATH,
  TRANSFER_CODE_LENGTH,
  normalizeTransferCode,
} from './transfer'

export interface TransferUploadResult {
  code: string
  expiresAt: number
}

export interface TransferDownloadResult {
  blob: Blob
  filename: string
}

interface ErrorResponse {
  error?: string
  message?: string
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

async function readError(response: Response, fallback: string): Promise<string> {
  try {
    const data = (await response.json()) as ErrorResponse
    if (data.message) return data.message
  } catch {
    // Ignore non-JSON error bodies.
  }
  return fallback
}

export async function uploadTransferXlsx(
  blob: Blob,
  filename?: string,
): Promise<TransferUploadResult> {
  if (!blob.size) throw new Error('There is no Excel file to send.')
  if (blob.size > MAX_TRANSFER_BYTES) {
    throw new Error('The Excel file is too large to send to a PC.')
  }
  const data = await blobToBase64(blob)
  let response: Response
  try {
    response = await fetch(TRANSFER_API_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data, ...(filename ? { filename } : {}) }),
    })
  } catch {
    throw new Error('Could not connect to the transfer service. Check your connection and try again.')
  }
  if (!response.ok) {
    throw new Error(await readError(response, 'Could not create a transfer code. Try again.'))
  }
  const result = (await response.json()) as Partial<TransferUploadResult>
  if (
    typeof result.code !== 'string' ||
    result.code.length !== TRANSFER_CODE_LENGTH ||
    typeof result.expiresAt !== 'number'
  ) {
    throw new Error('The transfer service returned an unexpected response.')
  }
  return { code: result.code, expiresAt: result.expiresAt }
}

export async function downloadTransferXlsx(rawCode: string): Promise<TransferDownloadResult> {
  const code = normalizeTransferCode(rawCode)
  let response: Response
  try {
    response = await fetch(`${TRANSFER_API_PATH}?code=${encodeURIComponent(code)}`, {
      method: 'GET',
      headers: { Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    })
  } catch {
    throw new Error('Could not connect to the transfer service. Check your connection and try again.')
  }
  if (!response.ok) {
    throw new Error(await readError(response, 'Could not download the Excel file. Try again.'))
  }
  const blob = await response.blob()
  const disposition = response.headers.get('Content-Disposition') ?? ''
  return { blob, filename: filenameFromDisposition(disposition, code) }
}

function filenameFromDisposition(disposition: string, code: string): string {
  const extended = disposition.match(/filename\*=UTF-8''([^;]+)/i)
  if (extended?.[1]) {
    try {
      return decodeURIComponent(extended[1].trim().replace(/^"|"$/g, ''))
    } catch {
      // Fall through to the ASCII filename parameter.
    }
  }
  const plain = disposition.match(/filename="?([^";]+)"?/i)
  const name = plain?.[1]?.trim()
  return name || `kadnama-identifiers-${code}.xlsx`
}
