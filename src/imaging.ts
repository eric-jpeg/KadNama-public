import type { FrameMetrics, Rect, Size } from './types'

/** ISO/IEC 7810 ID-1 card aspect ratio (85.60 mm x 53.98 mm). */
export const CARD_ASPECT = 85.6 / 54

/** Identifier area relative to the card guide, at the bottom-right corner. */
export const ROI_FRACTION = {
  left: 0.54,
  top: 0.76,
  width: 0.43,
  height: 0.2,
} as const

/** The same identifier area after the card is turned 180° in the guide. */
export const UPSIDE_DOWN_ROI_FRACTION = {
  left: 1 - (ROI_FRACTION.left + ROI_FRACTION.width),
  top: 1 - (ROI_FRACTION.top + ROI_FRACTION.height),
  width: ROI_FRACTION.width,
  height: ROI_FRACTION.height,
} as const

const SIGNATURE_COLS = 16
const SIGNATURE_ROWS = 8
const OCR_PADDING = 28
const OCR_TARGET_WIDTH = 1100
export const UPLOAD_FALLBACK_CROP_FRACTION = 0.55

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

export function computeGuideLayout(stageWidth: number, stageHeight: number): { card: Rect; roi: Rect } {
  const cardWidth = Math.max(
    90,
    Math.min(stageWidth * 0.86, stageHeight * 0.56 * CARD_ASPECT, 460),
  )
  const cardHeight = cardWidth / CARD_ASPECT
  const card: Rect = {
    x: (stageWidth - cardWidth) / 2,
    y: Math.max(stageHeight * 0.14, (stageHeight - cardHeight) / 2 - stageHeight * 0.035),
    width: cardWidth,
    height: cardHeight,
  }
  return { card, roi: roiRectFromCard(card) }
}

export function roiRectFromCard(card: Rect): Rect {
  return {
    x: card.x + card.width * ROI_FRACTION.left,
    y: card.y + card.height * ROI_FRACTION.top,
    width: card.width * ROI_FRACTION.width,
    height: card.height * ROI_FRACTION.height,
  }
}

/** Identifier rectangle for a card aligned upside down (top-left corner). */
export function upsideDownRoiRectFromCard(card: Rect): Rect {
  return {
    x: card.x + card.width * UPSIDE_DOWN_ROI_FRACTION.left,
    y: card.y + card.height * UPSIDE_DOWN_ROI_FRACTION.top,
    width: card.width * UPSIDE_DOWN_ROI_FRACTION.width,
    height: card.height * UPSIDE_DOWN_ROI_FRACTION.height,
  }
}

/**
 * Map a rectangle drawn over the on-screen video (stage coordinates) to the
 * native video frame. Accounts for `object-fit: cover` cropping and for the
 * mirrored preview used by front-facing cameras.
 */
export function mapStageRectToVideo(rect: Rect, stage: Size, video: Size, mirrored: boolean): Rect {
  if (stage.width <= 0 || stage.height <= 0 || video.width <= 0 || video.height <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 }
  }

  const scale = Math.max(stage.width / video.width, stage.height / video.height)
  const renderedWidth = video.width * scale
  const renderedHeight = video.height * scale
  const offsetX = (stage.width - renderedWidth) / 2
  const offsetY = (stage.height - renderedHeight) / 2

  const stageX = mirrored ? stage.width - (rect.x + rect.width) : rect.x
  const rawX = (stageX - offsetX) / scale
  const rawY = (rect.y - offsetY) / scale
  const rawWidth = rect.width / scale
  const rawHeight = rect.height / scale

  const x = clamp(Math.round(rawX), 0, Math.max(0, video.width - 1))
  const y = clamp(Math.round(rawY), 0, Math.max(0, video.height - 1))
  const width = clamp(Math.round(rawWidth), 1, video.width - x)
  const height = clamp(Math.round(rawHeight), 1, video.height - y)

  return { x, y, width, height }
}

