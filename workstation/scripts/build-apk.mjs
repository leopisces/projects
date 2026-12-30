#!/usr/bin/env node
/**
 * 构建 Workstation 手机端 APK（Android WebView 壳，无 Gradle / 无第三方库）。
 *
 * 依赖（都在仓库外，环境变量或默认目录自动查找）：
 *   - JDK 17（javac / java / keytool / jar）
 *   - Android build-tools 34.0.0（aapt2 / zipalign / lib/d8.jar / lib/apksigner.jar）
 *   - Android platform 34（android.jar）
 *
 * 默认工具链目录：$WORKSTATION_ANDROID_TOOLCHAIN 或 ~/android-build（结构：jdk/、sdk/build-tools/34.0.0/、sdk/platforms/android-34/android.jar）
 * 也可用环境变量单独覆盖：JAVA_HOME、ANDROID_BUILD_TOOLS、ANDROID_PLATFORM_JAR、WORKSTATION_APK_KEYSTORE
 *
 * 用法：
 *   node scripts/build-apk.mjs [--out <apk路径>] [--evidence-dir <目录>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const ANDROID_DIR = path.join(ROOT, 'mobile', 'android');
const BUILD_DIR = path.join(ANDROID_DIR, 'build');
const PACKAGE = 'com.leopisces.workstation.mobile';
const VERSION_NAME = '1.0.0';
const VERSION_CODE = '1';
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

function exe(name) {
  return process.platform === 'win32' ? `${name}.exe` : name;
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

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
  const missing = [];
  if (!javaHome || !isFile(path.join(javaHome, 'bin', exe('javac')))) missing.push('JDK（javac）');
  if (!buildTools || !isFile(path.join(buildTools, exe('aapt2')))) missing.push('Android build-tools（aapt2）');
  if (!androidJar || !isFile(androidJar)) missing.push('Android platform android.jar');
  if (missing.length) {
    throw new Error(
      `缺少构建工具链：${missing.join('、')}\n` +
        `请安装 JDK 17 + Android build-tools 34.0.0 + platform 34，放到 ${tc}（jdk/、sdk/build-tools/34.0.0/、sdk/platforms/android-34/android.jar），\n` +
        `或用环境变量 JAVA_HOME / ANDROID_BUILD_TOOLS / ANDROID_PLATFORM_JAR 指定路径。`
    );
  }
  return {
    javaHome,
    java: path.join(javaHome, 'bin', exe('java')),
    javac: path.join(javaHome, 'bin', exe('javac')),
    jar: path.join(javaHome, 'bin', exe('jar')),
    keytool: path.join(javaHome, 'bin', exe('keytool')),
    buildTools,
    aapt2: path.join(buildTools, exe('aapt2')),
    zipalign: path.join(buildTools, exe('zipalign')),
    d8Jar: path.join(buildTools, 'lib', 'd8.jar'),
    apksignerJar: path.join(buildTools, 'lib', 'apksigner.jar'),
    androidJar,
  };
}

function safeList(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function run(label, cmd, cmdArgs, opts = {}) {
  const res = spawnSync(cmd, cmdArgs, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    ...opts,
  });
  if (res.error) throw new Error(`${label} 启动失败：${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(
      `${label} 失败（exit=${res.status}）\n${(res.stdout || '').slice(-3000)}\n${(res.stderr || '').slice(-3000)}`
    );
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

function findMainClasses(classesDir) {
  return walk(classesDir, (f) => f.endsWith('.class')).sort();
}

function sha256(file) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}

async function main() {
  const tools = findToolchain();
  console.log(`[build-apk] JDK: ${tools.javaHome}`);
  console.log(`[build-apk] build-tools: ${tools.buildTools}`);
  console.log(`[build-apk] android.jar: ${tools.androidJar}`);

  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  const genDir = path.join(BUILD_DIR, 'gen');
  const classesDir = path.join(BUILD_DIR, 'classes');
  const dexDir = path.join(BUILD_DIR, 'dex');
  const selftestDir = path.join(BUILD_DIR, 'selftest');
  for (const d of [genDir, classesDir, dexDir, selftestDir]) fs.mkdirSync(d, { recursive: true });

  const srcDir = path.join(ANDROID_DIR, 'src');
  const selfFile = path.join(
    ANDROID_DIR,
    'selftest',
    'com',
    'leopisces',
    'workstation',
    'mobile',
    'PairingSelfTest.java'
  );
  const pairingFile = path.join(srcDir, 'com', 'leopisces', 'workstation', 'mobile', 'Pairing.java');

  // 1) 纯 Java 配对逻辑自测（不依赖 Android）
  console.log('[build-apk] 1/7 Pairing 自测');
  run('编译 PairingSelfTest', tools.javac, [
    '--release',
    '8',
    '-encoding',
    'UTF-8',
    '-d',
    selftestDir,
    pairingFile,
    selfFile,
  ]);
  const selfOut = run('运行 PairingSelfTest', tools.java, [
    '-cp',
    selftestDir,
    `${PACKAGE}.PairingSelfTest`,
  ]);
  console.log('  ' + selfOut.split('\n').pop());

  // 2) 资源编译 + 链接（生成 R.java）
  console.log('[build-apk] 2/7 aapt2 资源编译 / 链接');
  const resZip = path.join(BUILD_DIR, 'res.zip');
  run('aapt2 compile', tools.aapt2, ['compile', '--dir', path.join(ANDROID_DIR, 'res'), '-o', resZip], {
    cwd: ANDROID_DIR,
  });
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

  // 3) 编译 Java 源码（含 gen/R.java）
  console.log('[build-apk] 3/7 javac 编译');
  const sources = [
    ...walk(genDir, (f) => f.endsWith('.java')),
    ...walk(srcDir, (f) => f.endsWith('.java')),
  ];
  run('javac', tools.javac, [
    '--release',
    '8',
    '-encoding',
    'UTF-8',
    '-classpath',
    tools.androidJar,
    '-d',
    classesDir,
    ...sources,
  ]);
  const classFiles = findMainClasses(classesDir);
  if (!classFiles.length) throw new Error('javac 没有产出 class 文件');

  // 4) d8 → classes.dex
  console.log('[build-apk] 4/7 d8 生成 dex');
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
    ],
    { cwd: BUILD_DIR }
  );
  const dexFile = path.join(dexDir, 'classes.dex');
  if (!isFile(dexFile)) throw new Error('d8 没有产出 classes.dex');

  // 5) 把 dex 加进 apk（用 JDK jar 工具，无需 zip 命令）→ zipalign
  console.log('[build-apk] 5/7 打包 dex + zipalign');
  run('jar 添加 classes.dex', tools.jar, ['--update', '--file', baseApk, '-C', dexDir, 'classes.dex']);
  const alignedApk = path.join(BUILD_DIR, 'aligned.apk');
  run('zipalign', tools.zipalign, ['-f', '4', baseApk, alignedApk]);

  // 6) 签名（密钥只放本机，不进公开仓库；自动生成一次后复用，保证升级覆盖安装）
  console.log('[build-apk] 6/7 签名');
  const keystore =
    process.env.WORKSTATION_APK_KEYSTORE || path.join(os.homedir(), '.workstation-mobile', 'keystore.jks');
  if (!isFile(keystore)) {
    fs.mkdirSync(path.dirname(keystore), { recursive: true });
    run('keytool 生成签名密钥', tools.keytool, [
      '-genkeypair',
      '-keystore',
      keystore,
      '-alias',
      KEYSTORE_ALIAS,
      '-keyalg',
      'RSA',
      '-keysize',
      '2048',
      '-validity',
      '10000',
      '-storepass',
      KEYSTORE_PASS,
      '-keypass',
      KEYSTORE_PASS,
      '-dname',
      'CN=Workstation Mobile,O=Leopisces,C=CN',
      '-noprompt',
    ]);
    console.log(`  已生成签名密钥：${keystore}（不进 git）`);
  }
  const outApk = path.resolve(args.out || path.join(BUILD_DIR, 'WorkstationMobile.apk'));
  fs.mkdirSync(path.dirname(outApk), { recursive: true });
  run('apksigner sign', tools.java, [
    '-cp',
    tools.apksignerJar,
    'com.android.apksigner.ApkSignerTool',
    'sign',
    '--ks',
    keystore,
    '--ks-key-alias',
    KEYSTORE_ALIAS,
    '--ks-pass',
    `pass:${KEYSTORE_PASS}`,
    '--key-pass',
    `pass:${KEYSTORE_PASS}`,
    '--min-sdk-version',
    MIN_SDK,
    '--out',
    outApk,
    alignedApk,
  ]);

  // 7) 验证 + 信息
  console.log('[build-apk] 7/7 验证 APK');
  const verifyOut = run('apksigner verify', tools.java, [
    '-cp',
    tools.apksignerJar,
    'com.android.apksigner.ApkSignerTool',
    'verify',
    '--verbose',
    '--print-certs',
    outApk,
  ]);
  const badgingOut = run('aapt2 dump badging', tools.aapt2, ['dump', 'badging', outApk]);
  const size = fs.statSync(outApk).size;
  const hash = sha256(outApk);
  const keyLines = badgingOut
    .split('\n')
    .filter((l) => /^(package:|sdkVersion:|targetSdkVersion:|uses-permission:|application-label:|launchable-activity:)/.test(l));
  const info = [
    'Workstation 手机端 APK 构建信息',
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
    fs.copyFileSync(outApk, path.join(args.evidenceDir, 'WorkstationMobile.apk'));
    fs.copyFileSync(infoFile, path.join(args.evidenceDir, 'apk-info.txt'));
  }
  // 同时放一份到 release/（gitignored，方便直接拿）
  try {
    const relDir = path.join(ROOT, 'release');
    fs.mkdirSync(relDir, { recursive: true });
    if (path.resolve(path.join(relDir, 'WorkstationMobile.apk')) !== outApk) {
      fs.copyFileSync(outApk, path.join(relDir, 'WorkstationMobile.apk'));
    }
  } catch {}

  console.log('');
  console.log(`APK 构建成功：${outApk}`);
  console.log(`大小：${(size / 1024).toFixed(1)} KB  SHA-256：${hash}`);
  console.log(`验证：apksigner verify OK；application-label / sdk / permissions 见 ${infoFile}`);
}

main().catch((err) => {
  console.error('[build-apk] 失败：' + ((err && err.message) || err));
  process.exit(1);
});
