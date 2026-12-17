// Copies Tesseract.js runtime assets and the English model into /public so the
// deployed PWA is fully self-hosted and can cache everything for offline use.
import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const publicDir = join(root, 'public')
const tesseractDir = join(publicDir, 'tesseract')
const tessdataDir = join(publicDir, 'tessdata')

async function ensure(condition, message) {
  if (!condition) {
    console.error(`[prepare-assets] ${message}`)
    process.exitCode = 1
    return false
  }
  return true
}

async function main() {
  const distDir = join(root, 'node_modules', 'tesseract.js', 'dist')
  const coreDir = join(root, 'node_modules', 'tesseract.js-core')
  const langCandidates = [
    join(root, 'node_modules', '@tesseract.js-data', 'eng', '4.0.0_best_int', 'eng.traineddata.gz'),
    join(root, 'node_modules', '@tesseract.js-data', 'eng', '4.0.0', 'eng.traineddata.gz'),
    join(root, 'node_modules', '@tesseract.js-data', 'eng', 'eng.traineddata.gz'),
  ]

  if (!existsSync(join(distDir, 'worker.min.js'))) {
    await ensure(false, 'tesseract.js is not installed yet; run npm install first.')
    return
  }
  if (!existsSync(coreDir)) {
    await ensure(false, 'tesseract.js-core is not installed yet; run npm install first.')
    return
  }
  const langPath = langCandidates.find((candidate) => existsSync(candidate))
  if (!langPath) {
    await ensure(
      false,
      'No English traineddata found. Install @tesseract.js-data/eng or place eng.traineddata.gz in public/tessdata.',
    )
    return
  }

  await rm(tesseractDir, { recursive: true, force: true })
  await mkdir(tesseractDir, { recursive: true })
  await mkdir(tessdataDir, { recursive: true })

  await cp(join(distDir, 'worker.min.js'), join(tesseractDir, 'worker.min.js'))
  const coreFiles = await readdir(coreDir, { withFileTypes: true })
  // The scanner uses the LSTM-only engine (oem=1). Tesseract.js picks one of
  // these self-contained builds depending on the device's SIMD support.
  const wantedCore = /^tesseract-core-(relaxedsimd-|simd-)?lstm\.wasm\.js$/
  for (const entry of coreFiles) {
    if (!entry.isFile() || !wantedCore.test(entry.name)) continue
    await cp(join(coreDir, entry.name), join(tesseractDir, entry.name))
  }
  await cp(join(coreDir, 'LICENSE'), join(tesseractDir, 'LICENSE'))
  await cp(langPath, join(tessdataDir, 'eng.traineddata.gz'))

  const langSize = (await stat(join(tessdataDir, 'eng.traineddata.gz'))).size
  console.log(
    `[prepare-assets] Copied Tesseract runtime assets and eng.traineddata.gz (${(langSize / 1024 / 1024).toFixed(1)} MB).`,
  )
}

await main()
