import { defineConfig, loadEnv, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import type { IncomingMessage, ServerResponse } from 'node:http'
import transferHandler from './api/transfer.ts'

function transferApiMiddleware(
  req: IncomingMessage,
  res: ServerResponse,
  next: (err?: unknown) => void,
): void {
  if (!req.url) return next()
  const url = new URL(req.url, 'http://localhost')
  if (url.pathname !== '/api/transfer') return next()
  Promise.resolve(transferHandler(req, res)).catch((error) => {
    console.error('[dev api] transfer failed', error)
    if (!res.headersSent) res.statusCode = 500
    res.end()
  })
}

function transferApiPlugin(): Plugin {
  return {
    name: 'kadnama-transfer-api',
    configureServer(server) {
      server.middlewares.use(transferApiMiddleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(transferApiMiddleware)
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  for (const key of [
    'BLOB_STORE_ID',
    'BLOB_WEBHOOK_PUBLIC_KEY',
    'VERCEL_OIDC_TOKEN',
    'BLOB_READ_WRITE_TOKEN',
  ]) {
    if (env[key] && !process.env[key]) process.env[key] = env[key]
  }

  return {
    base: '/',
    plugins: [
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: null,
        includeAssets: ['favicon.svg', 'icons/*.png', 'tesseract/*', 'tessdata/*'],
        manifest: {
          name: 'KadNama',
          short_name: 'KadNama',
          description:
            'KadNama — scan keycard identifiers with on-device OCR, review results, and export to Excel.',
          theme_color: '#F7F9FF',
          background_color: '#F7F9FF',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/icons/icon-192.png',
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: '/icons/icon-512.png',
              sizes: '512x512',
              type: 'image/png',
            },
            {
              src: '/icons/icon-maskable-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,svg,png,ico,json,wasm,gz,webmanifest}'],
          maximumFileSizeToCacheInBytes: 40 * 1024 * 1024,
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          navigateFallback: '/index.html',
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'google-fonts-stylesheets',
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-webfonts',
                expiration: {
                  maxEntries: 30,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
      }),
      transferApiPlugin(),
    ],
    server: {
      host: '0.0.0.0',
    },
    preview: {
      host: '0.0.0.0',
    },
  }
})
