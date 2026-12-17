import { describe, expect, it } from 'vitest'
import {
  MAX_MOTION,
  STABLE_FRAMES_REQUIRED,
  updateStability,
  type StabilityState,
} from './stability'

const fresh: StabilityState = { stableFrames: 0, shakeFrames: 0 }

describe('frame stability tracker', () => {
  it('accepts moderate hand shake that the old 8.5 limit rejected', () => {
    expect(MAX_MOTION).toBeGreaterThan(8.5)
    let state = fresh
    let ready = false
    for (let i = 0; i < STABLE_FRAMES_REQUIRED; i += 1) {
      const result = updateStability(state, 12)
      state = result.next
      ready = result.ready
      expect(result.outcome).toBe('steady')
    }
    expect(ready).toBe(true)
  })

  it('does not reset progress on a single jitter frame', () => {
    const first = updateStability(fresh, 2)
    const second = updateStability(first.next, 2)
    expect(second.next.stableFrames).toBe(2)

    const jitter = updateStability(second.next, MAX_MOTION + 5)
    expect(jitter.outcome).toBe('jitter')
    expect(jitter.next.stableFrames).toBe(1)
    expect(jitter.ready).toBe(false)

    const recovered = updateStability(jitter.next, 2)
    expect(recovered.next.stableFrames).toBe(2)
    expect(recovered.next.shakeFrames).toBe(0)
    const done = updateStability(recovered.next, 2)
    expect(done.ready).toBe(true)
  })

  it('prompts and resets only after consecutive shaky frames', () => {
    const first = updateStability({ stableFrames: 2, shakeFrames: 0 }, MAX_MOTION + 1)
    expect(first.outcome).toBe('jitter')
    const second = updateStability(first.next, MAX_MOTION + 1)
    expect(second.outcome).toBe('shaky')
    expect(second.next).toEqual({ stableFrames: 0, shakeFrames: 2 })
    expect(second.ready).toBe(false)
  })

  it('needs a full stable run after sustained shaking', () => {
    let state: StabilityState = { stableFrames: 0, shakeFrames: 2 }
    for (let i = 0; i < STABLE_FRAMES_REQUIRED - 1; i += 1) {
      const result = updateStability(state, 1)
      state = result.next
      expect(result.ready).toBe(false)
    }
    expect(updateStability(state, 1).ready).toBe(true)
  })
})
