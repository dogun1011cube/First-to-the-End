import { defineConfig } from 'vite';

export default defineConfig({
  root: '.',
  base: './',
  build: {
    outDir: 'dist',
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
  },
  // The worldgen worker imports the engine and content JSON as ES modules.
  worker: { format: 'es' },
  server: { port: 5173, host: true },
});
