# KadNama

A phone-first scanner for recording printed keycard identifiers. Point the camera at the card's bottom-right corner, let it auto-capture, check the identifier, and export the collected list as an Excel workbook — directly on the device or with a 6-character code for a second PC.

**KadNama is a standalone project.** OCR is fully on-device: no external OCR service and no API keys. The optional PC transfer feature uses one serverless function and a private blob store, with no credentials stored in the repository.

## Features

- **Live scanner** with a card outline and a highlighted bottom-right identifier region.
- **Auto-capture** once the identifier area is bright enough, sharp, steady and passes OCR confidence checks. Brief hand wobble is tolerated instead of resetting progress. A fallback **Take photo** button appears only when detection stalls after lighting, focus or steady-hold prompts, alongside torch, camera switch, photo upload and a prominent **Done** button above the card outline (stops the camera and opens the export pane).
- **Upside-down cards** are supported in both live scanning and photo upload — the 180°-rotated identifier corner is detected, the guide region flips to the top-left, and OCR reads the upright crop.
- **On-device OCR** using Tesseract.js (LSTM, English) with self-hosted worker, WASM core and language model.
- **Review before saving** with an editable identifier, OCR confidence, raw OCR text, format validation and duplicate blocking.
- **Safe OCR slip correction** for `0/O`, `1/I`, `5/S`, `8/B`, `2/Z` and `6/G`. A correction is applied only when the untouched read fails the expected format and exactly one substitution matches it.
- **Local collection** stored in IndexedDB: inline edit, delete with undo, clear all, duplicate prevention.
- **Excel (XLSX) export** with Card ID, capture timestamp, confidence, source and raw OCR text, plus an editable export file name. CSV export has been removed from the UI.
- **Send Excel to a PC** with a 6-character code: the code is valid for 10 minutes, can be reused during that window, and is entered on the PC to download the same XLSX with the chosen file name.
- **Desktop shortcut** — desktop browsers automatically open the PC code-entry sheet instead of starting the camera.
- **Material Design 3 UI** with light and dark colour schemes — follows the device preference and defaults to light when no preference is available. Typography uses each OS's native system UI font first, falls back to the variable **Google Sans Flex**, and sets identifiers and codes in **Google Sans Code**; the Google Fonts are cached by the service worker at runtime.
- **Installable PWA** with service-worker caching for offline use after the first load.

## Requirements

- Node.js 22 LTS or newer
- npm
- For phone camera testing: an **HTTPS** URL (Vercel provides this automatically) and camera permission
- For the PC transfer feature in production: a private Vercel Blob store connected to the Vercel project (see Deploy)

## Quick start

```bash
git clone https://github.com/eric-jpeg/KadNama-public.git
cd KadNama-public
npm install
npm run dev
```

`npm install` runs the `postinstall` script, which copies the Tesseract.js worker, WASM cores and English language model into `public/tesseract/` and `public/tessdata/`. These generated folders are not committed; run `npm run prepare:assets` if they are ever missing.

For local PC-transfer testing, link the Vercel project and pull the Blob connection variables into the gitignored `.env.local`:

```bash
vercel link
vercel env pull .env.local
```

`npm run dev` and `npm run preview` mount the same `/api/transfer` handler locally. Without Blob credentials, downloading Excel on-device still works; only **Send to PC** is unavailable.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Local development server (includes `/api/transfer`) |
| `npm test` | Unit tests for identifier logic, geometry, exports and transfer codes |
| `npm run build` | Type-check and build the production PWA into `dist/` |
| `npm run preview` | Serve the production build locally (includes `/api/transfer`) |
| `npm run prepare:assets` | Re-copy the Tesseract runtime assets |

Camera access works on `localhost`. A phone opening a laptop's LAN address still needs HTTPS, so use a Vercel preview/production URL (or an HTTPS tunnel) for real phone testing.

## Identifier settings

Open the gear icon in the app to configure:

