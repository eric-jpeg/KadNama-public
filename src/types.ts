export type ScanSource = 'camera' | 'upload'

export interface ScanRecord {
  id: string
  identifier: string
  rawText: string
  confidence: number
  createdAt: string
  source: ScanSource
}

export interface AppSettings {
  /** JavaScript regular-expression source used to validate identifiers. */
  pattern: string
  /** Characters allowed through the OCR whitelist. Empty means unrestricted. */
  whitelist: string
  /** Remove whitespace from OCR output and identifier inputs. */
  stripSpaces: boolean
  /** Automatically capture once the identifier area is steady and readable. */
  autoCapture: boolean
  /** Minimum Tesseract confidence (0-100) accepted by auto-capture. */
  confidenceThreshold: number
}

export interface IdentifierCheck {
  valid: boolean
  message: string
}

export interface ScanCandidate {
  cropDataUrl: string
  rawText: string
  identifier: string
  confidence: number
  source: ScanSource
  check: IdentifierCheck
  /** Original OCR value when common confusions were auto-corrected to match the format. */
  correctedFrom?: string
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Size {
  width: number
  height: number
}

export interface FrameMetrics {
  brightness: number
  contrast: number
  sharpness: number
  signature: Float32Array
}

export interface OcrResult {
  text: string
  confidence: number
  identifier: string
  valid: boolean
  check: IdentifierCheck
  /** Original OCR value when common confusions were auto-corrected to match the format. */
  correctedFrom?: string
  /** True when the successful upload attempt used the 180°-rotated image. */
  rotated?: boolean
}

export type GuideState = 'hidden' | 'searching' | 'steady' | 'reading'

export type StatusTone = 'neutral' | 'ready' | 'working' | 'error'