/** Compute brightness, contrast, Laplacian sharpness and a stability signature. */
export function analyzeImageData(data: Uint8ClampedArray, width: number, height: number): FrameMetrics {
  const count = width * height
  const gray = new Float32Array(count)
  let sum = 0
  let sumSq = 0

  for (let i = 0, p = 0; i < count; i += 1, p += 4) {
    const luma = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]
    gray[i] = luma
    sum += luma
    sumSq += luma * luma
  }

  const brightness = count ? sum / count : 0
  const variance = count ? sumSq / count - brightness * brightness : 0
  const contrast = Math.sqrt(Math.max(0, variance))

  let lapSum = 0
  let lapSumSq = 0
  let lapCount = 0
  if (width >= 3 && height >= 3) {
    for (let y = 1; y < height - 1; y += 1) {
      const row = y * width
      for (let x = 1; x < width - 1; x += 1) {
        const idx = row + x
        const lap = gray[idx - width] + gray[idx + width] + gray[idx - 1] + gray[idx + 1] - 4 * gray[idx]
        lapSum += lap
        lapSumSq += lap * lap
        lapCount += 1
      }
    }
  }
  const lapMean = lapCount ? lapSum / lapCount : 0
  const sharpness = lapCount ? Math.max(0, lapSumSq / lapCount - lapMean * lapMean) : 0

  const signature = new Float32Array(SIGNATURE_COLS * SIGNATURE_ROWS)
  if (count) {
    for (let gy = 0; gy < SIGNATURE_ROWS; gy += 1) {
      const y0 = Math.floor((gy * height) / SIGNATURE_ROWS)
      const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / SIGNATURE_ROWS))
      for (let gx = 0; gx < SIGNATURE_COLS; gx += 1) {
        const x0 = Math.floor((gx * width) / SIGNATURE_COLS)
        const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / SIGNATURE_COLS))
        let blockSum = 0
        let blockCount = 0
        for (let y = y0; y < Math.min(y1, height); y += 1) {
          const row = y * width
          for (let x = x0; x < Math.min(x1, width); x += 1) {
            blockSum += gray[row + x]
            blockCount += 1
          }
        }
        signature[gy * SIGNATURE_COLS + gx] = blockCount ? blockSum / blockCount : 0
      }
    }
  }

  return { brightness, contrast, sharpness, signature }
}

/** Mean absolute luminance difference between two frame signatures (0-255). */
export function signatureDifference(a: Float32Array, b: Float32Array): number {
  if (!a.length || a.length !== b.length) return 255
  let total = 0
  for (let i = 0; i < a.length; i += 1) total += Math.abs(a[i] - b[i])
  return total / a.length
}

export function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  return canvas
}

export function get2dContext(canvas: HTMLCanvasElement, willReadFrequently = false): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { willReadFrequently })
  if (!ctx) throw new Error('Canvas 2D context is not available in this browser.')
  return ctx
}

/** Copy a native-pixel region out of a playing video element. */
export function extractVideoCrop(video: HTMLVideoElement, rect: Rect): HTMLCanvasElement {
  const sx = clamp(Math.floor(rect.x), 0, Math.max(0, video.videoWidth - 1))
  const sy = clamp(Math.floor(rect.y), 0, Math.max(0, video.videoHeight - 1))
  const sw = clamp(Math.round(rect.width), 1, Math.max(1, video.videoWidth - sx))
  const sh = clamp(Math.round(rect.height), 1, Math.max(1, video.videoHeight - sy))
  const canvas = createCanvas(sw, sh)
  const ctx = get2dContext(canvas)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
  return canvas
}

/**
 * Bottom-right portion of an uploaded photo used as an OCR fallback when
 * whole-image layout analysis misses the small printed identifier.
 */
export function bottomRightCropRect(width: number, height: number): Rect {
  const cropWidth = Math.max(1, Math.min(width, Math.round(width * UPLOAD_FALLBACK_CROP_FRACTION)))
  const cropHeight = Math.max(1, Math.min(height, Math.round(height * UPLOAD_FALLBACK_CROP_FRACTION)))
  return {
    x: Math.max(0, width - cropWidth),
    y: Math.max(0, height - cropHeight),
    width: cropWidth,
    height: cropHeight,
  }
}

