#!/usr/bin/env node
/**
 * 构建「工作台 · 买卖点提醒」手机端 APK（stock/android/，Java + 原生 WebView 壳 + 前台盯盘服务 + 通知）。
 *
 * 依赖（仓库外）：
 *   JDK 17+（JAVA_HOME 或 ~/tools/jdk-*）
 *   Android SDK（ANDROID_HOME / ANDROID_SDK_ROOT 或 ~/tools/android-sdk；需要 platform 36 + build-tools）
 *   Gradle 8.13+（GRADLE_BIN 或 ~/.gradle/wrapper/dists 里缓存的那个）
 *   AGP 8.13.0（首次构建需能访问 maven.google.com；之后走 ~/.gradle 缓存）
 *
 * 用法（在 stock 目录）：node androiduild-apk.mjs [--out <apk>] [--evidence <file>] [--version 1.0.0] [--code 1]
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url)) // stock/android
const ROOT = path.resolve(HERE, '..') // stock
const ANDROID_DIR = HERE
const BUILD_DIR = path.join(ANDROID_DIR, 'build')
const DEFAULT_OUT = path.join(ROOT, 'apk', 'stock-watch.apk')

const args = { out: null, evidence: null, version: '1.0.0', code: '1' }
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]
  if (a === '--out') args.out = process.argv[++i]
  else if (a === '--evidence') args.evidence = process.argv[++i]
  else if (a === '--version') args.version = process.argv[++i]
  else if (a === '--code') args.code = process.argv[++i]
}

const exe = (n) => (process.platform === 'win32' ? `${n}.exe` : n)
const list = (d) => {
  try {
    return fs.readdirSync(d)
  } catch {
    return []
  }
}
const isFile = (p) => {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}
const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

function findGradle() {
  const bin = process.platform === 'win32' ? 'gradle.bat' : 'gradle'
  if (process.env.GRADLE_BIN && isFile(process.env.GRADLE_BIN)) return process.env.GRADLE_BIN
  const dists = path.join(os.homedir(), '.gradle', 'wrapper', 'dists')
  const cands = []
  for (const dist of list(dists).sort().reverse()) {
    if (!/^gradle-/.test(dist)) continue
    for (const hash of list(path.join(dists, dist))) {
      const inner = path.join(dists, dist, hash)
      for (const gv of list(inner).sort().reverse()) {
        if (!/^gradle-/.test(gv)) continue
        const p = path.join(inner, gv, 'bin', bin)
        if (isFile(p)) cands.push(p)
      }
    }
  }
  return cands[0] || null
}

function resolveToolchain() {
  let javaHome = process.env.JAVA_HOME || ''
  if (!javaHome || !isFile(path.join(javaHome, 'bin', exe('java')))) {
    const tools = path.join(os.homedir(), 'tools')
    const cands = list(tools)
      .filter((n) => /^jdk/i.test(n))
      .sort()
      .reverse()
      .map((n) => path.join(tools, n))
    javaHome = cands.find((d) => isFile(path.join(d, 'bin', exe('java')))) || javaHome
  }
  let sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || ''
  if (!sdk || !isDir(sdk)) {
    const cands = [path.join(os.homedir(), 'tools', 'android-sdk'), path.join(os.homedir(), 'android-build', 'sdk'), path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk')]
    sdk = cands.find((d) => isDir(d)) || sdk
  }
  let buildTools = ''
  const btRoot = sdk ? path.join(sdk, 'build-tools') : ''
  for (const v of list(btRoot).sort().reverse()) {
    if (isFile(path.join(btRoot, v, exe('aapt2')))) {
      buildTools = path.join(btRoot, v)
      break
    }
  }
  const gradle = findGradle()
  const missing = []
  if (!javaHome || !isFile(path.join(javaHome, 'bin', exe('java')))) missing.push('JDK 17+（JAVA_HOME 或 ~/tools/jdk-*）')
  if (!sdk || !isDir(sdk)) missing.push('Android SDK（ANDROID_HOME 或 ~/tools/android-sdk）')
  if (!buildTools) missing.push('Android build-tools')
  if (!gradle) missing.push('Gradle 8.13+（GRADLE_BIN 或 ~/.gradle/wrapper/dists）')
  if (missing.length) throw new Error('缺少 APK 构建依赖：' + missing.join('、'))
  return {
    javaHome,
    java: path.join(javaHome, 'bin', exe('java')),
    keytool: path.join(javaHome, 'bin', exe('keytool')),
    sdk,
    buildTools,
    aapt2: path.join(buildTools, exe('aapt2')),
    apksignerJar: path.join(buildTools, 'lib', 'apksigner.jar'),
    gradle,
  }
}

function ensureKeystore(tools) {
  const ks = process.env.STOCK_APK_KEYSTORE || path.join(os.homedir(), '.stock-apk', 'keystore.jks')
  if (isFile(ks)) return ks
  fs.mkdirSync(path.dirname(ks), { recursive: true })
  const pass = process.env.STOCK_APK_KEYSTORE_PASS || 'stockwatch'
  const res = spawnSync(
    tools.keytool,
    ['-genkeypair', '-keystore', ks, '-alias', 'stockwatch', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-storepass', pass, '-keypass', pass, '-dname', 'CN=Stock Watch, OU=personal, O=yaowoo, L=local, C=CN'],
    { encoding: 'utf8', windowsHide: true }
  )
  if (res.status !== 0) throw new Error('生成签名密钥失败：\n' + (res.stdout || '') + (res.stderr || ''))
  console.log('[apk] 已生成签名密钥：' + ks)
  return ks
}

function runGradle(gradleBin, gradleArgs, cwd, env) {
  const opts = { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, cwd, env }
  if (process.platform === 'win32' && /\.bat$/i.test(gradleBin)) {
    const quote = (a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)
    return spawnSync(`"${gradleBin}" ${gradleArgs.map(quote).join(' ')}`, { ...opts, shell: true })
  }
  return spawnSync(gradleBin, gradleArgs, opts)
}

function run(label, cmd, cmdArgs) {
  const res = spawnSync(cmd, cmdArgs, { encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 })
  if (res.status !== 0) throw new Error(`${label} 失败：\n${(res.stdout || '').slice(-2000)}\n${(res.stderr || '').slice(-2000)}`)
  return `${res.stdout || ''}${res.stderr || ''}`.trim()
}

function main() {
  const tools = resolveToolchain()
  console.log('[apk] JDK: ' + tools.javaHome)
  console.log('[apk] Android SDK: ' + tools.sdk + '（build-tools ' + path.basename(tools.buildTools) + '）')
  console.log('[apk] Gradle: ' + tools.gradle)
  const ks = ensureKeystore(tools)

  const env = {
    ...process.env,
    JAVA_HOME: tools.javaHome,
    ANDROID_HOME: tools.sdk,
    ANDROID_SDK_ROOT: tools.sdk,
    STOCK_APK_KEYSTORE: ks,
    PATH: path.join(tools.javaHome, 'bin') + path.delimiter + (process.env.PATH || ''),
  }
  const gradleArgs = ['--no-daemon', '--console=plain', 'assembleRelease', `-PappVersionCode=${args.code}`, `-PappVersionName=${args.version}`]
  console.log('[apk] 1/3 Gradle assembleRelease ...')
  const res = runGradle(tools.gradle, gradleArgs, ANDROID_DIR, env)
  const out = `${res.stdout || ''}${res.stderr || ''}`
  if (res.status !== 0) throw new Error(`Gradle 构建失败（exit=${res.status}）\n${out.slice(-4000)}`)

  console.log('[apk] 2/3 收集 APK')
  const candidates = [
    path.join(BUILD_DIR, 'outputs', 'apk', 'release', 'stock-watch-release.apk'),
    path.join(BUILD_DIR, 'outputs', 'apk', 'release', 'app-release.apk'),
  ]
  const built = candidates.find((p) => fs.existsSync(p)) || path.join(BUILD_DIR, 'outputs', 'apk', 'release', fs.readdirSync(path.join(BUILD_DIR, 'outputs', 'apk', 'release')).find((f) => f.endsWith('.apk')) || '')
  if (!built || !fs.existsSync(built)) throw new Error('Gradle 没有产出 APK（看 android/build/outputs/apk/release/）')
  const target = args.out ? path.resolve(args.out) : DEFAULT_OUT
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.copyFileSync(built, target)

  console.log('[apk] 3/3 校验 APK')
  const badging = run('aapt2 dump badging', tools.aapt2, ['dump', 'badging', target])
  let signer = '(跳过)'
  if (isFile(tools.apksignerJar)) {
    try {
      signer = run('apksigner verify', tools.java, ['-jar', tools.apksignerJar, 'verify', '--print-certs', target])
    } catch (e) {
      signer = 'apksigner 校验失败：' + String(e.message || e).split('\n')[0]
    }
  }
  const size = fs.statSync(target).size
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex')
  const pkgLine = badging.split(/\r?\n/).filter((l) => /^(package|application-label|sdkVersion|targetSdkVersion|launchable-activity)/.test(l))
  const info = [
    '构建时间：' + new Date().toISOString(),
    'APK：' + target,
    '大小：' + size + ' 字节（' + (size / 1024).toFixed(1) + ' KB）',
    'SHA-256：' + sha256,
    '',
    '--- aapt2 dump badging（摘要）---',
    ...pkgLine,
    '',
    '--- apksigner verify --print-certs ---',
    signer,
    '',
  ].join('\n')
  console.log(info.split('\n').filter((l) => /^(APK：|大小：|SHA-256|package:|application-label|sdkVersion|targetSdkVersion|launchable-activity|V1|V2|V3)/.test(l)).join('\n'))
  if (args.evidence) {
    fs.mkdirSync(path.dirname(path.resolve(args.evidence)), { recursive: true })
    fs.writeFileSync(args.evidence, info, 'utf8')
    console.log('[apk] 证据已写入：' + args.evidence)
  }
  console.log('[apk] 完成 → ' + target)
  console.log('[apk] 手机下载地址（服务起来后）：http://stock.yaowoo.top/apk/stock-watch.apk')
}

main()
