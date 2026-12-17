import { DEFAULT_SETTINGS, clampConfidence, compilePattern, sanitizeWhitelist } from './identifier'
import type { AppSettings } from './types'

const STORAGE_KEY = 'kadnama:settings:v1'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_SETTINGS }
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return { ...DEFAULT_SETTINGS }

    const pattern =
      typeof parsed.pattern === 'string' && compilePattern(parsed.pattern)
        ? parsed.pattern.trim()
        : DEFAULT_SETTINGS.pattern
    const whitelist =
      typeof parsed.whitelist === 'string' ? sanitizeWhitelist(parsed.whitelist) : DEFAULT_SETTINGS.whitelist
    const threshold =
      typeof parsed.confidenceThreshold === 'number'
        ? Math.max(30, Math.min(95, Math.round(parsed.confidenceThreshold)))
        : DEFAULT_SETTINGS.confidenceThreshold

    return {
      pattern,
      whitelist,
      stripSpaces: typeof parsed.stripSpaces === 'boolean' ? parsed.stripSpaces : DEFAULT_SETTINGS.stripSpaces,
      autoCapture: typeof parsed.autoCapture === 'boolean' ? parsed.autoCapture : DEFAULT_SETTINGS.autoCapture,
      confidenceThreshold: clampThreshold(threshold),
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function clampThreshold(value: number): number {
  return Math.max(30, Math.min(95, Math.round(value)))
}

export function saveSettings(settings: AppSettings): AppSettings {
  const next: AppSettings = {
    pattern: settings.pattern.trim(),
    whitelist: sanitizeWhitelist(settings.whitelist),
    stripSpaces: Boolean(settings.stripSpaces),
    autoCapture: Boolean(settings.autoCapture),
    confidenceThreshold: clampThreshold(settings.confidenceThreshold),
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  return next
}

export function confidenceLabel(confidence: number): string {
  const value = clampConfidence(confidence)
  if (value >= 80) return `High confidence · ${value}%`
  if (value >= 55) return `Medium confidence · ${value}%`
  return `Low confidence · ${value}%`
}

export function confidenceTone(confidence: number): 'high' | 'medium' | 'low' {
  const value = clampConfidence(confidence)
  if (value >= 80) return 'high'
  if (value >= 55) return 'medium'
  return 'low'
}
