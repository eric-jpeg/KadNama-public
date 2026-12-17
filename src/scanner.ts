import { PSM } from 'tesseract.js'
import {
  challengeManualFallback,
  clearManualFallback,
  createManualFallback,
  showManualFallback,
} from './fallback'
import {
  analyzeImageData,
  computeGuideLayout,
  drawAnalysisFrame,
  extractVideoCrop,
  makePreviewDataUrl,
  mapStageRectToVideo,
  preprocessForOcr,
  rotateHalfTurn,
  signatureDifference,
  upsideDownRoiRectFromCard,
} from './imaging'
import type { OcrEngine } from './ocr'
import {
  MAX_MOTION,
  SHAKE_FRAMES_BEFORE_PROMPT,
  STABLE_FRAMES_REQUIRED,
  updateStability,
} from './stability'
import type {
  AppSettings,
  FrameMetrics,
  GuideState,
  Rect,
  ScanCandidate,
  StatusTone,
} from './types'

export type CameraState = 'starting' | 'live' | 'stopped' | 'error'
export type CaptureTrigger = 'auto' | 'manual'

export interface ScannerCallbacks {
  onGuideLayout: (card: Rect, roi: Rect) => void
  onGuideOrientation: (upsideDown: boolean) => void
  onGuideState: (state: GuideState) => void
  onStatus: (message: string, tone: StatusTone) => void
  onCandidate: (candidate: ScanCandidate, trigger: CaptureTrigger) => void
  onManualFallback: (visible: boolean) => void
  onCameraState: (state: CameraState, message?: string) => void
  onTorch: (available: boolean, enabled: boolean) => void
}

interface ScannerOptions {
  video: HTMLVideoElement
  stage: HTMLElement
  ocr: OcrEngine
  getSettings: () => AppSettings
  callbacks: ScannerCallbacks
}

const ANALYSIS_WIDTH = 360
const FRAME_INTERVAL_MS = 90
const MIN_BRIGHTNESS = 32
const MAX_BRIGHTNESS = 247
const MIN_CONTRAST = 16
const MIN_SHARPNESS = 36

type ExtendedMediaTrackCapabilities = MediaTrackCapabilities & { torch?: boolean }

export class CameraScanner {
  private readonly video: HTMLVideoElement
  private readonly stage: HTMLElement
  private readonly ocr: OcrEngine
  private readonly getSettings: () => AppSettings
  private readonly callbacks: ScannerCallbacks

  private readonly analysisCanvas: HTMLCanvasElement
  private readonly resizeObserver: ResizeObserver

  private stream: MediaStream | null = null
  private track: MediaStreamTrack | null = null
  private facingMode: 'environment' | 'user' = 'environment'
  private running = false
  private paused = false
  private destroyed = false
  private startToken = 0
  private rafId = 0
  private lastFrameTime = 0

  private guide: { card: Rect; roi: Rect } = {
    card: { x: 0, y: 0, width: 0, height: 0 },
    roi: { x: 0, y: 0, width: 0, height: 0 },
  }
  private previousSignatures: [Float32Array | null, Float32Array | null] = [null, null]
  private activeRegion: 0 | 1 = 0
  private guideUpsideDown = false
  private stableFrames = 0
  private shakeFrames = 0
  private ocrBusy = false
  private cooldownUntil = 0
  private noticeMessage = ''
  private noticeUntil = 0

  private torchSupported = false
  private torchOn = false
  private statusKey = ''
  private guideState: GuideState = 'hidden'
  private manualFallback = createManualFallback()

  constructor(options: ScannerOptions) {
    this.video = options.video
    this.stage = options.stage
    this.ocr = options.ocr
    this.getSettings = options.getSettings
    this.callbacks = options.callbacks

    this.analysisCanvas = document.createElement('canvas')
    this.analysisCanvas.width = ANALYSIS_WIDTH
    this.analysisCanvas.height = 160

    this.resizeObserver = new ResizeObserver(() => this.updateGuideLayout())
    this.resizeObserver.observe(this.stage)
    this.updateGuideLayout()
  }

  updateGuideLayout(): void {
    const width = this.stage.clientWidth
    const height = this.stage.clientHeight
    if (!width || !height) return
    this.guide = computeGuideLayout(width, height)
    const ratio = this.guide.roi.width / Math.max(1, this.guide.roi.height)
    const analysisHeight = Math.max(40, Math.min(240, Math.round(ANALYSIS_WIDTH / Math.max(1, ratio))))
    if (this.analysisCanvas.height !== analysisHeight) {
      this.analysisCanvas.height = analysisHeight
    }
    this.callbacks.onGuideLayout(this.guide.card, this.guide.roi)
  }

