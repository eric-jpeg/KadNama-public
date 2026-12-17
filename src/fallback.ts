/** How long detection must stay challenged before offering the manual fallback. */
export const MANUAL_FALLBACK_DELAY_MS = 8000

export interface ManualFallbackState {
  /** Timestamp when the current detection challenge started, or 0 when clear. */
  challengeSince: number
  visible: boolean
}

export function createManualFallback(): ManualFallbackState {
  return { challengeSince: 0, visible: false }
}

/**
 * Track a persistent detection problem (lighting, focus, shake or OCR failure).
 * The manual fallback only becomes visible after the challenge has persisted
 * for the full delay, giving auto-capture and the on-screen prompts time to work.
 * Returns true when the fallback just transitioned to visible.
 */
export function challengeManualFallback(
  state: ManualFallbackState,
  now: number,
  delay = MANUAL_FALLBACK_DELAY_MS,
): boolean {
  if (!state.challengeSince) state.challengeSince = now
  if (!state.visible && now - state.challengeSince >= delay) {
    state.visible = true
    return true
  }
  return false
}

/** Reveal the fallback immediately (for example when auto-capture is disabled). */
export function showManualFallback(state: ManualFallbackState): boolean {
  if (state.visible) return false
  state.visible = true
  return true
}

/** Clear the current challenge and hide the fallback if it was visible. */
export function clearManualFallback(state: ManualFallbackState): boolean {
  const wasVisible = state.visible
  state.challengeSince = 0
  state.visible = false
  return wasVisible
}
