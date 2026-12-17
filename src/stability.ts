export const MAX_MOTION = 14
export const STABLE_FRAMES_REQUIRED = 3
/** Consecutive high-motion frames tolerated before progress resets and the user is prompted. */
export const SHAKE_FRAMES_BEFORE_PROMPT = 2

export interface StabilityState {
  stableFrames: number
  shakeFrames: number
}

export type StabilityOutcome = 'steady' | 'jitter' | 'shaky'

export interface StabilityResult {
  next: StabilityState
  outcome: StabilityOutcome
  ready: boolean
}

/**
 * Advance frame stability with motion hysteresis: brief hand wobble is ignored
 * instead of resetting progress, while sustained shaking resets the count.
 */
export function updateStability(
  current: StabilityState,
  motion: number,
  limits: {
    maxMotion?: number
    stableFrames?: number
    shakeFrames?: number
  } = {},
): StabilityResult {
  const maxMotion = limits.maxMotion ?? MAX_MOTION
  const required = limits.stableFrames ?? STABLE_FRAMES_REQUIRED
  const shakeLimit = limits.shakeFrames ?? SHAKE_FRAMES_BEFORE_PROMPT

  if (motion > maxMotion) {
    const shakeFrames = current.shakeFrames + 1
    if (shakeFrames >= shakeLimit) {
      return {
        next: { stableFrames: 0, shakeFrames },
        outcome: 'shaky',
        ready: false,
      }
    }
    return {
      next: {
        stableFrames: Math.max(0, current.stableFrames - 1),
        shakeFrames,
      },
      outcome: 'jitter',
      ready: false,
    }
  }

  const stableFrames = current.stableFrames + 1
  return {
    next: { stableFrames, shakeFrames: 0 },
    outcome: 'steady',
    ready: stableFrames >= required,
  }
}
