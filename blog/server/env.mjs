/**
 * 极简 .env 读取（不引第三方依赖）：
 *   KEY=value
 *   export KEY="value with spaces"   # 支持 export 前缀、单 / 双引号、行内注释
 * 文件不存在 / 读不了都返回 {}，不抛错。
 */
import fs from 'node:fs'

/** 解析 .env 文本 → 键值对（值一律是字符串）。 */
export function parseDotEnv(text) {
  const out = {}
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!match) continue
    const key = match[1]
    let rest = match[2].trim()
    let value = ''
    if (rest.startsWith('"') || rest.startsWith("'")) {
      const quote = rest[0]
      let end = -1
      for (let i = 1; i < rest.length; i += 1) {
        if (rest[i] === '\\' && quote === '"') {
          i += 1
          continue
        }
        if (rest[i] === quote) {
          end = i
          break
        }
      }
      const inner = end > 0 ? rest.slice(1, end) : rest.slice(1)
      value = quote === '"' ? inner.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner
    } else {
      value = rest.replace(/\s+#.*$/, '').trim()
    }
    out[key] = value
  }
  return out
}

/** 读 .env 文件 → 键值对；文件不存在返回 {}。 */
export function readDotEnvFile(filePath) {
  if (!filePath) return {}
  try {
    return parseDotEnv(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return {}
  }
}

/**
 * 把 .env 写进目标 env（默认 process.env），**不覆盖已有的环境变量**。
 * 返回实际写入的键值对。
 */
export function loadDotEnv(filePath, env = process.env) {
  const parsed = readDotEnvFile(filePath)
  const loaded = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (env[key] === undefined || env[key] === '') {
      env[key] = value
      loaded[key] = value
    }
  }
  return loaded
}