- **Expected identifier format (regex)** — default: `^[0-9A-F]{14}$`
- **OCR character whitelist** — default: `0123456789ABCDEF`
- **Remove spaces from result** — default on
- **Auto-capture** — default on
- **Auto-capture confidence threshold** — default 55%

Example: the default format expects 14 uppercase hexadecimal characters, such as `012345679ACD10` and `ACDEF0123456D0`, so the defaults are `^[0-9A-F]{14}$` and the whitelist `0123456789ABCDEF`. A precise pattern does two useful jobs: it rejects stray OCR text and lets the scanner safely correct common confusions such as `O12345679ACD1O` → `012345679ACD10`. Correction is only applied when the untouched read fails the pattern and exactly one substitution matches. Because `B` and `8` are both valid hex characters, the app will never guess between them — check the review screen carefully. If every card in a batch also shares a fixed prefix or suffix, tighten the pattern further, e.g. `^01[0-9A-F]{11}0$`.

Settings are stored in `localStorage`. Collected cards are stored in IndexedDB under the `kadnama` database and stay on the device unless you explicitly send the Excel file to a PC.

## Export Excel and send to a PC

Open **Cards**, optionally edit the pre-filled **Export file name** field (`.xlsx` is appended automatically; blank falls back to `kadnama-identifiers-YYYYMMDD-HHmm`), and use one of the two separate export actions:

- **Download Excel** — builds the XLSX with the chosen file name and downloads it on the current phone/tablet. Columns are `Card ID`, `Captured At`, `Confidence (%)`, `Source`, `Raw OCR Text`.
- **Send to PC** — builds the same XLSX, uploads it with the chosen file name to private Vercel Blob storage, and opens a sheet with a 6-character code, a live countdown, **Copy code**, an optional **Download on this device** button and a single **Close** action.

Transfer codes:

- 6 characters, uppercase letters `A-Z` **excluding `I` and `O`**, plus digits `1-9` (no `0`). This avoids the most common transcription errors.
- Valid for **10 minutes**, reusable during that window, and then rejected by the server.
- Closing the sheet and pressing **Send to PC** again reuses the same code, file and continuing expiry while the card list and export filename are unchanged. Any card add/remove/edit (including deleting and re-adding the same identifier, or adding and removing the same card) invalidates the cached transfer and generates a new code and 10-minute validity.
- On the PC, open the app, click the download icon in the top bar, enter the code, and click **Download Excel**. The PC receives the original unencrypted XLSX file.
- The server stores the XLSX under a SHA-256 hash of the code in a private Blob store (the file itself is **not** encrypted, as requested). Vercel Blob's minimum automatic TTL is 1 day; the API enforces the 10-minute limit and deletes expired blobs on access and opportunistically on new uploads.

## How auto-capture works

1. The camera preview is covered by a fixed card guide; the highlighted box is the bottom-right identifier region.
2. Each analysed frame maps that on-screen box to native video pixels (accounting for `object-fit: cover` and mirrored front cameras).
3. Fast frame checks track brightness, contrast, Laplacian sharpness and motion between frames in both the bottom-right and top-left identifier corners, automatically favouring whichever corner contains text. A card must collect 3 steady frames before OCR runs; brief hand wobble (up to one high-motion frame, motion tolerance 14) is tolerated instead of resetting progress, and the hold-steady prompt only appears after consecutive shaky frames.
4. The crop is upscaled, contrast-stretched, optionally inverted for light-on-dark print, and binarised as a second OCR variant.
5. Tesseract returns text lines with per-line confidence. The best line is validated against the expected format; auto-capture opens the review sheet only when the result is valid and meets the confidence threshold.
6. Review pauses the camera. Saving resumes scanning with a short cooldown so the same card is not captured twice. Duplicate identifiers are blocked.

If auto-capture cannot detect a card after sustained lighting, focus, hold-steady or OCR-failure prompts (8 seconds), a **Take photo** button appears; it always opens the review sheet with whatever OCR found (or an empty field to type into).

