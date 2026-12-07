import { defineConfig } from 'vite';

// Served at https://opensource.solo.engineer/printer/, so every URL lives under /printer/.
// The build goes to dist/printer/ and the Worker serves dist/, so /printer/x resolves to a file.
// Localhost only: never expose the dev or preview server on the LAN.
export default defineConfig({
  base: '/printer/',
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  build: { target: 'es2023', sourcemap: false, chunkSizeWarningLimit: 1500, outDir: 'dist/printer', emptyOutDir: true },
});
