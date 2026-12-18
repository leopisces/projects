import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const webRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: webRoot,
  plugins: [vue()],
  build: {
    outDir: path.join(webRoot, 'dist'),
    emptyOutDir: true,
    // highlight.js（代码语法着色，lib/common 36 种语言）把主包撑到 ~630KB；本地桌面壳子不在乎包体，抬高阀值避免误报
    chunkSizeWarningLimit: 900,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:7788',
      '/ws': { target: 'ws://127.0.0.1:7788', ws: true },
    },
  },
});
