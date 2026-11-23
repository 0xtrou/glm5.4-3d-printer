import { defineConfig } from 'vite';

// Localhost only: never expose the dev or preview server on the LAN.
export default defineConfig({
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  build: { target: 'es2023', sourcemap: false, chunkSizeWarningLimit: 1500 },
});
