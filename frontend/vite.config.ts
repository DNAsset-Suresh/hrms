import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The production build goes to frontend/dist, which Vercel serves as static files
// and `npm run start` serves locally. In development, /api is proxied to the
// Express backend on port 5000 so the browser stays same-origin.
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://localhost:5000', changeOrigin: false },
      '/socket.io': { target: 'http://localhost:5000', ws: true, changeOrigin: false },
    },
  },
  preview: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:5000' },
      '/socket.io': { target: 'http://localhost:5000', ws: true },
    },
  },
});
