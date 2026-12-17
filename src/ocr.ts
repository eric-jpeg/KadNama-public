import { OEM, PSM, createWorker, type Worker } from 'tesseract.js'
import {
  clampConfidence,
  cleanOcrText,
  correctOcrIdentifier,
  validateIdentifier,
} from './identifier'
import type { AppSettings, OcrResult } from './types'

export interface OcrProgressEvent {
  status: string
  progress: number
}

export interface ParsedLine {
  text: string
  confidence: number
}

export interface RecognizeOutput {
  text: string
  confidence: number
  lines: ParsedLine[]
}

export class OcrEngine {
  onProgress?: (event: OcrProgressEvent) => void

  private worker: Worker | null = null
  private initPromise: Promise<Worker> | null = null

  constructor(private readonly baseUrl: string) {}

  private normalizeBase(): string {
    return this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`
  }

  /** Start loading Tesseract (worker, WASM core, English model). */
  async init(): Promise<void> {
    await this.getWorker()
  }

  private async getWorker(): Promise<Worker> {
    if (this.worker) return this.worker
    if (!this.initPromise) {
      this.initPromise = this.createWorker()
    }
    try {
      const worker = await this.initPromise
      this.worker = worker
      return worker
    } catch (error) {
      this.initPromise = null
      throw error
    }
  }

  private async createWorker(): Promise<Worker> {
    const base = this.normalizeBase()
    return createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: `${base}tesseract/worker.min.js`,
      corePath: `${base}tesseract`,
      langPath: `${base}tessdata`,
      workerBlobURL: false,
      gzip: true,
      logger: (message) => {
        this.onProgress?.({ status: message.status, progress: message.progress })
      },
      errorHandler: (error) => {
        console.error('[ocr] worker error', error)
      },
    })
  }

  async recognize(
    canvas: HTMLCanvasElement,
    psm: PSM = PSM.SINGLE_LINE,
    whitelist = '',
  ): Promise<RecognizeOutput> {
    const worker = await this.getWorker()
    await worker.setParameters({
      tessedit_pageseg_mode: psm,
      tessedit_char_whitelist: whitelist,
      preserve_interword_spaces: '0',
      user_defined_dpi: '300',
    })
    const result = await worker.recognize(canvas, {}, { text: true, blocks: true })
    const lines: ParsedLine[] = []
    for (const block of result.data.blocks ?? []) {
      for (const paragraph of block.paragraphs ?? []) {
        for (const line of paragraph.lines ?? []) {
          const text = (line.text ?? '').trim()
          if (!text) continue
          lines.push({ text, confidence: clampConfidence(Number(line.confidence) || 0) })
        }
      }
    }
    return {
      text: result.data.text ?? '',
      confidence: clampConfidence(Number(result.data.confidence) || 0),
      lines,
    }
  }

  /** Score every detected text line and keep the best identifier candidate. */
  private evaluateOutput(output: RecognizeOutput, settings: AppSettings): OcrResult {
    const candidates =
      output.lines.length > 0
        ? output.lines
        : [{ text: output.text, confidence: output.confidence }]

    let best: OcrResult | null = null
    let bestScore = -Infinity

    for (const line of candidates) {
      const rawIdentifier = cleanOcrText(line.text, settings)
      const correction = correctOcrIdentifier(rawIdentifier, settings.pattern)
      const check = validateIdentifier(correction.value, settings.pattern)
      const result: OcrResult = {
        text: line.text,
        confidence: clampConfidence(line.confidence),
        identifier: correction.value,
        valid: check.valid && Boolean(correction.value),
        check,
        ...(correction.corrected ? { correctedFrom: rawIdentifier } : {}),
      }
      const score =
        (result.valid ? 1000 : 0) +
        result.confidence +
        (result.identifier ? 10 : 0) +
        Math.min(result.identifier.length, 20) * 0.1
      if (score > bestScore) {
        best = result
        bestScore = score
      }
    }

    return (
      best ?? {
        text: '',
        confidence: 0,
        identifier: '',
        valid: false,
        check: validateIdentifier('', settings.pattern),
      }
    )
  }

  /** Run OCR across cleaned variants and keep the best candidate. */
  async recognizeVariants(
    variants: HTMLCanvasElement[],
    settings: AppSettings,
    psm: PSM = PSM.SINGLE_LINE,
  ): Promise<OcrResult> {
    let best: OcrResult | null = null
    let bestScore = -Infinity
    let lastError: unknown = null

    for (const variant of variants) {
      try {
        const output = await this.recognize(variant, psm, settings.whitelist)
        const result = this.evaluateOutput(output, settings)
        const score =
          (result.valid ? 1000 : 0) + result.confidence + (result.identifier ? 10 : 0)
        if (score > bestScore) {
          best = result
          bestScore = score
        }
        if (result.valid && result.confidence >= 80) break
      } catch (error) {
        lastError = error
      }
    }

    if (best) return best
    throw lastError instanceof Error ? lastError : new Error('OCR failed.')
  }

  /** Best-effort OCR for a photo chosen from the gallery, including upside-down photos. */
  async recognizeUpload(
    variants: HTMLCanvasElement[],
    settings: AppSettings,
    fallbackVariants: HTMLCanvasElement[] = [],
    rotatedVariants: HTMLCanvasElement[] = [],
    rotatedFallbackVariants: HTMLCanvasElement[] = [],
  ): Promise<OcrResult> {
    const attempts: { variant: HTMLCanvasElement; psm: PSM; rotated: boolean }[] = []
    const addAttempts = (
      groupVariants: HTMLCanvasElement[],
      groupFallback: HTMLCanvasElement[],
      rotated: boolean,
    ) => {
      if (groupVariants[0]) attempts.push({ variant: groupVariants[0], psm: PSM.AUTO, rotated })
      if (groupVariants[1]) attempts.push({ variant: groupVariants[1], psm: PSM.AUTO, rotated })
      if (groupVariants[0]) {
        attempts.push({ variant: groupVariants[0], psm: PSM.SINGLE_BLOCK, rotated })
      }
      if (groupFallback[0]) {
        attempts.push({ variant: groupFallback[0], psm: PSM.SINGLE_BLOCK, rotated })
      }
      if (groupFallback[0]) {
        attempts.push({ variant: groupFallback[0], psm: PSM.AUTO, rotated })
      }
      if (groupFallback[1]) {
        attempts.push({ variant: groupFallback[1], psm: PSM.SINGLE_BLOCK, rotated })
      }
    }

    addAttempts(variants, fallbackVariants, false)
    addAttempts(rotatedVariants, rotatedFallbackVariants, true)

    let best: OcrResult | null = null
    let bestScore = -Infinity
    let lastError: unknown = null

    for (const attempt of attempts) {
      try {
        const output = await this.recognize(attempt.variant, attempt.psm, settings.whitelist)
        const evaluated = this.evaluateOutput(output, settings)
        const result: OcrResult = attempt.rotated ? { ...evaluated, rotated: true } : evaluated
        const score = (result.valid ? 1000 : 0) + result.confidence + (result.identifier ? 10 : 0)
        if (score > bestScore) {
          best = result
          bestScore = score
        }
        if (result.valid && result.identifier && result.confidence >= 70) return result
      } catch (error) {
        lastError = error
      }
    }

    if (best) return best
    throw lastError instanceof Error ? lastError : new Error('OCR failed.')
  }

  async terminate(): Promise<void> {
    const worker = this.worker
    this.worker = null
    this.initPromise = null
    if (worker) await worker.terminate()
  }
}
