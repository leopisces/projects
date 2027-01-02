import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createStockApi } from './server/api.mjs'

const SERVER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'server')

// 本地数据 API：dev 和 preview 都挂同一个中间件（/api/market、/api/screen、/api/stock …）
function stockApi() {
  return {
    name: 'stock-api',
    configureServer(server) {
      server.middlewares.use(createStockApi())
      // server/*.mjs 改动后 vite 不一定自动重启（中间件是启动时 import 的）→ 自己盯着，变了就重启
      server.watcher.add(SERVER_DIR)
      let pending = null
      server.watcher.on('change', (file) => {
        if (!path.resolve(file).startsWith(SERVER_DIR)) return
        clearTimeout(pending)
        pending = setTimeout(() => {
          server.config.logger.info(`[stock] server 代码变化（${path.basename(file)}）→ 重启 dev 服务`)
          server.restart()
        }, 120)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use(createStockApi())
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [vue(), stockApi()],
  server: { host: true, port: 5191 }, // 本地 dev 开发端口（:5190 留给本机常驻的生产服务，别撞端口）
  preview: { host: true, port: 5190 },
})