## Deploy to Vercel

The frontend is a static Vite build; the PC transfer feature adds one serverless function (`api/transfer.ts`) and one **private Vercel Blob** store. No API keys or manual environment variables are required — connecting the Blob store injects `BLOB_STORE_ID` and `BLOB_WEBHOOK_PUBLIC_KEY`, and Vercel supplies OIDC credentials to the function.

**Dashboard**

1. Create a Vercel project from `https://github.com/eric-jpeg/KadNama-public`.
2. Use framework preset **Vite**, build command `npm run build`, output directory `dist` (Node 22 is fine).
3. In Storage, create a private Blob store (for example `kadnama-transfer-store`) and connect it to the project for Production, Preview and Development.
4. Deploy. `vercel.json` adds cache headers for the service worker and security headers including `Permissions-Policy: camera=(self)`.

**CLI**

```bash
npm install -g vercel
vercel
vercel storage create kadnama-transfer-store --type blob --access private
vercel storage connect kadnama-transfer-store --yes
vercel --prod
```

The deployed URL is public by default. Since card identifiers may be sensitive, enable Vercel Deployment Protection/Authentication (or another access gate) before sharing the link widely.

## Project layout

```text
api/
  transfer.ts      Vercel Function: POST upload -> 6-char code, GET code -> XLSX
src/
  main.ts          UI wiring, sheets, collection, exports, transfer UX, settings, PWA registration
  scanner.ts       Camera stream lifecycle (including Done/stop), guide geometry, auto-capture loop
  stability.ts     Motion-hysteresis frame stability tracker
  device.ts        Desktop-vs-phone user-agent detection
  ocr.ts           Tesseract worker, line scoring, upload fallback
  imaging.ts       Frame metrics, stage/video mapping, OCR preprocessing
  identifier.ts    Normalisation, validation, safe confusion correction
  transfer.ts      Shared transfer code alphabet, validation, hashing, expiry helpers
  transfer-client.ts  Browser upload/download calls to /api/transfer
  settings.ts      Settings persistence and confidence labels
  storage.ts       IndexedDB collection store
  export.ts        XLSX workbook building and download helper
  style.css        Material Design 3 scanner UI with light/dark scheme tokens
  *.test.ts        Vitest unit tests
scripts/
  prepare-assets.mjs   Copies self-hosted Tesseract assets from node_modules
public/
  favicon.svg, icons/  App icons
  tesseract/, tessdata/  Generated by postinstall, ignored by git
```

## Privacy and limitations

- OCR runs fully in the browser. Collected identifiers and settings are stored only in the browser on that device unless you use **Send to PC**. Clearing site data removes local records.
- **Send to PC** uploads the generated XLSX (unencrypted, as requested) to a private Vercel Blob store. The blob is addressed by a hash of the 6-character code, access requires the code, the API rejects codes after 10 minutes, and expired blobs are deleted on access/opportunistically; Vercel Blob's automatic TTL floor is 1 day. There is no distributed rate limiting on code attempts (the 33^6 code space is ~1.29 billion), and the transfer endpoint requires internet access.
- First load downloads the app and OCR assets (~15 MB precached service-worker payload), then scanning works offline. Tesseract may also cache the language model in IndexedDB. Sending/retrieving a transfer code requires network access.
- OCR can still misread characters, especially `0/O`, `1/I`, `5/S`, `8/B` and under glare or blur. Always confirm the review step against the printed card.
- A generic accepted format cannot distinguish letters from digits; use a precise pattern to enable confusion correction. `B`/`8` remain ambiguous for hex formats because both are valid.
- The scanner expects the identifier to be in the card's bottom-right corner and the card to be held roughly aligned with the guide. It does not detect arbitrary card layouts or multi-line text.
- Photo upload is a single-photo fallback. It OCRs the whole image first, then retries on the bottom-right 55% region if the identifier is not found. Batch multi-photo import is not implemented.
