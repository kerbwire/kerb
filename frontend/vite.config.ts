import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  resolve: { dedupe: ['viem'] },
  server: {
    proxy: {
      '/v1': 'http://127.0.0.1:8787',
      '/mcp': 'http://127.0.0.1:8787',
    },
  },
});
