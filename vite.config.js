import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],

  // Vite dev server — same port the Electron main process expects in dev mode
  server: {
    port: 5173,
    strictPort: true,
  },

  // Production build → dist/   (Electron loads dist/index.html)
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Relative asset paths so Electron can load them from the filesystem
    // (file:// protocol doesn't allow absolute /assets/... paths)
    assetsDir: 'assets',
    rollupOptions: {
      input: path.resolve(__dirname, 'index.html'),
    },
  },

  // Make all asset URLs relative so file:// loading works in Electron
  base: './',
});
