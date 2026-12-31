#!/usr/bin/env node
/**
 * 构建「工作台」全原生 Android UI APK（Java + 系统框架控件 + Canvas 终端 + OkHttp WebSocket；不用 WebView / AndroidX）。
 * 依赖（仓库外）：JDK 17、Android build-tools 34.0.0、platform 34 android.jar、okhttp/okio jar。
 * 默认工具链目录 ~/android-build：
 *   jdk/、sdk/build-tools/34.0.0/、sdk/platforms/android-34/android.jar、libs/okhttp-3.14.9.jar、libs/okio-1.17.2.jar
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
const VERSION_NAME = '2.0.4';
const VERSION_CODE = '6';
const MIN_SDK = '24';
const TARGET_SDK = '34';
const KEYSTORE_ALIAS = 'workstation';
const KEYSTORE_PASS = process.env.WORKSTATION_APK_KEYSTORE_PASS || 'workstation';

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

function findToolchain() {
  const tc = process.env.WORKSTATION_ANDROID_TOOLCHAIN || path.join(os.homedir(), 'android-build');
  let javaHome = process.env.JAVA_HOME || '';
  if (!javaHome || !isFile(path.join(javaHome, 'bin', exe('javac')))) {
    const cands = [path.join(tc, 'jdk'), ...safeList(tc).filter((n) => /^jdk/i.test(n)).map((n) => path.join(tc, n))];
    javaHome = cands.find((d) => isFile(path.join(d, 'bin', exe('javac')))) || javaHome;
  }
  let buildTools = process.env.ANDROID_BUILD_TOOLS || '';
  if (!buildTools || !isFile(path.join(buildTools, exe('aapt2')))) {
    const sdkBt = path.join(tc, 'sdk', 'build-tools');
    const cands = [
      ...(isDir(sdkBt) ? safeList(sdkBt).map((n) => path.join(sdkBt, n)) : []),
      path.join(tc, 'build-tools'),
      path.join(tc, 'build-tools', '34.0.0'),
    ];
    buildTools = cands.find((d) => isFile(path.join(d, exe('aapt2')))) || buildTools;
  }
  let androidJar = process.env.ANDROID_PLATFORM_JAR || '';
  if (!androidJar || !isFile(androidJar)) {
    const sdkPlat = path.join(tc, 'sdk', 'platforms');
    const cands = [
      path.join(sdkPlat, 'android-34', 'android.jar'),
      ...(isDir(sdkPlat) ? safeList(sdkPlat).map((n) => path.join(sdkPlat, n, 'android.jar')) : []),
      path.join(tc, 'platform-34', 'android.jar'),
      path.join(tc, 'android.jar'),
    ];
    androidJar = cands.find((p) => isFile(p)) || androidJar;
  }
  const libsDir = process.env.WORKSTATION_ANDROID_LIBS || path.join(tc, 'libs');
  const okhttp = path.join(libsDir, 'okhttp-3.14.9.jar');
  const okio = path.join(libsDir, 'okio-1.17.2.jar');
  const missing = [];
  if (!javaHome || !isFile(path.join(javaHome, 'bin', exe('javac')))) missing.push('JDK 17');
  if (!buildTools || !isFile(path.join(buildTools, exe('aapt2')))) missing.push('Android build-tools 34.0.0');
  if (!androidJar || !isFile(androidJar)) missing.push('android-34/android.jar');
  if (!isFile(okhttp)) missing.push(`okhttp-3.14.9.jar（放到 ${libsDir}）`);
  if (!isFile(okio)) missing.push(`okio-1.17.2.jar（放到 ${libsDir}）`);
  if (missing.length) throw new Error('缺少原生 APK 构建依赖：' + missing.join('、'));
  return {
    javaHome,
    java: path.join(javaHome, 'bin', exe('java')),
    javac: path.join(javaHome, 'bin', exe('javac')),
    jar: path.join(javaHome, 'bin', exe('jar')),
    keytool: path.join(javaHome, 'bin', exe('keytool')),
    aapt2: path.join(buildTools, exe('aapt2')),
    zipalign: path.join(buildTools, exe('zipalign')),
    d8Jar: path.join(buildTools, 'lib', 'd8.jar'),
    apksignerJar: path.join(buildTools, 'lib', 'apksigner.jar'),
    androidJar,
    okhttp,
    okio,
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

function walk(dir, filter, out = []) {
  for (const name of safeList(dir)) {
    const full = path.join(dir, name);
    let st;
    try {
      st = fs.statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(full, filter, out);
    else if (!filter || filter(full)) out.push(full);
  }
  return out;
}

function sha256(file) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}

function main() {
  const tools = findToolchain();
  console.log(`[build-native] JDK: ${tools.javaHome}`);
  console.log(`[build-native] build-tools: ${path.dirname(tools.aapt2)}`);
  console.log(`[build-native] okhttp: ${tools.okhttp}`);

  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  const genDir = path.join(BUILD_DIR, 'gen');
  const classesDir = path.join(BUILD_DIR, 'classes');
  const dexDir = path.join(BUILD_DIR, 'dex');
  for (const d of [genDir, classesDir, dexDir]) fs.mkdirSync(d, { recursive: true });

  console.log('[build-native] 1/6 aapt2 资源编译 / 链接');
  const resZip = path.join(BUILD_DIR, 'res.zip');
  run('aapt2 compile', tools.aapt2, ['compile', '--dir', path.join(ANDROID_DIR, 'res'), '-o', resZip], { cwd: ANDROID_DIR });
  const baseApk = path.join(BUILD_DIR, 'base-unsigned.apk');
  run(
    'aapt2 link',
    tools.aapt2,
    [
      'link',
      '-o',
      baseApk,
      '-I',
      tools.androidJar,
      '--manifest',
      path.join(ANDROID_DIR, 'AndroidManifest.xml'),
      '--java',
      genDir,
      '--min-sdk-version',
      MIN_SDK,
      '--target-sdk-version',
      TARGET_SDK,
      '--version-code',
      VERSION_CODE,
      '--version-name',
      VERSION_NAME,
      '--auto-add-overlay',
      resZip,
    ],
    { cwd: ANDROID_DIR }
  );

  console.log('[build-native] 2/6 javac 编译（原生 Java + OkHttp）');
  const cp = [tools.androidJar, tools.okhttp, tools.okio].join(path.delimiter);
  const sources = [
    ...walk(genDir, (f) => f.endsWith('.java')),
    ...walk(path.join(ANDROID_DIR, 'src'), (f) => f.endsWith('.java')),
  ];
  run('javac', tools.javac, ['--release', '8', '-encoding', 'UTF-8', '-classpath', cp, '-d', classesDir, ...sources]);
  const classFiles = walk(classesDir, (f) => f.endsWith('.class')).sort();
  if (!classFiles.length) throw new Error('javac 没有产出 class 文件');

  console.log('[build-native] 3/6 d8 → classes.dex（含 okhttp/okio）');
  run(
    'd8',
    tools.java,
    [
      '-cp',
      tools.d8Jar,
      'com.android.tools.r8.D8',
      '--release',
      '--lib',
      tools.androidJar,
      '--min-api',
      MIN_SDK,
      '--output',
      dexDir,
      ...classFiles,
      tools.okhttp,
      tools.okio,
    ],
    { cwd: BUILD_DIR }
  );
  const dexFile = path.join(dexDir, 'classes.dex');
  if (!isFile(dexFile)) throw new Error('d8 没有产出 classes.dex');

  console.log('[build-native] 4/6 打包 dex + zipalign');
  run('jar 添加 classes.dex', tools.jar, ['--update', '--file', baseApk, '-C', dexDir, 'classes.dex']);
  const alignedApk = path.join(BUILD_DIR, 'aligned.apk');
  run('zipalign', tools.zipalign, ['-f', '4', baseApk, alignedApk]);

  console.log('[build-native] 5/6 签名');
  const keystore =
    process.env.WORKSTATION_APK_KEYSTORE || path.join(os.homedir(), '.workstation-mobile', 'keystore.jks');
  if (!isFile(keystore)) {
    fs.mkdirSync(path.dirname(keystore), { recursive: true });
    run('keytool', tools.keytool, [
      '-genkeypair', '-keystore', keystore, '-alias', KEYSTORE_ALIAS, '-keyalg', 'RSA', '-keysize', '2048',
      '-validity', '10000', '-storepass', KEYSTORE_PASS, '-keypass', KEYSTORE_PASS,
      '-dname', 'CN=Workstation Mobile,O=Leopisces,C=CN', '-noprompt',
    ]);
  }
  const outApk = path.resolve(args.out || path.join(BUILD_DIR, 'WorkstationNative.apk'));
  fs.mkdirSync(path.dirname(outApk), { recursive: true });
  run('apksigner sign', tools.java, [
    '-cp', tools.apksignerJar, 'com.android.apksigner.ApkSignerTool', 'sign',
    '--ks', keystore, '--ks-key-alias', KEYSTORE_ALIAS,
    '--ks-pass', `pass:${KEYSTORE_PASS}`, '--key-pass', `pass:${KEYSTORE_PASS}`,
    '--min-sdk-version', MIN_SDK, '--out', outApk, alignedApk,
  ]);

  console.log('[build-native] 6/6 验证 APK');
  const verifyOut = run('apksigner verify', tools.java, [
    '-cp', tools.apksignerJar, 'com.android.apksigner.ApkSignerTool', 'verify', '--verbose', '--print-certs', outApk,
  ]);
  const badgingOut = run('aapt2 dump badging', tools.aapt2, ['dump', 'badging', outApk]);
  const size = fs.statSync(outApk).size;
  const hash = sha256(outApk);
  const keyLines = badgingOut.split('\n').filter((l) =>
    /^(package:|sdkVersion:|targetSdkVersion:|uses-permission:|application-label:|launchable-activity:)/.test(l)
  );
  const info = [
    '工作台 · 全原生 Android UI APK 构建信息',
    `构建时间：${new Date().toISOString()}`,
    `APP 版本：${VERSION_NAME}（versionCode ${VERSION_CODE}）`,
    `文件：${outApk}`,
    `大小：${size} 字节（${(size / 1024).toFixed(1)} KB）`,
    `SHA-256：${hash}`,
    `签名校验：\n${verifyOut}`,
    `APK 信息：\n${keyLines.join('\n')}`,
  ].join('\n\n');
  const infoFile = path.join(BUILD_DIR, 'apk-info.txt');
  fs.writeFileSync(infoFile, info + '\n', 'utf8');
  if (args.evidenceDir) {
    fs.mkdirSync(args.evidenceDir, { recursive: true });
    fs.copyFileSync(outApk, path.join(args.evidenceDir, 'WorkstationNative.apk'));
    fs.copyFileSync(infoFile, path.join(args.evidenceDir, 'native-apk-info.txt'));
  }
  try {
    const relDir = path.join(ROOT, 'release');
    fs.mkdirSync(relDir, { recursive: true });
    if (path.resolve(path.join(relDir, 'WorkstationNative.apk')) !== outApk) {
      fs.copyFileSync(outApk, path.join(relDir, 'WorkstationNative.apk'));
    }
  } catch {}
  console.log('');
  console.log(`原生 APK 构建成功：${outApk}`);
  console.log(`大小：${(size / 1024).toFixed(1)} KB  SHA-256：${hash}`);
  console.log('application-label:' + (keyLines.find((l) => l.startsWith('application-label')) || ''));
}

try {
  main();
} catch (err) {
  console.error('[build-native] 失败：' + ((err && err.message) || err));
  process.exit(1);
}
