export interface DeviceHints {
  /** navigator.maxTouchPoints — used to recognise iPadOS requesting desktop sites. */
  maxTouchPoints?: number
  /** navigator.userAgentData.mobile when the browser exposes it. */
  mobileHint?: boolean
}

const MOBILE_UA = /\b(iPhone|iPad|iPod|Android|Mobile|Windows Phone|IEMobile|BlackBerry|Opera Mini)\b/i
const DESKTOP_UA = /\b(Windows NT|Macintosh|X11|Linux|CrOS)\b/i

/** True for desktop browsers, excluding phones, tablets and iPadOS desktop-mode Safari. */
export function isDesktopDevice(userAgent: string, hints: DeviceHints = {}): boolean {
  if (hints.mobileHint === true) return false
  const ua = userAgent || ''
  if (MOBILE_UA.test(ua)) return false
  if (/\bMacintosh\b/i.test(ua) && (hints.maxTouchPoints ?? 0) > 1) return false
  return DESKTOP_UA.test(ua)
}
