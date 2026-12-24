import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createSiteApi } from './server/api.mjs'
import { NOTES_DIR_NAME, readSiteContent } from './server/content.mjs'

const projectRoot = path.dirname(fileURLToPath(import.meta.url))
const notesDir = path.join(projectRoot, NOTES_DIR_NAME)

/**
 * 让笔记目录「活」起来：
 * - dev / preview：挂上 /api/site 与 /api/events（每次请求实时扫描 notes/）
 * - build：顺带把当时的目录树与文章内容打成 dist/content.json，
 *          这样即使把 dist/ 丢到纯静态托管（没有 API），页面也能用这份快照打开
 */
function blogContentPlugin() {
  const mountApi = (server) => {
    const api = createSiteApi({ rootDir: notesDir, rootName: NOTES_DIR_NAME })
    server.middlewares.use((req, res, next) => api.middleware(req, res, next))
    if (server.httpServer) server.httpServer.once('close', () => api.close())
  }

  return {
    name: 'blog-live-content',
    configureServer: mountApi,
    configurePreviewServer: mountApi,
    generateBundle() {
      const content = readSiteContent(notesDir, { rootName: NOTES_DIR_NAME })
      this.emitFile({
        type: 'asset',
        fileName: 'content.json',
        source: JSON.stringify(content),
      })
    },
  }
}

// base: './' —— 产物 dist/ 丢到任意路径（含子目录）都能直接打开
export default defineConfig({
  base: './',
  plugins: [vue(), blogContentPlugin()],
  server: { port: 5179 },
  preview: { port: 5179 },
})