export function cropCanvas(source: HTMLCanvasElement, rect: Rect): HTMLCanvasElement {
  const sx = clamp(Math.floor(rect.x), 0, Math.max(0, source.width - 1))
  const sy = clamp(Math.floor(rect.y), 0, Math.max(0, source.height - 1))
  const sw = clamp(Math.round(rect.width), 1, Math.max(1, source.width - sx))
  const sh = clamp(Math.round(rect.height), 1, Math.max(1, source.height - sy))
  const canvas = createCanvas(sw, sh)
  const ctx = get2dContext(canvas)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
  return canvas
}

export function cropBottomRight(source: HTMLCanvasElement): HTMLCanvasElement {
  return cropCanvas(source, bottomRightCropRect(source.width, source.height))
}

/** Rotate a canvas 180° so upside-down text is upright for OCR. */
export function rotateHalfTurn(source: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = createCanvas(source.width, source.height)
  const ctx = get2dContext(canvas)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.translate(canvas.width, canvas.height)
  ctx.rotate(Math.PI)
  ctx.drawImage(source, 0, 0)
  return canvas
}

/** Draw a video region into a fixed-size analysis canvas. */
export function drawAnalysisFrame(
  video: HTMLVideoElement,
  rect: Rect,
  canvas: HTMLCanvasElement,
): ImageData | null {
  const ctx = get2dContext(canvas, true)
  const sx = clamp(Math.floor(rect.x), 0, Math.max(0, video.videoWidth - 1))
  const sy = clamp(Math.floor(rect.y), 0, Math.max(0, video.videoHeight - 1))
  const sw = clamp(Math.round(rect.width), 1, Math.max(1, video.videoWidth - sx))
  const sh = clamp(Math.round(rect.height), 1, Math.max(1, video.videoHeight - sy))
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

function findOtsuThreshold(histogram: Uint32Array, total: number): number {
  let sum = 0
  for (let i = 0; i < 256; i += 1) sum += i * histogram[i]
  let sumBackground = 0
  let weightBackground = 0
  let bestVariance = -1
  let threshold = 127
  for (let i = 0; i < 256; i += 1) {
    weightBackground += histogram[i]
    if (weightBackground === 0) continue
    const weightForeground = total - weightBackground
    if (weightForeground === 0) break
    sumBackground += i * histogram[i]
    const meanBackground = sumBackground / weightBackground
    const meanForeground = (sum - sumBackground) / weightForeground
    const diff = meanBackground - meanForeground
    const variance = weightBackground * weightForeground * diff * diff
    if (variance > bestVariance) {
      bestVariance = variance
      threshold = i
    }
  }
  return threshold
}

function percentileFromHistogram(histogram: Uint32Array, total: number, fraction: number): number {
  const target = total * fraction
  let cumulative = 0
  for (let i = 0; i < 256; i += 1) {
    cumulative += histogram[i]
    if (cumulative >= target) return i
  }
  return 255
}

function paddedCanvasFromGray(
  gray: Uint8ClampedArray,
  width: number,
  height: number,
): HTMLCanvasElement {
  const canvas = createCanvas(width + OCR_PADDING * 2, height + OCR_PADDING * 2)
  const ctx = get2dContext(canvas)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const imageData = ctx.createImageData(width, height)
  for (let i = 0; i < gray.length; i += 1) {
    const value = gray[i]
    const p = i * 4
    imageData.data[p] = value
    imageData.data[p + 1] = value
    imageData.data[p + 2] = value
    imageData.data[p + 3] = 255
  }
  ctx.putImageData(imageData, OCR_PADDING, OCR_PADDING)
  return canvas
}

/**
 * Produce clean, upscaled OCR inputs from a raw camera crop:
 * 1. grayscale with contrast stretch and automatic inversion for light-on-dark print
 * 2. Otsu-binarised version to cut through uneven lighting or shadows
 */
export function preprocessForOcr(source: HTMLCanvasElement): HTMLCanvasElement[] {
  const scale = clamp(OCR_TARGET_WIDTH / Math.max(1, source.width), 1, 5)
  const targetWidth = Math.min(2200, Math.max(1, Math.round(source.width * scale)))
  const targetHeight = Math.min(2200, Math.max(1, Math.round(source.height * scale)))

  const scaled = createCanvas(targetWidth, targetHeight)
  const sctx = get2dContext(scaled, true)
  sctx.imageSmoothingEnabled = true
  sctx.imageSmoothingQuality = 'high'
  sctx.drawImage(source, 0, 0, targetWidth, targetHeight)
  const sourceData = sctx.getImageData(0, 0, targetWidth, targetHeight).data

  const count = targetWidth * targetHeight
  const gray = new Uint8ClampedArray(count)
  const histogram = new Uint32Array(256)
  for (let i = 0, p = 0; i < count; i += 1, p += 4) {
    const luma = Math.round(0.299 * sourceData[p] + 0.587 * sourceData[p + 1] + 0.114 * sourceData[p + 2])
    gray[i] = luma
    histogram[luma] += 1
  }

  const median = percentileFromHistogram(histogram, count, 0.5)
  if (median < 128) {
    for (let i = 0; i < count; i += 1) gray[i] = 255 - gray[i]
  }

  const adjustedHistogram = new Uint32Array(256)
  for (let i = 0; i < count; i += 1) adjustedHistogram[gray[i]] += 1

  const low = percentileFromHistogram(adjustedHistogram, count, 0.02)
  const high = percentileFromHistogram(adjustedHistogram, count, 0.98)
  const range = Math.max(1, high - low)
  const contrastGray = new Uint8ClampedArray(count)
  const contrastHistogram = new Uint32Array(256)
  for (let i = 0; i < count; i += 1) {
    const value = clamp(Math.round(((gray[i] - low) * 255) / range), 0, 255)
    contrastGray[i] = value
    contrastHistogram[value] += 1
  }

  const threshold = findOtsuThreshold(contrastHistogram, count)
  const binaryGray = new Uint8ClampedArray(count)
  for (let i = 0; i < count; i += 1) {
    binaryGray[i] = contrastGray[i] > threshold ? 255 : 0
  }

  return [
    paddedCanvasFromGray(contrastGray, targetWidth, targetHeight),
    paddedCanvasFromGray(binaryGray, targetWidth, targetHeight),
  ]
}

/** Smaller JPEG preview for the review sheet. */
export function makePreviewDataUrl(canvas: HTMLCanvasElement, maxWidth = 720): string {
  if (canvas.width <= maxWidth) return canvas.toDataURL('image/jpeg', 0.9)
  const scale = maxWidth / canvas.width
  const preview = createCanvas(maxWidth, Math.max(1, Math.round(canvas.height * scale)))
  const ctx = get2dContext(preview)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(canvas, 0, 0, preview.width, preview.height)
  return preview.toDataURL('image/jpeg', 0.86)
}

/** Decode a photo chosen from the gallery, respecting EXIF orientation. */
export async function loadImageFile(file: File): Promise<HTMLCanvasElement> {
  if (!file.type.startsWith('image/')) throw new Error('Please choose an image file.')

  let source: CanvasImageSource
  let width = 0
  let height = 0
  let release: (() => void) | undefined

  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    source = bitmap
    width = bitmap.width
    height = bitmap.height
    release = () => bitmap.close()
  } catch {
    const url = URL.createObjectURL(file)
    try {
      const image = new Image()
      image.src = url
      await image.decode()
      source = image
      width = image.naturalWidth
      height = image.naturalHeight
      release = () => URL.revokeObjectURL(url)
    } catch {
      URL.revokeObjectURL(url)
      throw new Error('That image could not be opened. Try a JPEG or PNG photo.')
    }
  }

  try {
    if (!width || !height) throw new Error('The selected image is empty.')
    const maxDimension = 2200
    const scale = Math.min(1, maxDimension / Math.max(width, height))
    const canvas = createCanvas(width * scale, height * scale)
    const ctx = get2dContext(canvas)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
    return canvas
  } finally {
    release?.()
  }
}
