import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// The SeatFlow API (server/index.ts) runs on 3001; the browser only talks to Vite.
// changeOrigin: false keeps the browser's Host header, so the API's same-origin
// check (Origin host === Host) passes for proxied requests.
const apiProxy = { '/api': { target: 'http://127.0.0.1:3001', changeOrigin: false } };

export default defineConfig({
  plugins: [react()],
  server: { proxy: apiProxy },
  preview: { proxy: apiProxy },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
  },
});
