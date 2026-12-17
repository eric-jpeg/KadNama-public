import './style.css'
import { registerSW } from 'virtual:pwa-register'
import { isDesktopDevice } from './device'
import {
  buildXlsxBlob,
  defaultExportFilename,
  exportXlsx,
  normalizeExportFilename,
  triggerDownload,
} from './export'
import {
  DEFAULT_SETTINGS,
  compilePattern,
  normalizeIdentifier,
  sanitizeWhitelist,
  validateIdentifier,
} from './identifier'
import {
  ROI_FRACTION,
  UPSIDE_DOWN_ROI_FRACTION,
  cropBottomRight,
  loadImageFile,
  makePreviewDataUrl,
  preprocessForOcr,
  rotateHalfTurn,
} from './imaging'
import { OcrEngine, type OcrProgressEvent } from './ocr'
import { CameraScanner, type CameraState } from './scanner'
import { confidenceLabel, confidenceTone, loadSettings, saveSettings } from './settings'
import { ScanStore } from './storage'
import { downloadTransferXlsx, uploadTransferXlsx } from './transfer-client'
import {
  canReuseTransfer,
  formatTransferCountdown,
  normalizeTransferCode,
  validateTransferCode,
  type CachedTransfer,
} from './transfer'
import type {
  AppSettings,
  GuideState,
  OcrResult,
  Rect,
  ScanCandidate,
  ScanRecord,
  ScanSource,
  StatusTone,
} from './types'

function $<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (!element) throw new Error(`Missing required element #${id}`)
  return element as T
}

const PENCIL_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4z"/></svg>'
const TRASH_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v5M14 11v5"/></svg>'

// ---------- Theme ----------

const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
const darkSchemeQuery =
  typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null

function syncThemeColor(): void {
  const dark = darkSchemeQuery?.matches ?? false
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  themeColorMeta?.setAttribute('content', dark ? '#111318' : '#F7F9FF')
}

syncThemeColor()
if (darkSchemeQuery) {
  if (typeof darkSchemeQuery.addEventListener === 'function') {
    darkSchemeQuery.addEventListener('change', syncThemeColor)
  } else if (typeof darkSchemeQuery.addListener === 'function') {
    darkSchemeQuery.addListener(syncThemeColor)
  }
}

// ---------- DOM ----------

const app = $<HTMLDivElement>('app')
const video = $<HTMLVideoElement>('video')
const stage = $<HTMLDivElement>('stage')
const cameraPlaceholder = $<HTMLDivElement>('camera-placeholder')
const placeholderTitle = $<HTMLParagraphElement>('placeholder-title')
const placeholderText = $<HTMLParagraphElement>('placeholder-text')
const retryCameraBtn = $<HTMLButtonElement>('retry-camera-btn')
const placeholderUploadBtn = $<HTMLButtonElement>('placeholder-upload-btn')
const guide = $<HTMLDivElement>('guide')
const guideRoi = guide.querySelector<HTMLElement>('.guide-roi')!

const topbar = document.querySelector<HTMLElement>('.topbar')
if (topbar) {
  // Keep the top bar interactive even when the placeholder is shown.
  topbar.style.zIndex = '25'
}

const openCollectionBtn = $<HTMLButtonElement>('open-collection-btn')
const countBadge = $<HTMLSpanElement>('count-badge')
const openRetrieveBtn = $<HTMLButtonElement>('open-retrieve-btn')
const openSettingsBtn = $<HTMLButtonElement>('open-settings-btn')
const statusPill = $<HTMLDivElement>('status-pill')
const statusText = $<HTMLSpanElement>('status-text')
const ocrLoader = $<HTMLDivElement>('ocr-loader')
const ocrLoaderText = $<HTMLSpanElement>('ocr-loader-text')
const ocrLoaderFill = $<HTMLDivElement>('ocr-loader-fill')
const uploadBtn = $<HTMLButtonElement>('upload-btn')
const shutterBtn = $<HTMLButtonElement>('shutter-btn')
const torchBtn = $<HTMLButtonElement>('torch-btn')
const switchCameraBtn = $<HTMLButtonElement>('switch-camera-btn')
const doneBtn = $<HTMLButtonElement>('done-btn')

const backdrop = $<HTMLDivElement>('sheet-backdrop')
const reviewSheet = $<HTMLElement>('review-sheet')
const collectionSheet = $<HTMLElement>('collection-sheet')
const settingsSheet = $<HTMLElement>('settings-sheet')
const transferSheet = $<HTMLElement>('transfer-sheet')
const retrieveSheet = $<HTMLElement>('retrieve-sheet')

const reviewCrop = $<HTMLImageElement>('review-crop')
const reviewPreview = $<HTMLDivElement>('review-preview')
const reviewInput = $<HTMLInputElement>('review-input')
const reviewHint = $<HTMLParagraphElement>('review-hint')
const reviewConfidence = $<HTMLSpanElement>('review-confidence')
const reviewRaw = $<HTMLSpanElement>('review-raw')
const reviewCloseBtn = $<HTMLButtonElement>('review-close-btn')
const reviewRetakeBtn = $<HTMLButtonElement>('review-retake-btn')
const reviewSaveBtn = $<HTMLButtonElement>('review-save-btn')

