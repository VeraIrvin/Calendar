import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'apps/web',
  base: '/calendar/',
  plugins: [react()],
  build: { outDir: '../../dist/web', emptyOutDir: true },
  server: {
    host: '127.0.0.1',
    strictPort: true,
    proxy: { '/calendar/api/v1': 'http://127.0.0.1:3000' },
  },
});
