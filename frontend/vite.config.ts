import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    headers: { 'Referrer-Policy': 'no-referrer' },
    watch: process.env.FILE_WATCH_POLLING === '1' ? { usePolling: true, interval: 300 } : undefined,
    proxy: {
      '/api': { target: process.env.API_PROXY_TARGET || 'http://127.0.0.1:8080', ws: true },
    },
  },
});
