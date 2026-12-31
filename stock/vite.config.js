import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createStockApi } from './server/api.mjs'

// 本地数据 API：dev 和 preview 都挂同一个中间件（/api/market、/api/screen、/api/stock …）
function stockApi() {
  return {
    name: 'stock-api',
    configureServer(server) {
      server.middlewares.use(createStockApi())
    },
    configurePreviewServer(server) {
      server.middlewares.use(createStockApi())
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [vue(), stockApi()],
  server: { host: true, port: 5190 },
  preview: { host: true, port: 5190 },
})