const collectionCount = $<HTMLSpanElement>('collection-count')
const collectionCloseBtn = $<HTMLButtonElement>('collection-close-btn')
const exportFilenameInput = $<HTMLInputElement>('export-filename-input')
const exportXlsxBtn = $<HTMLButtonElement>('export-xlsx-btn')
const sendPcBtn = $<HTMLButtonElement>('send-pc-btn')
const clearAllBtn = $<HTMLButtonElement>('clear-all-btn')
const collectionEmpty = $<HTMLDivElement>('collection-empty')
const collectionList = $<HTMLUListElement>('collection-list')

const transferCodeEl = $<HTMLDivElement>('transfer-code')
const transferOrigin = $<HTMLElement>('transfer-origin')
const transferCopyBtn = $<HTMLButtonElement>('transfer-copy-btn')
const transferCountdown = $<HTMLParagraphElement>('transfer-countdown')
const transferDownloadBtn = $<HTMLButtonElement>('transfer-download-btn')
const transferDoneBtn = $<HTMLButtonElement>('transfer-done-btn')

const retrieveForm = $<HTMLFormElement>('retrieve-form')
const retrieveCodeInput = $<HTMLInputElement>('retrieve-code-input')
const retrieveHint = $<HTMLParagraphElement>('retrieve-hint')
const retrieveCloseBtn = $<HTMLButtonElement>('retrieve-close-btn')
const retrieveCancelBtn = $<HTMLButtonElement>('retrieve-cancel-btn')
const retrieveDownloadBtn = $<HTMLButtonElement>('retrieve-download-btn')

const settingsCloseBtn = $<HTMLButtonElement>('settings-close-btn')
const settingsForm = $<HTMLFormElement>('settings-form')
const settingPattern = $<HTMLInputElement>('setting-pattern')
const settingWhitelist = $<HTMLInputElement>('setting-whitelist')
const settingStripSpaces = $<HTMLInputElement>('setting-strip-spaces')
const settingAutoCapture = $<HTMLInputElement>('setting-auto-capture')
const settingThreshold = $<HTMLInputElement>('setting-threshold')
const thresholdValue = $<HTMLSpanElement>('threshold-value')
const patternError = $<HTMLParagraphElement>('pattern-error')
const settingsResetBtn = $<HTMLButtonElement>('settings-reset-btn')

const toast = $<HTMLDivElement>('toast')
const toastMessage = $<HTMLSpanElement>('toast-message')
const toastAction = $<HTMLButtonElement>('toast-action')
const fileInput = $<HTMLInputElement>('file-input')

// ---------- State ----------

type SheetName = 'review' | 'collection' | 'settings' | 'transfer' | 'retrieve'

let settings: AppSettings = loadSettings()
const store = new ScanStore()
let records: ScanRecord[] = []
let activeSheet: SheetName | null = null
let scanner: CameraScanner | null = null
let cameraLive = false
let manualFallbackVisible = false
let torchAvailable = false
let guideUpsideDown = false
let uploadBusy = false
let transferBusy = false
let transferTimer = 0
let transferCodeValue = ''
let transferExpiresAt = 0
let transferPrepared: { blob: Blob; filename: string } | null = null
interface ActiveTransfer extends CachedTransfer {
  blob: Blob
}
let activeTransfer: ActiveTransfer | null = null
let collectionRevision = 0
let editingRecordId: string | null = null
let reviewCandidate: ScanCandidate | null = null
let reviewNormalized = ''
let reviewCanSave = false

let ocrReady = false
let ocrStarting = false
let ocrFailed = false

let toastTimer = 0
let toastActionHandler: (() => void) | null = null
let exportFilenameCustomized = false