  isRunning(): boolean {
    return this.running
  }

  getFacingMode(): 'environment' | 'user' {
    return this.facingMode
  }

  async start(): Promise<boolean> {
    if (this.destroyed) return false
    const token = ++this.startToken
    this.stopStream()
    this.running = false
    this.ocrBusy = false
    this.stableFrames = 0
    this.shakeFrames = 0
    this.previousSignatures = [null, null]
    this.activeRegion = 0
    this.setGuideOrientation(false)
    this.cooldownUntil = 0
    this.noticeUntil = 0
    this.resetManualFallback()
    this.setGuideState('hidden')
    this.callbacks.onCameraState('starting')
    this.callbacks.onStatus('Starting camera…', 'neutral')

    if (!window.isSecureContext) {
      this.fail(
        'Camera access needs HTTPS. Open the deployed HTTPS link, or upload a photo instead.',
      )
      return false
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      this.fail('This browser does not support live camera scanning. Upload a photo instead.')
      return false
    }

    this.video.style.transform = this.facingMode === 'user' ? 'scaleX(-1)' : 'none'

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: this.facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30 },
        },
      })
      if (token !== this.startToken || this.destroyed) {
        stream.getTracks().forEach((track) => track.stop())
        return false
      }

      this.stream = stream
      this.track = stream.getVideoTracks()[0] ?? null
      this.video.srcObject = stream
      this.video.muted = true
      this.video.playsInline = true

      if (this.video.readyState < 1) {
        await new Promise<void>((resolve) => {
          const onLoaded = () => resolve()
          this.video.addEventListener('loadedmetadata', onLoaded, { once: true })
          window.setTimeout(() => {
            this.video.removeEventListener('loadedmetadata', onLoaded)
            resolve()
          }, 1500)
        })
      }
      await this.video.play()
      if (token !== this.startToken || this.destroyed) return false

      const capabilities = (
        this.track?.getCapabilities?.() as ExtendedMediaTrackCapabilities | undefined
      )
      this.torchSupported = Boolean(capabilities?.torch)
      this.torchOn = false
      this.callbacks.onTorch(this.torchSupported, false)

      this.running = true
      this.paused = false
      this.lastFrameTime = 0
      this.updateGuideLayout()
      this.callbacks.onCameraState('live')
      this.setGuideState('searching')
      this.updateStatus('Align the card inside the frame', 'neutral')
      if (!this.rafId) {
        this.rafId = requestAnimationFrame(this.loop)
      }
      return true
    } catch (error) {
      if (token !== this.startToken || this.destroyed) return false
      this.stopStream()
      this.fail(this.describeCameraError(error))
      return false
    }
  }

  private fail(message: string): void {
    this.running = false
    this.resetManualFallback()
    this.setGuideState('hidden')
    this.callbacks.onTorch(false, false)
    this.callbacks.onCameraState('error', message)
    this.callbacks.onStatus(message, 'error')
  }

  private describeCameraError(error: unknown): string {
    const name = error instanceof DOMException ? error.name : ''
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return 'Camera permission was denied. Allow camera access in your browser, then tap Retry.'
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      return 'No usable camera was found on this device. You can upload a photo instead.'
    }
    if (name === 'NotReadableError' || name === 'AbortError') {
      return 'The camera is busy in another app. Close it, then tap Retry.'
    }
    return 'Could not start the camera. Check browser permissions, then tap Retry.'
  }

  /** Stop the camera while keeping the scanner ready to start again. */
  stopCamera(): void {
    if (this.destroyed) return
    this.startToken += 1
    cancelAnimationFrame(this.rafId)
    this.rafId = 0
    this.stopStream()
    this.running = false
    this.paused = false
    this.ocrBusy = false
    this.stableFrames = 0
    this.shakeFrames = 0
    this.previousSignatures = [null, null]
    this.activeRegion = 0
    this.setGuideOrientation(false)
    this.cooldownUntil = 0
    this.noticeUntil = 0
    this.resetManualFallback()
    this.setGuideState('hidden')
    this.callbacks.onTorch(false, false)
    this.callbacks.onCameraState('stopped')
  }

  stop(): void {
    this.destroyed = true
    this.startToken += 1
    this.resizeObserver.disconnect()
    cancelAnimationFrame(this.rafId)
    this.rafId = 0
    this.stopStream()
    this.running = false
    this.paused = false
    this.ocrBusy = false
    this.stableFrames = 0
    this.shakeFrames = 0
    this.previousSignatures = [null, null]
  }

  private stopStream(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop())
      this.stream = null
    }
    this.track = null
    this.video.srcObject = null
    this.torchSupported = false
    this.torchOn = false
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return
    this.paused = paused
    this.stableFrames = 0
    this.shakeFrames = 0
    this.previousSignatures = [null, null]
    this.noticeUntil = 0
    this.resetManualFallback()
    if (paused) {
      this.setGuideState('hidden')
    } else if (this.running) {
      this.cooldownUntil = Date.now() + 800
      this.lastFrameTime = 0
      this.setGuideState('searching')
      this.updateStatus('Align the card inside the frame', 'neutral')
    }
  }

  async switchCamera(): Promise<void> {
    if (this.destroyed) return
    const previous = this.facingMode
    this.facingMode = previous === 'environment' ? 'user' : 'environment'
    const ok = await this.start()
    if (!ok && !this.destroyed) {
      this.facingMode = previous
      await this.start()
    }
  }

  async toggleTorch(): Promise<void> {
    if (!this.track || !this.torchSupported) return
    const next = !this.torchOn
    try {
      await this.track.applyConstraints({
        advanced: [{ torch: next }],
      } as unknown as MediaTrackConstraints)
      this.torchOn = next
      this.callbacks.onTorch(this.torchSupported, this.torchOn)
    } catch (error) {
      console.warn('[scanner] torch unavailable', error)
      this.torchSupported = false
      this.torchOn = false
      this.callbacks.onTorch(false, false)
    }
  }

  captureManual(): void {
    if (!this.running || this.paused || this.ocrBusy) return
    if (this.video.readyState < 2 || !this.video.videoWidth) return
    void this.runOcr('manual')
  }

  private setGuideState(state: GuideState): void {
    if (this.guideState === state) return
    this.guideState = state
    this.callbacks.onGuideState(state)
  }

  private setGuideOrientation(upsideDown: boolean): void {
    if (this.guideUpsideDown === upsideDown) return
    this.guideUpsideDown = upsideDown
    this.callbacks.onGuideOrientation(upsideDown)
  }

  private noteManualFallbackChallenge(now: number): void {
    if (challengeManualFallback(this.manualFallback, now)) {
      this.callbacks.onManualFallback(true)
    }
  }

  private revealManualFallback(): void {
    if (showManualFallback(this.manualFallback)) {
      this.callbacks.onManualFallback(true)
    }
  }

  private resetManualFallback(): void {
    if (clearManualFallback(this.manualFallback)) {
      this.callbacks.onManualFallback(false)
    }
  }

  private updateStatus(message: string, tone: StatusTone): void {
    const key = `${tone}|${message}`
    if (key === this.statusKey) return
    this.statusKey = key
    this.callbacks.onStatus(message, tone)
  }

  private loop = (time: number): void => {
    if (this.destroyed) return
    this.rafId = requestAnimationFrame(this.loop)
    if (!this.running || this.paused || this.ocrBusy) return
    if (time - this.lastFrameTime < FRAME_INTERVAL_MS) return
    this.lastFrameTime = time

    const video = this.video
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return
    if (!this.track || this.track.readyState !== 'live') return

    const stage = { width: this.stage.clientWidth, height: this.stage.clientHeight }
    if (!stage.width || !stage.height) return
    const videoSize = { width: video.videoWidth, height: video.videoHeight }
    const mirrored = this.facingMode === 'user'
    const normalVideoRect = mapStageRectToVideo(
      this.guide.roi,
      stage,
      videoSize,
      mirrored,
    )
    if (normalVideoRect.width < 8 || normalVideoRect.height < 4) return

    const normalImageData = drawAnalysisFrame(video, normalVideoRect, this.analysisCanvas)
    if (!normalImageData) return
    const normalMetrics = analyzeImageData(
      normalImageData.data,
      normalImageData.width,
      normalImageData.height,
    )

    const flippedVideoRect = mapStageRectToVideo(
      upsideDownRoiRectFromCard(this.guide.card),
      stage,
      videoSize,
      mirrored,
    )
    let flippedMetrics: FrameMetrics | null = null
    if (flippedVideoRect.width >= 8 && flippedVideoRect.height >= 4) {
      const flippedImageData = drawAnalysisFrame(video, flippedVideoRect, this.analysisCanvas)
      if (flippedImageData) {
        flippedMetrics = analyzeImageData(
          flippedImageData.data,
          flippedImageData.width,
          flippedImageData.height,
        )
      }
    }

    // Pick whichever identifier corner looks most like printed text.
    const regionScore = (value: FrameMetrics) =>
      value.contrast + Math.sqrt(Math.max(0, value.sharpness)) * 4
    let region: 0 | 1 = this.activeRegion
    let metrics = region === 0 ? normalMetrics : (flippedMetrics ?? normalMetrics)
    if (flippedMetrics) {
      const activeMetrics = region === 0 ? normalMetrics : flippedMetrics
      const otherMetrics = region === 0 ? flippedMetrics : normalMetrics
      const activeScore = regionScore(activeMetrics)
      const otherScore = regionScore(otherMetrics)
      if (otherScore > activeScore * 1.15 && otherScore - activeScore > 12) {
        region = region === 0 ? 1 : 0
        metrics = region === 0 ? normalMetrics : flippedMetrics
      }
    }
    if (region !== this.activeRegion) {
      this.activeRegion = region
      this.stableFrames = 0
      this.shakeFrames = 0
      this.previousSignatures = [null, null]
      this.setGuideOrientation(region === 1)
    }

    const previousSignature = this.previousSignatures[region]
    const motion = previousSignature
      ? signatureDifference(previousSignature, metrics.signature)
      : 0
    this.previousSignatures[region] = metrics.signature

    const now = Date.now()
    if (now < this.noticeUntil) {
      this.noteManualFallbackChallenge(now)
      this.updateStatus(this.noticeMessage, 'neutral')
      this.setGuideState('searching')
      this.stableFrames = 0
      this.shakeFrames = 0
      return
    }

    if (metrics.brightness < MIN_BRIGHTNESS) {
      this.noteManualFallbackChallenge(now)
      this.stableFrames = 0
      this.shakeFrames = 0
      this.setGuideState('searching')
      this.updateStatus('Too dark — move to brighter light', 'neutral')
      return
    }
    if (metrics.brightness > MAX_BRIGHTNESS) {
      this.noteManualFallbackChallenge(now)
      this.stableFrames = 0
      this.shakeFrames = 0
      this.setGuideState('searching')
      this.updateStatus('Too bright — reduce glare on the card', 'neutral')
      return
    }
    if (metrics.contrast < MIN_CONTRAST) {
      this.noteManualFallbackChallenge(now)
      this.stableFrames = 0
      this.shakeFrames = 0
      this.setGuideState('searching')
      this.updateStatus('Align the identifier inside the corner box', 'neutral')
      return
    }
    if (metrics.sharpness < MIN_SHARPNESS) {
      this.noteManualFallbackChallenge(now)
      this.stableFrames = 0
      this.shakeFrames = 0
      this.setGuideState('searching')
      this.updateStatus('Move closer — keep the text in focus', 'neutral')
      return
    }

    const stability = updateStability(
      { stableFrames: this.stableFrames, shakeFrames: this.shakeFrames },
      motion,
      {
        maxMotion: MAX_MOTION,
        stableFrames: STABLE_FRAMES_REQUIRED,
        shakeFrames: SHAKE_FRAMES_BEFORE_PROMPT,
      },
    )
    this.stableFrames = stability.next.stableFrames
    this.shakeFrames = stability.next.shakeFrames

    if (stability.outcome === 'shaky') {
      this.noteManualFallbackChallenge(now)
      this.setGuideState('searching')
      this.updateStatus('Hold steady…', 'neutral')
      return
    }
    if (stability.outcome === 'jitter') {
      if (this.stableFrames > 0) {
        this.setGuideState('steady')
      } else {
        this.noteManualFallbackChallenge(now)
        this.setGuideState('searching')
        this.updateStatus('Align the card inside the frame', 'neutral')
      }
      return
    }

    this.setGuideState('steady')
    const settings = this.getSettings()

    if (!settings.autoCapture) {
      this.revealManualFallback()
      this.updateStatus('Card detected — tap Take photo', 'ready')
      return
    }
    if (now < this.cooldownUntil) {
      this.updateStatus('Get ready for the next card', 'neutral')
      return
    }
    if (!stability.ready) {
      this.updateStatus('Card detected', 'ready')
      return
    }

    void this.runOcr('auto')
  }

  private async runOcr(trigger: CaptureTrigger): Promise<void> {
    if (this.ocrBusy || !this.running || !this.video.videoWidth) return
    const settings = this.getSettings()
    const stage = { width: this.stage.clientWidth, height: this.stage.clientHeight }
    const videoSize = { width: this.video.videoWidth, height: this.video.videoHeight }
    const mirrored = this.facingMode === 'user'
    const normalVideoRect = mapStageRectToVideo(this.guide.roi, stage, videoSize, mirrored)
    if (normalVideoRect.width < 4 || normalVideoRect.height < 4) return

    const flippedVideoRect = mapStageRectToVideo(
      upsideDownRoiRectFromCard(this.guide.card),
      stage,
      videoSize,
      mirrored,
    )
    const upsideDownProbe =
      flippedVideoRect.width >= 4 && flippedVideoRect.height >= 4
        ? { rect: flippedVideoRect, rotate: true }
        : null
    const uprightProbe = { rect: normalVideoRect, rotate: false }
    const rotatedTextProbe = { rect: normalVideoRect, rotate: true }
    let probes: { rect: Rect; rotate: boolean }[]
    if (this.activeRegion === 1 && upsideDownProbe) {
      probes = [upsideDownProbe, uprightProbe, rotatedTextProbe]
    } else if (upsideDownProbe) {
      probes = [uprightProbe, upsideDownProbe, rotatedTextProbe]
    } else {
      probes = [uprightProbe, rotatedTextProbe]
    }

    this.ocrBusy = true
    this.stableFrames = 0
    this.shakeFrames = 0
    this.cooldownUntil = Date.now() + 1200
    this.setGuideState('reading')
    this.updateStatus('Reading identifier…', 'working')

    let fallbackCropDataUrl = ''
    let bestCandidate: ScanCandidate | null = null
    let bestScore = -Infinity
    let failureMessage = ''

    for (const probe of probes) {
      if (this.destroyed || !this.running || this.paused) break
      try {
        const rawCrop = extractVideoCrop(this.video, probe.rect)
        const crop = probe.rotate ? rotateHalfTurn(rawCrop) : rawCrop
        const cropDataUrl = makePreviewDataUrl(crop)
        if (!fallbackCropDataUrl) fallbackCropDataUrl = cropDataUrl
        const variants = preprocessForOcr(crop)
        const result = await this.ocr.recognizeVariants(variants, settings, PSM.SINGLE_LINE)
        const candidate: ScanCandidate = {
          cropDataUrl,
          rawText: result.text,
          identifier: result.identifier,
          confidence: result.confidence,
          source: 'camera',
          check: result.check,
          ...(result.correctedFrom ? { correctedFrom: result.correctedFrom } : {}),
        }
        const score =
          (candidate.check.valid ? 1000 : 0) +
          candidate.confidence +
          (candidate.identifier ? 10 : 0)
        if (score > bestScore) {
          bestCandidate = candidate
          bestScore = score
        }
        if (
          candidate.check.valid &&
          Boolean(candidate.identifier) &&
          candidate.confidence >= settings.confidenceThreshold
        ) {
          break
        }
      } catch (error) {
        console.error('[scanner] OCR failed', error)
        failureMessage = 'OCR could not read this frame. Try again with more light.'
      }
    }

    this.ocrBusy = false
    if (this.destroyed || !this.running || this.paused) {
      this.setGuideState('searching')
      return
    }

    const candidate = bestCandidate
    const cropDataUrl = candidate?.cropDataUrl ?? fallbackCropDataUrl
    const autoAccepted =
      trigger === 'auto' &&
      candidate !== null &&
      candidate.check.valid &&
      Boolean(candidate.identifier) &&
      candidate.confidence >= settings.confidenceThreshold

    if (candidate && (trigger === 'manual' || autoAccepted)) {
      this.cooldownUntil = Date.now() + (trigger === 'auto' ? 900 : 1200)
      this.resetManualFallback()
      this.callbacks.onCandidate(candidate, trigger)
      return
    }

    if (trigger === 'manual') {
      this.resetManualFallback()
      this.callbacks.onCandidate(
        candidate ?? {
          cropDataUrl,
          rawText: '',
          identifier: '',
          confidence: 0,
          source: 'camera',
          check: { valid: false, message: failureMessage || 'No identifier was detected.' },
        },
        'manual',
      )
      return
    }

    this.noticeMessage =
      failureMessage ||
      (candidate?.identifier
        ? 'Could not read that frame — keep the card in the box'
        : 'No identifier found in the box — align the card’s bottom-right corner')
    const failedAt = Date.now()
    this.noteManualFallbackChallenge(failedAt)
    this.noticeUntil = failedAt + 1400
    this.cooldownUntil = failedAt + 1400
    this.setGuideState('searching')
    this.updateStatus(this.noticeMessage, 'neutral')
  }
}
