import { describe, expect, it } from 'vitest'
import {
  UPLOAD_FALLBACK_CROP_FRACTION,
  UPSIDE_DOWN_ROI_FRACTION,
  analyzeImageData,
  bottomRightCropRect,
  computeGuideLayout,
  mapStageRectToVideo,
  roiRectFromCard,
  signatureDifference,
  upsideDownRoiRectFromCard,
} from './imaging'

describe('guide layout', () => {
  it('keeps the card and ROI inside the stage', () => {
    const { card, roi } = computeGuideLayout(390, 844)
    expect(card.x).toBeGreaterThanOrEqual(0)
    expect(card.y).toBeGreaterThan(0)
    expect(card.x + card.width).toBeLessThanOrEqual(390)
    expect(card.y + card.height).toBeLessThan(844)
    expect(roi.x).toBeGreaterThan(card.x + card.width * 0.5)
    expect(roi.y).toBeGreaterThan(card.y + card.height * 0.7)
    expect(roi.x + roi.width).toBeLessThanOrEqual(card.x + card.width)
    expect(roi.y + roi.height).toBeLessThanOrEqual(card.y + card.height)
  })

  it('builds the ROI from the documented fractions', () => {
    const roi = roiRectFromCard({ x: 100, y: 50, width: 200, height: 100 })
    expect(roi).toEqual({ x: 208, y: 126, width: 86, height: 20 })
  })

  it('maps the identifier region to the top-left when the card is upside down', () => {
    const card = { x: 100, y: 50, width: 200, height: 100 }
    const upright = roiRectFromCard(card)
    const flipped = upsideDownRoiRectFromCard(card)
    expect(flipped).toEqual({ x: 106, y: 54, width: 86, height: 20 })
    expect(UPSIDE_DOWN_ROI_FRACTION.left).toBeCloseTo(1 - (0.54 + 0.43))
    expect(UPSIDE_DOWN_ROI_FRACTION.top).toBeCloseTo(1 - (0.76 + 0.2))
    // Rotating the guide 180° maps the upright ROI exactly onto the flipped ROI.
    expect(card.x + card.width - (upright.x - card.x + upright.width)).toBe(flipped.x)
    expect(card.y + card.height - (upright.y - card.y + upright.height)).toBe(flipped.y)
  })

  it('crops the bottom-right fallback region inside the image bounds', () => {
    const rect = bottomRightCropRect(4032, 3024)
    expect(rect.width).toBe(Math.round(4032 * UPLOAD_FALLBACK_CROP_FRACTION))
    expect(rect.height).toBe(Math.round(3024 * UPLOAD_FALLBACK_CROP_FRACTION))
    expect(rect.x).toBe(4032 - rect.width)
    expect(rect.y).toBe(3024 - rect.height)
    expect(rect.x + rect.width).toBe(4032)
    expect(rect.y + rect.height).toBe(3024)
    expect(bottomRightCropRect(1, 1)).toEqual({ x: 0, y: 0, width: 1, height: 1 })
  })
})

describe('stage-to-video mapping', () => {
  it('maps directly when the stage and video have the same aspect ratio', () => {
    const mapped = mapStageRectToVideo(
      { x: 100, y: 50, width: 50, height: 25 },
      { width: 400, height: 800 },
      { width: 200, height: 400 },
      false,
    )
    expect(mapped).toEqual({ x: 50, y: 25, width: 25, height: 13 })
  })

  it('accounts for object-fit cover cropping in portrait', () => {
    // 1920x1080 video covers a 390x844 stage: scale 844/1080, horizontal crop.
    const mapped = mapStageRectToVideo(
      { x: 195, y: 422, width: 195, height: 84 },
      { width: 390, height: 844 },
      { width: 1920, height: 1080 },
      false,
    )
    const scale = 844 / 1080
    const offsetX = (390 - 1920 * scale) / 2
    expect(mapped.x).toBe(Math.round((195 - offsetX) / scale))
    expect(mapped.y).toBe(Math.round(422 / scale))
    expect(mapped.width).toBe(Math.round(195 / scale))
    expect(mapped.height).toBe(Math.round(84 / scale))
  })

  it('maps mirrored previews back to the unmirrored video frame', () => {
    const rect = { x: 100, y: 100, width: 100, height: 50 }
    const stage = { width: 400, height: 400 }
    const video = { width: 400, height: 400 }
    const normal = mapStageRectToVideo(rect, stage, video, false)
    const mirrored = mapStageRectToVideo(rect, stage, video, true)
    expect(normal.x).toBe(100)
    expect(mirrored.x).toBe(200)
    expect(mirrored.width).toBe(100)
  })

  it('returns a safe empty rectangle for invalid dimensions', () => {
    expect(
      mapStageRectToVideo(
        { x: 10, y: 10, width: 10, height: 10 },
        { width: 0, height: 0 },
        { width: 100, height: 100 },
        false,
      ),
    ).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })
})

function makePattern(width: number, height: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = (y * width + x) * 4
      const bar = x >= width * 0.2 && x < width * 0.8 && y >= height * 0.3 && y < height * 0.7
      const value = bar && x % 6 < 3 && y % 8 < 5 ? 20 : 245
      data[p] = value
      data[p + 1] = value
      data[p + 2] = value
      data[p + 3] = 255
    }
  }
  return data
}

describe('frame analysis', () => {
  it('detects a blank frame as low-contrast and unsharp', () => {
    const width = 80
    const height = 40
    const data = new Uint8ClampedArray(width * height * 4).fill(255)
    const metrics = analyzeImageData(data, width, height)
    expect(metrics.brightness).toBeCloseTo(255, 3)
    expect(metrics.contrast).toBeLessThan(1)
    expect(metrics.sharpness).toBeLessThan(1)
  })

  it('scores high contrast printed text as sharp', () => {
    const width = 180
    const height = 80
    const metrics = analyzeImageData(makePattern(width, height), width, height)
    expect(metrics.brightness).toBeGreaterThan(120)
    expect(metrics.contrast).toBeGreaterThan(50)
    expect(metrics.sharpness).toBeGreaterThan(45)
  })

  it('reports no motion for identical signatures and detects a shifted pattern', () => {
    const width = 180
    const height = 80
    const a = analyzeImageData(makePattern(width, height), width, height)
    const same = analyzeImageData(makePattern(width, height), width, height)
    const shifted = new Float32Array(a.signature.length)
    shifted.fill(0)
    expect(signatureDifference(a.signature, same.signature)).toBe(0)
    expect(signatureDifference(a.signature, shifted)).toBeGreaterThan(8.5)
  })
})
