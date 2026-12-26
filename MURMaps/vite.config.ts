import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({command}) => {
  const isBuild = command === 'build';
  const rawBase = isBuild
    ? process.env.VITE_BASE_PATH || './'
    : process.env.VITE_BASE_PATH || '/';
  const manifestBase = rawBase.startsWith('/')
    ? rawBase.endsWith('/')
      ? rawBase
      : `${rawBase}/`
    : '/';
  const iconPrefix = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;

  return {
    base: rawBase,
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'murmaps-logo.png',
        ],
        manifest: {
          id: manifestBase,
          name: 'MURMaps',
          short_name: 'MURMaps',
          lang: 'ru',
          description:
            'Онлайн-навигатор Муроморска с расчётом маршрутов на транспорте, пешком и на СИМ, 3D-картой и редактором.',
          theme_color: '#FFFFFF',
          background_color: '#F4F2EA',
          display: 'standalone',
          orientation: 'any',
          start_url: manifestBase,
          scope: manifestBase,
          icons: [
            {
              src: `${iconPrefix}pwa-192x192.png`,
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: `${iconPrefix}pwa-512x512.png`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: `${iconPrefix}pwa-maskable-512x512.png`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          globIgnores: [
            '**/data/murs-edits.json',
            '**/data/mtr-stations-and-routes.json',
            '**/data/mtr-departures.json',
            '**/data/magic-tracks.json',
            '**/assets/aistudio/**',
          ],
          navigateFallbackDenylist: [/^\/api\//, /^\/data\//, /^\/assets\//],
          runtimeCaching: [
            {
              urlPattern: /\/data\/(?:murs-edits|mtr-stations-and-routes|mtr-departures|magic-tracks)\.json$/i,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'murmaps-static-data',
                networkTimeoutSeconds: 5,
                expiration: {
                  maxEntries: 8,
                  maxAgeSeconds: 60 * 60 * 24 * 7,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/raw\.githubusercontent\.com\/tringoli\/MURStack\/.*(?:murs-edits|mtr-stations-and-routes|mtr-departures|magic-tracks)\.json$/i,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'murmaps-github-raw-data',
                networkTimeoutSeconds: 5,
                expiration: {
                  maxEntries: 8,
                  maxAgeSeconds: 60 * 60 * 24 * 7,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // Copies repository map save data/murs-edits.json into dist/data/murs-edits.json
      // so GitHub Pages and Android APK builds always bundle the latest committed map save.
      {
        name: 'sync-repo-edits-to-dist',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          const dataDir = path.resolve(rootDir, 'data');
          if (fs.existsSync(distDir) && fs.existsSync(dataDir)) {
            const distDataDir = path.resolve(distDir, 'data');
            const staticFiles = [
              'murs-edits.json',
              'mtr-stations-and-routes.json',
              'mtr-departures.json',
              'magic-tracks.json',
            ];
            for (const fileName of staticFiles) {
              const srcFile = path.resolve(dataDir, fileName);
              if (fs.existsSync(srcFile)) {
                fs.mkdirSync(distDataDir, {recursive: true});
                fs.copyFileSync(srcFile, path.resolve(distDataDir, fileName));
              }
            }
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    server: {
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      ...(process.env.DISABLE_HMR === 'true' ? {ws: false as const} : {}),
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
