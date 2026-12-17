import { describe, expect, it } from 'vitest'
import { isDesktopDevice } from './device'

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1'
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const IPAD_UA =
  'Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1'
const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0'
const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36'
const LINUX_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:134.0) Gecko/20100101 Firefox/134.0'

describe('desktop device detection', () => {
  it('detects desktop user agents', () => {
    expect(isDesktopDevice(WINDOWS_UA)).toBe(true)
    expect(isDesktopDevice(MAC_UA)).toBe(true)
    expect(isDesktopDevice(LINUX_UA)).toBe(true)
  })

  it('does not treat phones or tablets as desktop', () => {
    expect(isDesktopDevice(IPHONE_UA)).toBe(false)
    expect(isDesktopDevice(ANDROID_UA)).toBe(false)
    expect(isDesktopDevice(IPAD_UA)).toBe(false)
  })

  it('keeps iPadOS desktop-mode Safari on the scanner', () => {
    expect(isDesktopDevice(MAC_UA, { maxTouchPoints: 5 })).toBe(false)
    expect(isDesktopDevice(MAC_UA, { maxTouchPoints: 0 })).toBe(true)
  })

  it('respects client hints and unknown agents', () => {
    expect(isDesktopDevice(WINDOWS_UA, { mobileHint: true })).toBe(false)
    expect(isDesktopDevice('')).toBe(false)
  })
})
