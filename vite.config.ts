import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // host + allowedHosts let a free HTTPS tunnel (e.g. cloudflared) reach the dev server so phone GPS works.
  server: { host: true, allowedHosts: true },
  preview: { host: true, allowedHosts: true },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'icons/*.png'],
      manifest: {
        name: 'BusPulse Cooch Behar',
        short_name: 'BusPulse',
        description: 'Live bus tracking for NBSTC and private syndicate buses in Cooch Behar.',
        theme_color: '#0f766e',
        background_color: '#faf7f0',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        scope: '/',
        lang: 'en-IN',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // The APK must never be precached or answered with the SPA shell.
        globIgnores: ['**/downloads/**'],
        navigateFallbackDenylist: [/^\/downloads\//],
      },
    }),
  ],
});
