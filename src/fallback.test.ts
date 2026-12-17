import { describe, expect, it } from 'vitest'
import {
  MANUAL_FALLBACK_DELAY_MS,
  challengeManualFallback,
  clearManualFallback,
  createManualFallback,
  showManualFallback,
} from './fallback'

describe('manual capture fallback', () => {
  it('stays hidden while a challenge is still within the delay', () => {
    const state = createManualFallback()
    expect(challengeManualFallback(state, 1000)).toBe(false)
    expect(challengeManualFallback(state, 1000 + MANUAL_FALLBACK_DELAY_MS - 1)).toBe(false)
    expect(state.visible).toBe(false)
    expect(state.challengeSince).toBe(1000)
  })

  it('appears once the detection challenge persists for the delay', () => {
    const state = createManualFallback()
    expect(challengeManualFallback(state, 1000)).toBe(false)
    expect(challengeManualFallback(state, 1000 + MANUAL_FALLBACK_DELAY_MS)).toBe(true)
    expect(state.visible).toBe(true)
    // It only transitions once.
    expect(challengeManualFallback(state, 5000 + MANUAL_FALLBACK_DELAY_MS)).toBe(false)
  })

  it('restarts the delay after a challenge clears', () => {
    const state = createManualFallback()
    challengeManualFallback(state, 1000)
    expect(clearManualFallback(state)).toBe(false)
    expect(challengeManualFallback(state, 6000)).toBe(false)
    expect(challengeManualFallback(state, 6000 + MANUAL_FALLBACK_DELAY_MS - 1)).toBe(false)
    expect(challengeManualFallback(state, 6000 + MANUAL_FALLBACK_DELAY_MS)).toBe(true)
  })

  it('can be shown immediately and reports when it was visible on clear', () => {
    const state = createManualFallback()
    expect(showManualFallback(state)).toBe(true)
    expect(state.visible).toBe(true)
    expect(showManualFallback(state)).toBe(false)
    expect(clearManualFallback(state)).toBe(true)
    expect(state.visible).toBe(false)
    expect(state.challengeSince).toBe(0)
  })
})
