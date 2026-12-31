#!/usr/bin/env node
/**
 * 构建「工作台」全原生 Android APK（Java + Material 3 / AndroidX 组件 + Canvas 终端 + OkHttp WebSocket；不用 WebView）。
 * 构建方式：Gradle（mobile/android-native/build.gradle，依赖 com.google.android.material:material / appcompat / okhttp）。
 * 依赖（仓库外，默认工具链目录 ~/android-build）：
 *   JDK 17、Android SDK platform 34 + build-tools 35、Gradle 8.14（也可用 GRADLE_BIN / PATH 里的 gradle）。
 * 用法：node scripts/build-native-apk.mjs [--out <apk>] [--evidence-dir <dir>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const ANDROID_DIR = path.join(ROOT, 'mobile', 'android-native');
const BUILD_DIR = path.join(ANDROID_DIR, 'build');
const VERSION_NAME = '2.2.1';
const VERSION_CODE = '11';
const KEYSTORE_ALIAS = 'workstation';

function parseArgs(argv) {
  const out = { out: null, evidenceDir: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') out.out = argv[++i] || null;
    else if (argv[i] === '--evidence-dir') out.evidenceDir = argv[++i] || null;
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const exe = (n) => (process.platform === 'win32' ? `${n}.exe` : n);
const safeList = (d) => {
  try {
    return fs.readdirSync(d);
  } catch {
    return [];
  }
};
const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

function findGradleBin() {
  const tc = process.env.WORKSTATION_ANDROID_TOOLCHAIN || path.join(os.homedir(), 'android-build');
  const binName = process.platform === 'win32' ? 'gradle.bat' : 'gradle';
  const cands = [];
  if (process.env.GRADLE_BIN && isFile(process.env.GRADLE_BIN)) return process.env.GRADLE_BIN;
  for (const name of safeList(tc).sort().reverse()) {
    if (/^gradle/i.test(name)) {
      const p = path.join(tc, name, 'bin', binName);
      if (isFile(p)) cands.push(p);
    }
  }
  const distsRoot = path.join(os.homedir(), '.gradle', 'wrapper', 'dists');
  for (const dist of safeList(distsRoot).sort().reverse()) {
    if (!/^gradle-/.test(dist)) continue;
    for (const hash of safeList(path.join(distsRoot, dist))) {
      const inner = path.join(distsRoot, dist, hash);
      for (const gv of safeList(inner).sort().reverse()) {
        if (!/^gradle-/.test(gv)) continue;
        const p = path.join(inner, gv, 'bin', binName);
        if (isFile(p)) cands.push(p);
      }
    }
  }
  if (cands.length) return cands[0];
  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['gradle'], { encoding: 'utf8' });
  const line = (which.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  return line && isFile(line) ? line : null;
}

function resolveToolchain() {
  const tc = process.env.WORKSTATION_ANDROID_TOOLCHAIN || path.join(os.homedir(), 'android-build');
  let javaHome = process.env.JAVA_HOME || '';
  if (!javaHome || !isFile(path.join(javaHome, 'bin', exe('java')))) {
    const cands = [path.join(tc, 'jdk'), ...safeList(tc).filter((n) => /^jdk/i.test(n)).map((n) => path.join(tc, n))];
    javaHome = cands.find((d) => isFile(path.join(d, 'bin', exe('java')))) || javaHome;
  }
  let sdkHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '';
  if (!sdkHome || !isDir(sdkHome)) {
    const cands = [path.join(tc, 'sdk'), path.join(tc, 'android-sdk')];
    sdkHome = cands.find((d) => isDir(d)) || sdkHome;
  }
  let buildTools = '';
  const btRoot = sdkHome ? path.join(sdkHome, 'build-tools') : '';
  for (const ver of safeList(btRoot).sort().reverse()) {
    if (isFile(path.join(btRoot, ver, exe('aapt2')))) {
      buildTools = path.join(btRoot, ver);
      break;
    }
  }
  const gradle = findGradleBin();
  const missing = [];
  if (!javaHome || !isFile(path.join(javaHome, 'bin', exe('java')))) missing.push('JDK 17');
  if (!sdkHome || !isDir(sdkHome)) missing.push('Android SDK（ANDROID_HOME 或 ~/android-build/sdk）');
  if (!buildTools) missing.push('Android build-tools 35');
  if (!gradle) missing.push('Gradle 8.x（GRADLE_BIN / ~/android-build/gradle-* / ~/.gradle/wrapper/dists）');
  if (missing.length) throw new Error('缺少原生 APK 构建依赖：' + missing.join('、'));
  return {
    javaHome,
    java: path.join(javaHome, 'bin', exe('java')),
    sdkHome,
    buildTools,
    aapt2: path.join(buildTools, exe('aapt2')),
    apksignerJar: path.join(buildTools, 'lib', 'apksigner.jar'),
    gradle,
  };
}

function run(label, cmd, cmdArgs, opts = {}) {
  const res = spawnSync(cmd, cmdArgs, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    ...opts,
  });
  if (res.error) throw new Error(`${label} 启动失败：${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`${label} 失败（exit=${res.status}）\n${(res.stdout || '').slice(-3000)}\n${(res.stderr || '').slice(-3000)}`);
  }
  return `${res.stdout || ''}${res.stderr || ''}`.trim();
}

function runGradle(gradleBin, gradleArgs, cwd, env) {
  const opts = {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    cwd,
    env,
  };
  if (process.platform === 'win32' && /\.bat$/i.test(gradleBin)) {
    const quote = (a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
    return spawnSync(`"${gradleBin}" ${gradleArgs.map(quote).join(' ')}`, { ...opts, shell: true });
  }
  return spawnSync(gradleBin, gradleArgs, opts);
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function main() {
  const tools = resolveToolchain();
  console.log(`[build-native] JDK: ${tools.javaHome}`);
  console.log(`[build-native] Android SDK: ${tools.sdkHome}`);
  console.log(`[build-native] Gradle: ${tools.gradle}`);
  console.log('[build-native] 1/3 Gradle assembleRelease（Material 3 / AndroidX）');

  const env = {
    ...process.env,
    JAVA_HOME: tools.javaHome,
    ANDROID_HOME: tools.sdkHome,
    ANDROID_SDK_ROOT: tools.sdkHome,
    PATH: `${path.join(tools.javaHome, 'bin')}${path.delimiter}${process.env.PATH || ''}`,
  };
  const gradleArgs = [
    '--no-daemon',
    '--console=plain',
    'assembleRelease',
    `-PappVersionCode=${VERSION_CODE}`,
    `-PappVersionName=${VERSION_NAME}`,
  ];
  const res = runGradle(tools.gradle, gradleArgs, ANDROID_DIR, env);
  const out = `${res.stdout || ''}${res.stderr || ''}`;
  if (res.status !== 0) {
    throw new Error(`Gradle 构建失败（exit=${res.status}）\n${out.slice(-4000)}`);
  }

  console.log('[build-native] 2/3 收集 APK');
  const builtApk = path.join(BUILD_DIR, 'outputs', 'apk', 'release', 'workstation-native-release.apk');
  if (!fs.existsSync(builtApk)) throw new Error(`Gradle 没有产出 APK：${builtApk}`);
  const targetApk = args.out ? path.resolve(args.out) : path.join(ROOT, 'release', 'WorkstationNative.apk');
  fs.mkdirSync(path.dirname(targetApk), { recursive: true });
  fs.copyFileSync(builtApk, targetApk);

  console.log('[build-native] 3/3 验证 APK');
  const badging = run('aapt2 dump badging', tools.aapt2, ['dump', 'badging', targetApk]);
  let signer = '';
  if (isFile(tools.apksignerJar)) {
    try {
      signer = run('apksigner verify', tools.java, ['-jar', tools.apksignerJar, 'verify', '--print-certs', targetApk]);
    } catch (err) {
      signer = `(apksigner 校验跳过：${err.message.split('\n')[0]})`;
    }
  }
  const size = fs.statSync(targetApk).size;
  const sha256 = sha256File(targetApk);
  const versionMatch = badging.match(/versionCode='(\d+)'\s+versionName='([^']+)'/);
  const appVersion = versionMatch ? `${versionMatch[2]}（versionCode ${versionMatch[1]}）` : `${VERSION_NAME}（versionCode ${VERSION_CODE}）`;

  const info = [
    `构建时间：${new Date().toISOString()}`,
    `APP 版本：${appVersion}`,
    `大小：${size} 字节（${(size / 1024).toFixed(1)} KB）`,
    `SHA-256：${sha256}`,
    '',
    '--- aapt2 dump badging ---',
    badging,
    '',
    '--- apksigner verify --print-certs ---',
    signer,
    '',
  ].join('\n');

  if (args.evidenceDir) {
    const evDir = path.resolve(args.evidenceDir);
    fs.mkdirSync(evDir, { recursive: true });
    fs.copyFileSync(targetApk, path.join(evDir, 'WorkstationNative.apk'));
    fs.writeFileSync(path.join(evDir, 'native-apk-info.txt'), info, 'utf8');
  }

  console.log('');
  console.log(`原生 APK 构建成功：${targetApk}`);
  console.log(`大小：${(size / 1024).toFixed(1)} KB  SHA-256：${sha256}`);
  console.log(badging.split(/\r?\n/).find((l) => l.startsWith('application-label:')) || '');
  console.log(`APP 版本：${appVersion}`);
}

try {
  main();
} catch (err) {
  console.error(`[build-native] 失败：${(err && err.message) || err}`);
  process.exit(1);
}
