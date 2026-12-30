import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'apps/web',
  base: '/calendar/',
  plugins: [react(), {
    name: 'planner-dev-routes',
    configureServer(server) {
      server.middlewares.use((request, _response, next) => {
        if (/^\/(?:schedule|tracker)\/?(?:\?|$)/.test(request.url ?? '')) request.url = '/calendar/';
        if (/^\/calendar\/(?:emotions|todo)(?:\?|$)/.test(request.url ?? '')) request.url = '/calendar/emotions.html';
        next();
      });
    },
  }],
  build: { outDir: '../../dist/web', emptyOutDir: true,
    rolldownOptions: { input: [resolve('apps/web/index.html'), resolve('apps/web/emotions.html')] } },
  server: {
    host: '127.0.0.1',
    strictPort: true,
    proxy: { '/calendar/api/v1': 'http://127.0.0.1:3000' },
  },
});