// ---------- Helpers ----------

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `scan-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function sortRecords(): void {
  records.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}

function formatDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function sourceLabel(source: ScanSource): string {
  return source === 'upload' ? 'Upload' : 'Camera'
}

function forceUppercaseInput(input: HTMLInputElement): void {
  const start = input.selectionStart ?? input.value.length
  const upper = input.value.toUpperCase().replace(/[\u2010-\u2015\u2212]/g, '-')
  if (upper === input.value) return
  input.value = upper
  try {
    input.setSelectionRange(start, start)
  } catch {
    // Some input types do not support selection ranges.
  }
}

function markCollectionMutated(): void {
  collectionRevision += 1
  activeTransfer = null
}

// ---------- Toast ----------

function hideToast(): void {
  window.clearTimeout(toastTimer)
  toast.hidden = true
  toastAction.hidden = true
  toastActionHandler = null
}

function showToast(
  message: string,
  options: { actionLabel?: string; onAction?: () => void; duration?: number } = {},
): void {
  window.clearTimeout(toastTimer)
  toastMessage.textContent = message
  if (options.actionLabel && options.onAction) {
    toastAction.textContent = options.actionLabel
    toastAction.hidden = false
    toastActionHandler = options.onAction
  } else {
    toastAction.hidden = true
    toastActionHandler = null
  }
  toast.classList.toggle('is-sheet', activeSheet !== null)
  toast.hidden = false
  const hasAction = Boolean(options.onAction)
  toastTimer = window.setTimeout(
    () => {
      toast.hidden = true
      toastAction.hidden = true
      toastActionHandler = null
    },
    options.duration ?? (hasAction ? 5000 : 2600),
  )
}

toastAction.addEventListener('click', () => {
  const handler = toastActionHandler
  hideToast()
  handler?.()
})

// ---------- OCR loader ----------

const ocr = new OcrEngine(import.meta.env.BASE_URL || '/')

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

function mapOcrProgress(event: OcrProgressEvent): { percent: number; label: string } {
  const status = event.status.toLowerCase()
  const p = clamp01(event.progress)
  if (status.includes('loading tesseract core')) {
    return { label: 'Loading OCR engine', percent: 4 + p * 20 }
  }
  if (status.includes('initializing tesseract')) {
    return { label: 'Starting OCR engine', percent: 24 + p * 8 }
  }
  if (status.includes('loading language') || status.includes('traineddata')) {
    return { label: 'Loading language model', percent: 32 + p * 42 }
  }
  if (status.includes('initializing api')) {
    return { label: 'Warming up OCR', percent: 74 + p * 24 }
  }
  if (status.includes('recognizing text')) {
    return { label: 'Finishing OCR setup', percent: 98 + p * 2 }
  }
  return { label: 'Preparing on-device OCR', percent: Math.max(2, p * 100) }
}

function setOcrLoader(percent: number, label: string): void {
  ocrLoaderFill.style.width = `${Math.max(0, Math.min(100, Math.round(percent)))}%`
  ocrLoaderText.textContent = label
}

function markOcrReady(): void {
  if (ocrReady) return
  ocrReady = true
  ocrFailed = false
  ocrLoader.classList.remove('is-error')
  setOcrLoader(100, 'On-device OCR ready')
  window.setTimeout(() => {
    if (ocrReady) ocrLoader.hidden = true
  }, 500)
}

async function initOcr(): Promise<void> {
  if (ocrReady || ocrStarting) return
  ocrStarting = true
  ocrFailed = false
  ocrLoader.hidden = false
  ocrLoader.classList.remove('is-error')
  setOcrLoader(2, 'Preparing on-device OCR…')
  try {
    await ocr.init()
    markOcrReady()
  } catch (error) {
    console.error('[app] OCR initialisation failed', error)
    ocrFailed = true
    ocrLoader.hidden = false
    ocrLoader.classList.add('is-error')
    ocrLoaderText.textContent = 'OCR engine failed to load — tap to retry'
    ocrLoaderFill.style.width = '0%'
  } finally {
    ocrStarting = false
  }
}

ocr.onProgress = (event) => {
  if (ocrReady || !ocrStarting) return
  const mapped = mapOcrProgress(event)
  setOcrLoader(mapped.percent, mapped.label)
}

ocrLoader.addEventListener('click', () => {
  if (ocrFailed) void initOcr()
})

// ---------- Camera / controls ----------

function updateControls(): void {
  const showTakePhoto = cameraLive && manualFallbackVisible
  shutterBtn.hidden = !showTakePhoto
  shutterBtn.disabled = !cameraLive
  switchCameraBtn.disabled = !cameraLive
  doneBtn.hidden = !cameraLive
  doneBtn.disabled = !cameraLive
  uploadBtn.disabled = uploadBusy
  placeholderUploadBtn.disabled = uploadBusy
  torchBtn.hidden = !(cameraLive && torchAvailable)
  torchBtn.setAttribute('aria-pressed', String(torchBtn.classList.contains('is-active')))
}

function setPlaceholder(state: 'starting' | 'stopped' | 'error', title: string, text: string): void {
  cameraPlaceholder.dataset.state = state
  placeholderTitle.textContent = title
  placeholderText.textContent = text
}

function handleCameraState(state: CameraState, message?: string): void {
  if (state !== 'live') manualFallbackVisible = false
  if (state === 'starting') {
    cameraLive = false
    statusPill.hidden = true
    retryCameraBtn.textContent = 'Retry camera'
    setPlaceholder('starting', 'Starting camera…', 'Allow camera access if your browser asks.')
    cameraPlaceholder.hidden = false
  } else if (state === 'live') {
    cameraLive = true
    statusPill.hidden = false
    cameraPlaceholder.hidden = true
  } else if (state === 'stopped') {
    cameraLive = false
    statusPill.hidden = true
    retryCameraBtn.textContent = 'Start camera'
    setPlaceholder(
      'stopped',
      'Camera stopped',
      'Camera capture is off. Tap Start camera to scan more cards, or upload a photo.',
    )
    cameraPlaceholder.hidden = false
  } else {
    cameraLive = false
    statusPill.hidden = true
    retryCameraBtn.textContent = 'Retry camera'
    setPlaceholder(
      'error',
      'Camera unavailable',
      message ?? 'Could not start the camera. Check browser permissions, then tap Retry.',
    )
    cameraPlaceholder.hidden = false
  }
  updateControls()
}

function positionGuideRoi(): void {
  const fraction = guideUpsideDown ? UPSIDE_DOWN_ROI_FRACTION : ROI_FRACTION
  guideRoi.style.left = `${fraction.left * 100}%`
  guideRoi.style.top = `${fraction.top * 100}%`
  guideRoi.style.width = `${fraction.width * 100}%`
  guideRoi.style.height = `${fraction.height * 100}%`
}

function applyGuideLayout(card: Rect, roi: Rect): void {
  guide.style.left = `${card.x}px`
  guide.style.top = `${card.y}px`
  guide.style.width = `${card.width}px`
  guide.style.height = `${card.height}px`
  doneBtn.style.top = `${Math.max(88, Math.round(card.y - 62))}px`
  positionGuideRoi()
  void roi
}

function applyGuideOrientation(upsideDown: boolean): void {
  if (guideUpsideDown === upsideDown) return
  guideUpsideDown = upsideDown
  positionGuideRoi()
}

function applyGuideState(state: GuideState): void {
  guide.dataset.state = state
}

function applyStatus(message: string, tone: StatusTone): void {
  statusPill.dataset.tone = tone
  statusText.textContent = message
}

scanner = new CameraScanner({
  video,
  stage,
  ocr,
  getSettings: () => settings,
  callbacks: {
    onGuideLayout: applyGuideLayout,
    onGuideOrientation: applyGuideOrientation,
    onGuideState: applyGuideState,
    onStatus: applyStatus,
    onCandidate: (candidate) => {
      markOcrReady()
      openReview(candidate)
    },
    onManualFallback: (visible) => {
      manualFallbackVisible = visible && cameraLive
      updateControls()
    },
    onCameraState: handleCameraState,
    onTorch: (available, enabled) => {
      torchAvailable = available
      torchBtn.classList.toggle('is-active', enabled)
      updateControls()
    },
  },
})

// ---------- Sheets ----------

function showSheet(name: SheetName): void {
  activeSheet = name
  app.classList.add('has-sheet')
  backdrop.hidden = false
  reviewSheet.hidden = name !== 'review'
  collectionSheet.hidden = name !== 'collection'
  settingsSheet.hidden = name !== 'settings'
  transferSheet.hidden = name !== 'transfer'
  retrieveSheet.hidden = name !== 'retrieve'
  scanner?.setPaused(true)
}

function hideSheets(): void {
  activeSheet = null
  stopTransferTimer()
  transferPrepared = null
  app.classList.remove('has-sheet')
  backdrop.hidden = true
  reviewSheet.hidden = true
  collectionSheet.hidden = true
  settingsSheet.hidden = true
  transferSheet.hidden = true
  retrieveSheet.hidden = true
  scanner?.setPaused(false)
}

backdrop.addEventListener('click', () => {
  if (activeSheet && activeSheet !== 'review') hideSheets()
})

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !activeSheet) return
  if (activeSheet === 'review') closeReview()
  else hideSheets()
})

// ---------- Collection ----------

function updateCounts(): void {
  const count = records.length
  countBadge.textContent = String(count)
  collectionCount.textContent = String(count)
  exportXlsxBtn.disabled = count === 0 || transferBusy
  sendPcBtn.disabled = count === 0 || transferBusy
  clearAllBtn.disabled = count === 0
  collectionEmpty.hidden = count !== 0
  collectionList.hidden = count === 0
}

function iconButton(action: string, label: string, icon: string, className = 'row-icon-btn'): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.dataset.action = action
  button.setAttribute('aria-label', label)
  button.innerHTML = icon
  return button
}

function buildCollectionRow(record: ScanRecord, index: number): HTMLLIElement {
  const row = document.createElement('li')
  row.className = 'card-row'
  row.dataset.id = record.id

  const indexEl = document.createElement('span')
  indexEl.className = 'card-index'
  indexEl.textContent = String(index + 1)

  if (editingRecordId === record.id) {
    row.classList.add('is-editing')
    const editPanel = document.createElement('div')
    editPanel.className = 'edit-panel'

    const input = document.createElement('input')
    input.className = 'edit-input'
    input.type = 'text'
    input.value = record.identifier
    input.autocomplete = 'off'
    input.spellcheck = false
    input.setAttribute('autocapitalize', 'characters')
    input.setAttribute('aria-label', `Edit identifier ${record.identifier}`)

    const actions = document.createElement('div')
    actions.className = 'edit-actions'

    const saveBtn = document.createElement('button')
    saveBtn.type = 'button'
    saveBtn.className = 'mini-btn primary'
    saveBtn.dataset.action = 'save-edit'
    saveBtn.textContent = 'Save'

    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'mini-btn'
    cancelBtn.dataset.action = 'cancel-edit'
    cancelBtn.textContent = 'Cancel'

    actions.append(saveBtn, cancelBtn)
    editPanel.append(input, actions)
    row.append(indexEl, editPanel)
    return row
  }

  const main = document.createElement('div')
  main.className = 'card-main'

  const identifier = document.createElement('span')
  identifier.className = 'card-identifier'
  identifier.textContent = record.identifier

  const sub = document.createElement('span')
  sub.className = 'card-sub'
  sub.textContent = `${formatDateTime(record.createdAt)} · ${sourceLabel(record.source)} · ${record.confidence}%`

  main.append(identifier, sub)

  const actions = document.createElement('div')
  actions.className = 'card-actions'
  actions.append(
    iconButton('edit', `Edit ${record.identifier}`, PENCIL_ICON),
    iconButton('delete', `Delete ${record.identifier}`, TRASH_ICON, 'row-icon-btn danger'),
  )

  row.append(indexEl, main, actions)
  return row
}

function renderCollection(): void {
  if (editingRecordId && !records.some((record) => record.id === editingRecordId)) {
    editingRecordId = null
  }
  updateCounts()
  collectionList.replaceChildren(...records.map((record, index) => buildCollectionRow(record, index)))
}

function startEdit(id: string): void {
  editingRecordId = id
  renderCollection()
  requestAnimationFrame(() => {
    const input = collectionList.querySelector<HTMLInputElement>('.edit-input')
    if (!input) return
    input.focus({ preventScroll: true })
    const length = input.value.length
    input.setSelectionRange(length, length)
  })
}

function cancelEdit(): void {
  editingRecordId = null
  renderCollection()
}

async function saveEdit(id: string): Promise<void> {
  const record = records.find((item) => item.id === id)
  if (!record) {
    editingRecordId = null
    renderCollection()
    return
  }
  const input = collectionList.querySelector<HTMLInputElement>('.edit-input')
  if (!input) return
  const normalized = normalizeIdentifier(input.value, settings)
  const check = validateIdentifier(normalized, settings.pattern)
  const duplicate = records.some((item) => item.id !== id && item.identifier === normalized)

  if (!check.valid) {
    input.classList.add('is-invalid')
    showToast(check.message)
    return
  }
  if (duplicate) {
    input.classList.add('is-invalid')
    showToast('That identifier is already in the collection.')
    return
  }

  const updated: ScanRecord = { ...record, identifier: normalized }
  try {
    await store.put(updated)
  } catch (error) {
    console.error('[app] update failed', error)
    showToast('Could not update the card. Local storage is unavailable.')
    return
  }
  const index = records.findIndex((item) => item.id === id)
  if (index >= 0) records[index] = updated
  if (normalized !== record.identifier) markCollectionMutated()
  editingRecordId = null
  renderCollection()
  showToast(`Updated to ${normalized}`)
}

async function restoreRecord(record: ScanRecord): Promise<void> {
  if (records.some((item) => item.identifier === record.identifier)) {
    showToast(`${record.identifier} already exists — could not restore.`)
    return
  }
  try {
    await store.add(record)
  } catch (error) {
    console.error('[app] restore failed', error)
    showToast('Could not restore the card.')
    return
  }
  records.push(record)
  sortRecords()
  markCollectionMutated()
  renderCollection()
  showToast(`Restored ${record.identifier}`)
}

async function deleteRecord(id: string): Promise<void> {
  const record = records.find((item) => item.id === id)
  if (!record) return
  try {
    await store.delete(id)
  } catch (error) {
    console.error('[app] delete failed', error)
    showToast('Could not delete the card. Local storage is unavailable.')
    return
  }
  records = records.filter((item) => item.id !== id)
  markCollectionMutated()
  if (editingRecordId === id) editingRecordId = null
  renderCollection()
  showToast(`Deleted ${record.identifier}`, {
    actionLabel: 'Undo',
    duration: 5000,
    onAction: () => void restoreRecord(record),
  })
}

async function clearAllRecords(): Promise<void> {
  if (!records.length) return
  const confirmed = window.confirm(
    `Delete all ${records.length} saved card${records.length === 1 ? '' : 's'} from this device? This cannot be undone.`,
  )
  if (!confirmed) return
  try {
    await store.clear()
  } catch (error) {
    console.error('[app] clear failed', error)
    showToast('Could not clear cards. Local storage is unavailable.')
    return
  }
  records = []
  markCollectionMutated()
  editingRecordId = null
  renderCollection()
  showToast('Cleared all cards')
}

async function handleExportXlsx(): Promise<void> {
  if (!records.length) return
  try {
    const filename = await exportXlsx(records, exportFilenameInput.value)
    exportFilenameInput.value = filename.replace(/\.xlsx$/i, '')
    exportFilenameCustomized = true
    showToast(`Exported ${filename}`)
  } catch (error) {
    console.error('[app] export failed', error)
    showToast('Export failed. Please try again.')
  }
}

function stopTransferTimer(): void {
  if (!transferTimer) return
  window.clearInterval(transferTimer)
  transferTimer = 0
}

function updateTransferCountdown(): void {
  const remaining = transferExpiresAt - Date.now()
  const expired = remaining <= 0
  transferCountdown.textContent = expired
    ? 'Code expired — send again for a new code.'
    : `Code valid for ${formatTransferCountdown(remaining)}`
  transferCountdown.dataset.expired = expired ? 'true' : 'false'
  transferCodeEl.dataset.expired = expired ? 'true' : 'false'
  transferCopyBtn.disabled = expired
  if (expired) stopTransferTimer()
}

function openTransferSheet(
  result: { code: string; expiresAt: number },
  prepared: { blob: Blob; filename: string },
): void {
  stopTransferTimer()
  transferCodeValue = result.code
  transferExpiresAt = result.expiresAt
  transferPrepared = prepared
  transferCodeEl.textContent = result.code
  transferOrigin.textContent = window.location.origin
  updateTransferCountdown()
  if (transferExpiresAt > Date.now()) {
    transferTimer = window.setInterval(updateTransferCountdown, 500)
  }
  showSheet('transfer')
}

async function handleSendToPc(): Promise<void> {
  if (!records.length || transferBusy) return
  const filename = normalizeExportFilename(exportFilenameInput.value)
  if (activeTransfer && canReuseTransfer(activeTransfer, { filename, collectionRevision })) {
    openTransferSheet(
      { code: activeTransfer.code, expiresAt: activeTransfer.expiresAt },
      { blob: activeTransfer.blob, filename: activeTransfer.filename },
    )
    return
  }

  const revision = collectionRevision
  transferBusy = true
  updateCounts()
  showToast('Preparing Excel file…', { duration: 15000 })
  try {
    const prepared = await buildXlsxBlob(records, exportFilenameInput.value)
    const result = await uploadTransferXlsx(prepared.blob, prepared.filename)
    activeTransfer = {
      code: result.code,
      expiresAt: result.expiresAt,
      filename: prepared.filename,
      blob: prepared.blob,
      collectionRevision: revision,
    }
    hideToast()
    openTransferSheet(result, prepared)
  } catch (error) {
    console.error('[app] send to PC failed', error)
    hideToast()
    showToast(error instanceof Error ? error.message : 'Could not send Excel to PC. Try again.')
  } finally {
    transferBusy = false
    updateCounts()
  }
}

async function copyTransferCode(): Promise<void> {
  if (!transferCodeValue || transferCopyBtn.disabled) return
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable')
    await navigator.clipboard.writeText(transferCodeValue)
    showToast('Code copied')
  } catch {
    try {
      const textarea = document.createElement('textarea')
      textarea.value = transferCodeValue
      textarea.setAttribute('readonly', '')
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.append(textarea)
      textarea.select()
      const copied = document.execCommand('copy')
      textarea.remove()
      if (!copied) throw new Error('Copy command failed')
      showToast('Code copied')
    } catch {
      showToast('Could not copy code. Select it manually.')
    }
  }
}

const RETRIEVE_DEFAULT_HINT =
  'Codes use A-Z (no I or O) and digits 1-9, and expire after 10 minutes.'

function setRetrieveHint(message: string, tone: '' | 'error' | 'warning' | 'success' = ''): void {
  retrieveHint.textContent = message
  if (tone) retrieveHint.dataset.tone = tone
  else delete retrieveHint.dataset.tone
}

function openRetrieveSheet(): void {
  retrieveCodeInput.value = ''
  retrieveCodeInput.removeAttribute('aria-invalid')
  retrieveDownloadBtn.disabled = false
  retrieveCancelBtn.disabled = false
  setRetrieveHint(RETRIEVE_DEFAULT_HINT)
  showSheet('retrieve')
  window.setTimeout(() => retrieveCodeInput.focus({ preventScroll: true }), 120)
}

async function handleRetrieveSubmit(): Promise<void> {
  const check = validateTransferCode(retrieveCodeInput.value)
  if (!check.valid) {
    retrieveCodeInput.setAttribute('aria-invalid', 'true')
    setRetrieveHint(check.message, 'error')
    retrieveCodeInput.focus({ preventScroll: true })
    return
  }
  retrieveDownloadBtn.disabled = true
  retrieveCancelBtn.disabled = true
  setRetrieveHint('Fetching Excel file…')
  try {
    const result = await downloadTransferXlsx(check.code)
    triggerDownload(result.blob, result.filename)
    hideSheets()
    showToast(`Downloaded ${result.filename}`)
  } catch (error) {
    retrieveCodeInput.setAttribute('aria-invalid', 'true')
    setRetrieveHint(
      error instanceof Error ? error.message : 'Could not download the Excel file. Try again.',
      'error',
    )
  } finally {
    retrieveDownloadBtn.disabled = false
    retrieveCancelBtn.disabled = false
  }
}

collectionList.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]')
  if (!target) return
  const row = target.closest<HTMLLIElement>('li[data-id]')
  const id = row?.dataset.id
  if (!id) return
  const action = target.dataset.action
  if (action === 'edit') startEdit(id)
  else if (action === 'delete') void deleteRecord(id)
  else if (action === 'save-edit') void saveEdit(id)
  else if (action === 'cancel-edit') cancelEdit()
})

collectionList.addEventListener('input', (event) => {
  const input = event.target
  if (input instanceof HTMLInputElement && input.classList.contains('edit-input')) {
    input.classList.remove('is-invalid')
    forceUppercaseInput(input)
  }
})

collectionList.addEventListener('keydown', (event) => {
  const input = event.target
  if (!(input instanceof HTMLInputElement) || !input.classList.contains('edit-input')) return
  if (event.key === 'Enter') {
    event.preventDefault()
    const row = input.closest<HTMLLIElement>('li[data-id]')
    if (row?.dataset.id) void saveEdit(row.dataset.id)
  } else if (event.key === 'Escape') {
    event.preventDefault()
    cancelEdit()
  }
})

function refreshExportFilenameDefault(): void {
  if (exportFilenameCustomized) return
  if (
    activeTransfer &&
    canReuseTransfer(activeTransfer, {
      filename: activeTransfer.filename,
      collectionRevision,
    })
  ) {
    exportFilenameInput.value = activeTransfer.filename.replace(/\.xlsx$/i, '')
    return
  }
  exportFilenameInput.value = defaultExportFilename().replace(/\.xlsx$/i, '')
}

exportFilenameInput.addEventListener('input', () => {
  exportFilenameCustomized = exportFilenameInput.value.trim().length > 0
})

exportFilenameInput.addEventListener('change', () => {
  exportFilenameInput.value = exportFilenameInput.value.replace(/\.xlsx$/i, '')
})

function openCollectionPanel(): void {
  editingRecordId = null
  refreshExportFilenameDefault()
  renderCollection()
  showSheet('collection')
}

openCollectionBtn.addEventListener('click', openCollectionPanel)
collectionCloseBtn.addEventListener('click', hideSheets)
exportXlsxBtn.addEventListener('click', () => void handleExportXlsx())
sendPcBtn.addEventListener('click', () => void handleSendToPc())
clearAllBtn.addEventListener('click', () => void clearAllRecords())
transferDoneBtn.addEventListener('click', hideSheets)
transferCopyBtn.addEventListener('click', () => void copyTransferCode())
transferDownloadBtn.addEventListener('click', () => {
  if (!transferPrepared) return
  triggerDownload(transferPrepared.blob, transferPrepared.filename)
  showToast('Downloaded Excel file')
})
openRetrieveBtn.addEventListener('click', openRetrieveSheet)
retrieveCloseBtn.addEventListener('click', hideSheets)
retrieveCancelBtn.addEventListener('click', hideSheets)
retrieveForm.addEventListener('submit', (event) => {
  event.preventDefault()
  void handleRetrieveSubmit()
})
retrieveCodeInput.addEventListener('input', () => {
  const normalized = normalizeTransferCode(retrieveCodeInput.value)
  if (retrieveCodeInput.value !== normalized) retrieveCodeInput.value = normalized
  retrieveCodeInput.removeAttribute('aria-invalid')
  if (retrieveHint.dataset.tone === 'error') setRetrieveHint(RETRIEVE_DEFAULT_HINT)
})

// ---------- Review ----------

function evaluateReview(): void {
  const normalized = normalizeIdentifier(reviewInput.value, settings)
  const check = validateIdentifier(normalized, settings.pattern)
  const duplicate = normalized
    ? records.find((record) => record.identifier === normalized && record.id !== editingRecordId)
    : undefined

  let canSave = false
  let state = ''
  let tone: 'error' | 'warning' | 'success' = 'error'
  let hint = ''

  if (!normalized) {
    hint = 'Enter the identifier printed on the card.'
  } else if (!check.valid) {
    hint = `${check.message} Check the value or update Settings.`
    state = 'invalid'
  } else if (duplicate) {
    hint = `Already scanned on ${formatDateTime(duplicate.createdAt)}. Edit the value or retake.`
    state = 'duplicate'
    tone = 'warning'
  } else if (reviewCandidate?.correctedFrom && normalized === reviewCandidate.identifier) {
    hint = `OCR read “${reviewCandidate.correctedFrom}” — auto-corrected to match the format. Check it against the card.`
    tone = 'warning'
    canSave = true
  } else {
    hint = 'Matches the expected format — check it against the card.'
    tone = 'success'
    canSave = true
  }

  reviewInput.dataset.state = state
  reviewHint.textContent = hint
  reviewHint.dataset.tone = tone
  reviewSaveBtn.disabled = !canSave
  reviewNormalized = normalized
  reviewCanSave = canSave
}

function openReview(candidate: ScanCandidate): void {
  reviewCandidate = candidate
  if (candidate.cropDataUrl) {
    reviewCrop.src = candidate.cropDataUrl
    reviewPreview.hidden = false
  } else {
    reviewCrop.removeAttribute('src')
    reviewPreview.hidden = true
  }

  reviewInput.value = candidate.identifier
  reviewInput.dataset.state = ''
  const raw = candidate.rawText.replace(/\s+/g, ' ').trim()
  reviewRaw.textContent = raw ? `OCR raw: ${raw}` : ''
  if (raw || candidate.confidence > 0) {
    reviewConfidence.textContent = confidenceLabel(candidate.confidence)
    reviewConfidence.dataset.tone = confidenceTone(candidate.confidence)
  } else {
    reviewConfidence.textContent = ''
  }

  evaluateReview()
  showSheet('review')
  if (!candidate.identifier) {
    window.setTimeout(() => reviewInput.focus({ preventScroll: true }), 120)
  }
}

function closeReview(): void {
  if (activeSheet !== 'review') return
  reviewCandidate = null
  hideSheets()
}

async function saveReview(): Promise<void> {
  if (activeSheet !== 'review' || !reviewCanSave) return
  const candidate = reviewCandidate
  const record: ScanRecord = {
    id: makeId(),
    identifier: reviewNormalized,
    rawText: candidate?.rawText ? candidate.rawText.replace(/\s+/g, ' ').trim() : '',
    confidence: candidate?.confidence ?? 0,
    createdAt: new Date().toISOString(),
    source: candidate?.source ?? 'camera',
  }

  reviewSaveBtn.disabled = true
  try {
    await store.add(record)
  } catch (error) {
    console.error('[app] save failed', error)
    reviewSaveBtn.disabled = false
    showToast('Could not save card. Local storage is unavailable.')
    return
  }

  records.push(record)
  sortRecords()
  markCollectionMutated()
  renderCollection()
  reviewCandidate = null
  hideSheets()
  showToast(`Saved ${record.identifier}`, {
    actionLabel: 'Undo',
    duration: 5000,
    onAction: () => void undoAdd(record.id),
  })
}

async function undoAdd(id: string): Promise<void> {
  const record = records.find((item) => item.id === id)
  if (!record) return
  try {
    await store.delete(id)
  } catch (error) {
    console.error('[app] undo failed', error)
    showToast('Could not undo. Local storage is unavailable.')
    return
  }
  records = records.filter((item) => item.id !== id)
  markCollectionMutated()
  renderCollection()
  showToast(`Removed ${record.identifier}`)
}

reviewInput.addEventListener('input', () => {
  forceUppercaseInput(reviewInput)
  evaluateReview()
})
reviewInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault()
    if (reviewCanSave) void saveReview()
  }
})
reviewSaveBtn.addEventListener('click', () => void saveReview())
reviewRetakeBtn.addEventListener('click', closeReview)
reviewCloseBtn.addEventListener('click', closeReview)

// ---------- Settings ----------

function openSettings(): void {
  settingPattern.value = settings.pattern
  settingWhitelist.value = settings.whitelist
  settingStripSpaces.checked = settings.stripSpaces
  settingAutoCapture.checked = settings.autoCapture
  settingThreshold.value = String(settings.confidenceThreshold)
  thresholdValue.textContent = `${settings.confidenceThreshold}%`
  patternError.hidden = true
  settingPattern.removeAttribute('aria-invalid')
  showSheet('settings')
}

settingPattern.addEventListener('input', () => {
  patternError.hidden = true
  settingPattern.removeAttribute('aria-invalid')
})

settingThreshold.addEventListener('input', () => {
  thresholdValue.textContent = `${settingThreshold.value}%`
})

settingsResetBtn.addEventListener('click', () => {
  settingPattern.value = DEFAULT_SETTINGS.pattern
  settingWhitelist.value = DEFAULT_SETTINGS.whitelist
  settingStripSpaces.checked = DEFAULT_SETTINGS.stripSpaces
  settingAutoCapture.checked = DEFAULT_SETTINGS.autoCapture
  settingThreshold.value = String(DEFAULT_SETTINGS.confidenceThreshold)
  thresholdValue.textContent = `${DEFAULT_SETTINGS.confidenceThreshold}%`
  patternError.hidden = true
  settingPattern.removeAttribute('aria-invalid')
  showToast('Defaults filled in — tap Save settings')
})

settingsForm.addEventListener('submit', (event) => {
  event.preventDefault()
  const pattern = settingPattern.value.trim()
  if (!compilePattern(pattern)) {
    patternError.textContent = 'Enter a valid JavaScript regular expression, without surrounding slashes.'
    patternError.hidden = false
    settingPattern.setAttribute('aria-invalid', 'true')
    settingPattern.focus()
    return
  }

  const next: AppSettings = {
    pattern,
    whitelist: sanitizeWhitelist(settingWhitelist.value),
    stripSpaces: settingStripSpaces.checked,
    autoCapture: settingAutoCapture.checked,
    confidenceThreshold: Math.max(30, Math.min(95, Math.round(Number(settingThreshold.value) || 55))),
  }

  try {
    settings = saveSettings(next)
  } catch (error) {
    console.warn('[app] could not persist settings', error)
    settings = next
  }
  hideSheets()
  showToast('Settings saved')
})

openSettingsBtn.addEventListener('click', openSettings)
settingsCloseBtn.addEventListener('click', hideSheets)

// ---------- Photo upload fallback ----------

async function handleFile(file: File): Promise<void> {
  if (uploadBusy) return
  uploadBusy = true
  updateControls()
  if (!ocrReady && !ocrStarting) void initOcr()
  showToast('Reading photo…', { duration: 15000 })
  try {
    const imageCanvas = await loadImageFile(file)
    const variants = preprocessForOcr(imageCanvas)
    const fallbackVariants = preprocessForOcr(cropBottomRight(imageCanvas))
    const upsideDownCanvas = rotateHalfTurn(imageCanvas)
    const rotatedVariants = preprocessForOcr(upsideDownCanvas)
    const rotatedFallbackVariants = preprocessForOcr(cropBottomRight(upsideDownCanvas))
    const result: OcrResult = await ocr.recognizeUpload(
      variants,
      settings,
      fallbackVariants,
      rotatedVariants,
      rotatedFallbackVariants,
    )
    markOcrReady()
    hideToast()
    uploadBusy = false
    updateControls()
    openReview({
      cropDataUrl: makePreviewDataUrl(result.rotated ? upsideDownCanvas : imageCanvas, 720),
      rawText: result.text,
      identifier: result.identifier,
      confidence: result.confidence,
      source: 'upload',
      check: result.check,
      ...(result.correctedFrom ? { correctedFrom: result.correctedFrom } : {}),
    })
  } catch (error) {
    console.error('[app] upload OCR failed', error)
    hideToast()
    uploadBusy = false
    updateControls()
    showToast(error instanceof Error ? error.message : 'Could not read that photo. Try again.')
  }
}

function pickFile(): void {
  if (uploadBusy) return
  fileInput.click()
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0]
  fileInput.value = ''
  if (file) void handleFile(file)
})

uploadBtn.addEventListener('click', pickFile)
placeholderUploadBtn.addEventListener('click', pickFile)

// ---------- Camera controls ----------

shutterBtn.addEventListener('click', () => scanner?.captureManual())
switchCameraBtn.addEventListener('click', () => void scanner?.switchCamera())
torchBtn.addEventListener('click', () => void scanner?.toggleTorch())
doneBtn.addEventListener('click', () => {
  scanner?.stopCamera()
  openCollectionPanel()
})
retryCameraBtn.addEventListener('click', () => {
  if (!ocrReady && !ocrStarting) void initOcr()
  void scanner?.start()
})

// ---------- Boot ----------

function isDesktopBrowser(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } }
  return isDesktopDevice(nav.userAgent, {
    maxTouchPoints: nav.maxTouchPoints,
    mobileHint: nav.userAgentData?.mobile,
  })
}

function showDesktopLanding(): void {
  cameraLive = false
  manualFallbackVisible = false
  statusPill.hidden = true
  retryCameraBtn.textContent = 'Start camera'
  setPlaceholder(
    'stopped',
    'Open on your phone to scan',
    'Enter the 6-character code from your phone to download its Excel file. You can also start the camera or upload a photo here.',
  )
  cameraPlaceholder.hidden = false
  updateControls()
  openRetrieveSheet()
}

async function boot(): Promise<void> {
  try {
    records = await store.getAll()
  } catch (error) {
    console.error('[app] local storage load failed', error)
    records = []
    window.setTimeout(() => showToast('Local storage is unavailable — scans may not be saved.'), 700)
  }
  renderCollection()
  refreshExportFilenameDefault()
  if (isDesktopBrowser()) {
    showDesktopLanding()
    return
  }
  void initOcr()
  await scanner?.start()
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  registerSW({ immediate: true })
}

void boot()
