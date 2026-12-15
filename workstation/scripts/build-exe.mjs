import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// electron / electron-builder 二进制走国内镜像
process.env.ELECTRON_MIRROR = process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/';
process.env.ELECTRON_BUILDER_BINARIES_MIRROR =
  process.env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/';

function runStep(label, args) {
  console.log(`\n[build:exe] ${label}`);
  const r = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`[build:exe] ${label} 失败（exit ${r.status}）`);
    process.exit(r.status || 1);
  }
}

// 1) 构建前端到 web/dist（打包时作为 resources/web/dist 带上）
runStep('构建前端 (vite build)', ['node_modules/vite/bin/vite.js', 'build', '--config', 'web/vite.config.js']);

// 2) 打包 Windows 便携单文件 exe -> release/Workstation.exe
const { build, Platform, Arch } = require('electron-builder');
console.log('\n[build:exe] electron-builder -> release/Workstation.exe');
await build({
  targets: Platform.WINDOWS.createTarget(['portable'], Arch.x64),
  projectDir: root,
});
console.log('\n[build:exe] 完成：release/Workstation.exe');
