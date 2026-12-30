import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { discoverProjects, createProjectManager, resolveNodeBinDir, isPortListening } from '../server/projects.js';

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function safeRm(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
  } catch {}
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function waitFor(predicate, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      let v = false;
      try {
        v = predicate();
      } catch {}
      if (v) return resolve(v);
      if (Date.now() - start > timeoutMs) return reject(new Error(`timeout waiting for ${label}`));
      setTimeout(tick, 60);
    };
    tick();
  });
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const DUMMY_SERVER = `
const http = require('node:http');
console.log('DUMMY_STARTED');
const srv = http.createServer((req, res) => res.end('ok'));
srv.listen(0, '127.0.0.1', () => console.log('listening on http://localhost:' + srv.address().port));
setInterval(() => {}, 1000);
`;

test('discoverProjects：自动识别 Node / dotnet / 其余标记，支持 exclude / overrides / extra', (t) => {
  const base = mkTmp('ws-proj-');
  t.after(() => safeRm(base));

  // Node 前端：vite --port
  write(
    path.join(base, 'web-a', 'package.json'),
    JSON.stringify({ scripts: { dev: 'vite --port 5180' }, dependencies: { vue: '^3' } })
  );
  // Node pnpm 项目
  write(
    path.join(base, 'web-b', 'package.json'),
    JSON.stringify({ scripts: { dev: 'webpack-dev-server --port 9899' } })
  );
  write(path.join(base, 'web-b', 'pnpm-lock.yaml'), '');
  // Node 后端（无前端依赖）
  write(
    path.join(base, 'node-api', 'package.json'),
    JSON.stringify({ scripts: { start: 'node server.js' } })
  );
  // dotnet Web API + launchSettings 端口
  write(
    path.join(base, 'dot-api', 'Foo.Api', 'Foo.Api.csproj'),
    '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net6.0</TargetFramework></PropertyGroup></Project>'
  );
  write(
    path.join(base, 'dot-api', 'Foo.Api', 'Properties', 'launchSettings.json'),
    JSON.stringify({ profiles: { Foo: { applicationUrl: 'http://localhost:4567' } } })
  );
  // 传统 net45 项目 → 需配置（不生成 dotnet run）
  write(
    path.join(base, 'legacy-web', 'MonitorManager.csproj'),
    '<Project ToolsVersion="15.0"><PropertyGroup><TargetFrameworkVersion>v4.5</TargetFrameworkVersion></PropertyGroup></Project>'
  );
  // go → 需配置
  write(path.join(base, 'go-svc', 'go.mod'), 'module x\n');
  // 无任何标记 → 不列出
  write(path.join(base, 'just-docs', 'readme.txt'), 'hi');
  // projects/ 子目录里的项目
  write(
    path.join(base, 'projects', 'my-app', 'package.json'),
    JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '^5' } })
  );
  // 手工补充的 extra 目录
  fs.mkdirSync(path.join(base, 'extra-proj'), { recursive: true });

  const list = discoverProjects({ baseDir: base });
  const byId = Object.fromEntries(list.map((p) => [p.id, p]));

  assert.ok(!byId['just-docs']);
  assert.equal(byId['web-a'].command, 'npm run dev');
  assert.equal(byId['web-a'].port, 5180);
  assert.equal(byId['web-a'].kind, 'frontend');

  assert.equal(byId['web-b'].command, 'pnpm run dev');
  assert.equal(byId['web-b'].port, 9899);

  assert.equal(byId['node-api'].command, 'npm start');
  assert.equal(byId['node-api'].kind, 'backend');

  assert.equal(byId['dot-api'].command, `dotnet run --project Foo.Api${path.sep}Foo.Api.csproj`);
  assert.equal(byId['dot-api'].port, 4567);
  assert.equal(byId['dot-api'].kind, 'backend');

  assert.equal(byId['legacy-web'].command, null);
  assert.equal(byId['go-svc'].command, null);
  assert.equal(byId['projects/my-app'].command, 'npm run dev');
  assert.equal(byId['projects/my-app'].port, null);

  // exclude / overrides / extra
  const list2 = discoverProjects({
    baseDir: base,
    config: {
      exclude: ['web-b'],
      overrides: { 'web-a': { command: 'set NODE_OPTIONS= && npm run dev', port: 1111 } },
      extra: [{ dir: 'extra-proj', command: 'node x.js', port: 5555, kind: 'backend' }],
    },
  });
  const byId2 = Object.fromEntries(list2.map((p) => [p.id, p]));
  assert.ok(!byId2['web-b']);
  assert.equal(byId2['web-a'].command, 'set NODE_OPTIONS= && npm run dev');
  assert.equal(byId2['web-a'].port, 1111);
  assert.equal(byId2['web-a'].source, 'override');
  assert.equal(byId2['extra-proj'].command, 'node x.js');
  assert.equal(byId2['extra-proj'].port, 5555);
});

test('createProjectManager：启动 → 日志/端口/状态 → 停止 → 重启 → 未配置报错', async (t) => {
  const base = mkTmp('ws-runner-');
  t.after(() => safeRm(base));
  const dir = path.join(base, 'dummy');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'server.js'), DUMMY_SERVER);

  const mgr = createProjectManager({
    baseDir: base,
    roots: [base],
    config: { extra: [{ dir: 'dummy', command: 'node server.js', kind: 'frontend' }] },
  });
  t.after(() => mgr.stopAll());

  const list0 = mgr.list();
  assert.equal(list0.length, 1);
  assert.equal(list0[0].id, 'dummy');
  assert.equal(list0[0].state, 'stopped');

  await mgr.start('dummy');
  await waitFor(
    () => {
      const p = mgr.list()[0];
      return p.state === 'running' && p.portReady && p.port > 0;
    },
    10000,
    'port ready'
  );
  const info = mgr.list()[0];
  assert.equal(info.state, 'running');
  assert.ok(info.pid > 0);
  assert.match(mgr.getLogs('dummy'), /DUMMY_STARTED/);

  // 重复启动被拒绝
  await assert.rejects(() => mgr.start('dummy'), /已在运行/);

  // 停止：状态 stopped + 进程消失
  const pid = info.pid;
  await mgr.stop('dummy');
  await waitFor(() => mgr.list()[0].state === 'stopped', 5000, 'stopped');
  await waitFor(() => !isPidAlive(pid), 6000, 'pid gone');

  // 重启
  await mgr.start('dummy');
  await waitFor(() => {
    const p = mgr.list()[0];
    return p.state === 'running' && p.portReady && p.pid > 0;
  }, 10000, 'running again');
  const pid2 = mgr.list()[0].pid;
  assert.ok(pid2 > 0);
  await mgr.restart('dummy');
  await waitFor(() => {
    const p = mgr.list()[0];
    return p.state === 'running' && p.portReady && p.pid > 0 && p.pid !== pid2;
  }, 10000, 'restarted with new pid');
  await mgr.stop('dummy');

  // 未识别启动命令 → 报错
  const mgr2 = createProjectManager({
    baseDir: base,
    roots: [base],
    config: { extra: [{ dir: 'dummy', command: null }] },
  });
  await assert.rejects(() => mgr2.start('dummy'), /未识别启动命令/);
  await assert.rejects(() => mgr.start('no-such'), /项目不存在/);
});

test('discoverProjects：识别 scripts/start*.bat 启动脚本与同名 stop 脚本', (t) => {
  const base = mkTmp('ws-script-');
  t.after(() => safeRm(base));
  write(path.join(base, 'svc-a', 'go.mod'), 'module a\n');
  write(path.join(base, 'svc-a', 'scripts', 'start-all.bat'), '@echo off\r\nexit /b 0\r\n');
  write(path.join(base, 'svc-a', 'scripts', 'stop-all.bat'), '@echo off\r\nexit /b 0\r\n');
  write(path.join(base, 'svc-b', 'dev.py'), 'print(1)\n');
  write(path.join(base, 'svc-b', 'scripts', 'start-ee.bat'), '@echo off\r\nexit /b 0\r\n');

  const list = discoverProjects({ baseDir: base, roots: [base] });
  const a = list.find((p) => p.id === 'svc-a');
  assert.equal(a.command, `scripts${path.sep}start-all.bat`);
  assert.equal(a.stopCommand, `scripts${path.sep}stop-all.bat`);
  assert.match(a.marker, /script$/);
  const b = list.find((p) => p.id === 'svc-b');
  assert.equal(b.command, `scripts${path.sep}start-ee.bat`);
  assert.equal(b.stopCommand, undefined);
});

test('createProjectManager：多命令计划（构建阻塞 + 常驻服务 + whenMissing 跳过 + 失败中止）', async (t) => {
  const base = mkTmp('ws-plan-');
  t.after(() => safeRm(base));
  const dir = path.join(base, 'svc');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'build.js'),
    "require('fs').writeFileSync('built.txt', process.env.PLAN_FLAG || ''); console.log('BUILD_DONE=' + process.env.PLAN_FLAG);"
  );
  fs.writeFileSync(path.join(dir, 'server.js'), DUMMY_SERVER);
  fs.writeFileSync(path.join(dir, 'ticker.js'), "console.log('TICKER_STARTED'); setInterval(() => {}, 1000);");
  fs.mkdirSync(path.join(dir, 'web', 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'web', 'install.js'), "console.log('INSTALL_RAN');");
  fs.writeFileSync(path.join(dir, 'fail.js'), 'process.exit(4)');

  const mgr = createProjectManager({
    baseDir: base,
    roots: [base],
    config: {
      overrides: {
        svc: {
          env: { PLAN_FLAG: 'ok' },
          commands: [
            { name: 'build', command: 'node build.js', once: true },
            { name: 'install-web', command: 'node install.js', cwd: 'web', whenMissing: 'node_modules' },
            { name: 'api', command: 'node server.js' },
            { name: 'ticker', command: 'node ticker.js' },
          ],
        },
      },
      extra: [],
    },
  });
  t.after(() => mgr.stopAll());
  const item = mgr.list()[0];
  assert.equal(item.commands.length, 4);
  assert.equal(item.commands[0].once, true);

  await mgr.start('svc');
  await waitFor(() => mgr.getLogs('svc').includes('BUILD_DONE=ok'), 8000, 'build log');
  await waitFor(() => mgr.getLogs('svc').includes('DUMMY_STARTED'), 8000, 'server log');
  await waitFor(() => mgr.getLogs('svc').includes('TICKER_STARTED'), 8000, 'ticker log');
  assert.ok(!mgr.getLogs('svc').includes('INSTALL_RAN'), 'whenMissing 已存在时应跳过');
  assert.match(mgr.getLogs('svc'), /\[api\]/);
  await waitFor(() => mgr.list()[0].portReady && mgr.list()[0].port > 0, 8000, 'port ready');
  assert.equal(mgr.list()[0].state, 'running');

  const port = mgr.list()[0].port;
  await mgr.stop('svc');
  assert.equal(mgr.list()[0].state, 'stopped');
  let closed = false;
  for (let i = 0; i < 40 && !closed; i++) {
    await new Promise((r) => setTimeout(r, 150));
    try {
      await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(400) });
    } catch {
      closed = true;
    }
  }
  assert.equal(closed, true, '停止后端口应关闭');

  // 构建步骤失败 → 中止，后续常驻步骤不执行
  const mgr2 = createProjectManager({
    baseDir: base,
    roots: [base],
    config: {
      overrides: {
        svc: {
          commands: [
            { name: 'build', command: 'node build.js', once: true },
            { name: 'bad', command: 'node fail.js', once: true },
            { name: 'api', command: 'node server.js' },
          ],
        },
      },
      extra: [],
    },
  });
  await mgr2.start('svc');
  await waitFor(() => mgr2.list()[0].state === 'exited', 8000, 'plan failed exited');
  assert.equal(mgr2.list()[0].exitCode, 4);
  assert.match(mgr2.getLogs('svc'), /失败退出（code 4）/);
  assert.ok(!mgr2.getLogs('svc').includes('DUMMY_STARTED'));
});

test('createProjectManager：启动脚本（bat 自己退出）仍算运行中，停止时跑 stop 脚本', async (t) => {
  const base = mkTmp('ws-script-run-');
  t.after(() => safeRm(base));
  const dir = path.join(base, 'svc');
  write(path.join(dir, 'go.mod'), 'module x\n');
  write(path.join(dir, 'scripts', 'start-all.bat'), '@echo off\r\necho SCRIPT_STARTED\r\nexit /b 0\r\n');
  write(
    path.join(dir, 'scripts', 'stop-all.bat'),
    '@echo off\r\necho stopped > "%~dp0stopped.txt"\r\nexit /b 0\r\n'
  );
  const mgr = createProjectManager({ baseDir: base, roots: [base] });
  t.after(() => mgr.stopAll());
  assert.equal(mgr.list()[0].command, `scripts${path.sep}start-all.bat`);

  await mgr.start('svc');
  await waitFor(() => mgr.getLogs('svc').includes('SCRIPT_STARTED'), 8000, 'script output');
  await waitFor(() => mgr.list()[0].state === 'running' && mgr.list()[0].pid === null, 8000, 'detached running');

  await mgr.stop('svc');
  assert.equal(mgr.list()[0].state, 'stopped');
  assert.ok(fs.existsSync(path.join(dir, 'scripts', 'stopped.txt')));
});

test('createProjectManager：进程自行退出 → state=exited + exitCode', async (t) => {
  const base = mkTmp('ws-runner-exit-');
  t.after(() => safeRm(base));
  const dir = path.join(base, 'dummy');
  fs.mkdirSync(dir, { recursive: true });

  const mgr = createProjectManager({
    baseDir: base,
    roots: [base],
    config: { extra: [{ dir: 'dummy', command: 'node -e "process.exit(3)"' }] },
  });
  t.after(() => mgr.stopAll());

  await mgr.start('dummy');
  await waitFor(() => mgr.list()[0].state === 'exited', 8000, 'exited state');
  assert.equal(mgr.list()[0].state, 'exited');
  assert.equal(mgr.list()[0].exitCode, 3);
});

test('createProjectManager：nodeVersion 把对应版本 bin 目录前置到 PATH；版本不存在时报错', async (t) => {
  const base = mkTmp('ws-nodever-');
  const nvmHome = mkTmp('ws-nvm-');
  t.after(() => {
    safeRm(base);
    safeRm(nvmHome);
  });
  const binDir = path.join(nvmHome, 'installs', 'v14.16.1');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'node'), ''); // 仅供 resolveNodeBinDir 存在性检查
  fs.writeFileSync(path.join(binDir, 'node.cmd'), '@echo off\r\necho PATH0=%~dp0\r\n'); // PATH 里优先命中的假 node

  assert.equal(resolveNodeBinDir('14.16.1', nvmHome), binDir);
  assert.equal(resolveNodeBinDir('v14.16.1', nvmHome), binDir);
  assert.equal(resolveNodeBinDir('99.0.0', nvmHome), null);

  const dummy = path.join(base, 'dummy');
  fs.mkdirSync(dummy, { recursive: true });

  const mgr = createProjectManager({
    baseDir: base,
    roots: [base],
    nvmHome,
    config: { extra: [{ dir: 'dummy', command: 'node env.js', nodeVersion: '14.16.1' }] },
  });
  t.after(() => mgr.stopAll());
  assert.equal(mgr.list()[0].nodeVersion, '14.16.1');

  await mgr.start('dummy');
  await waitFor(() => mgr.getLogs('dummy').includes('PATH0='), 8000, 'log output');
  assert.ok(mgr.getLogs('dummy').includes(`PATH0=${binDir}`), mgr.getLogs('dummy'));
  await waitFor(() => mgr.list()[0].state === 'exited', 6000, 'exited');

  const mgr2 = createProjectManager({
    baseDir: base,
    roots: [base],
    nvmHome,
    config: { extra: [{ dir: 'dummy', command: 'node env.js', nodeVersion: '99.0.0' }] },
  });
  await assert.rejects(() => mgr2.start('dummy'), /找不到 Node 99\.0\.0/);
});

test('preflight：环境检查（命令不存在 / 端口被占用）与 defaultNodeVersion 默认 Node 生效', async (t) => {
  const base = mkTmp('ws-pre-');
  const nvmHome = mkTmp('ws-pre-nvm-');
  t.after(() => {
    safeRm(base);
    safeRm(nvmHome);
  });
  const binDir = path.join(nvmHome, 'installs', 'v24.14.1');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'node'), '');
  fs.writeFileSync(path.join(binDir, 'node.cmd'), '@echo off\r\necho PATH0=%~dp0\r\n');
  const dummy = path.join(base, 'dummy');
  fs.mkdirSync(dummy, { recursive: true });

  // 命令不存在 → 拦下并写日志
  const mgr1 = createProjectManager({
    baseDir: base,
    roots: [base],
    config: { extra: [{ dir: 'dummy', command: 'definitely-no-such-cmd-xyz --flag' }] },
  });
  await assert.rejects(() => mgr1.start('dummy'), /环境检查失败：找不到命令 definitely-no-such-cmd-xyz/);
  assert.match(mgr1.getLogs('dummy'), /环境检查失败/);
  assert.equal(mgr1.list()[0].state, 'stopped');

  // 端口被占用
  const srv = net.createServer();
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  const busyPort = srv.address().port;
  const mgr2 = createProjectManager({
    baseDir: base,
    roots: [base],
    nvmHome,
    config: {
      defaultNodeVersion: '24.14.1',
      extra: [{ dir: 'dummy', command: 'node env.js', port: busyPort }],
    },
  });
  await assert.rejects(
    () => mgr2.start('dummy'),
    new RegExp(`环境检查失败：端口 ${busyPort} 已被占用`)
  );
  await new Promise((res) => srv.close(res));

  // 未单独写 nodeVersion 时用 defaultNodeVersion（如 24.14.1）
  const mgr3 = createProjectManager({
    baseDir: base,
    roots: [base],
    nvmHome,
    config: { defaultNodeVersion: '24.14.1', extra: [{ dir: 'dummy', command: 'node env.js' }] },
  });
  t.after(() => mgr3.stopAll());
  await mgr3.start('dummy');
  await waitFor(() => mgr3.getLogs('dummy').includes('PATH0='), 8000, 'log');
  assert.ok(mgr3.getLogs('dummy').includes(`PATH0=${binDir}`), mgr3.getLogs('dummy'));
});

test('createProjectManager：override 的 env 会传给子进程（如 SIS_START_MIN=1 最小化启动）', async (t) => {
  const base = mkTmp('ws-env-');
  t.after(() => safeRm(base));
  const dir = path.join(base, 'dummy');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'env.js'), "console.log('SISMIN=' + process.env.SIS_START_MIN)");

  const mgr = createProjectManager({
    baseDir: base,
    roots: [base],
    config: {
      overrides: { dummy: { command: 'node env.js', env: { SIS_START_MIN: '1' } } },
      extra: [],
    },
  });
  t.after(() => mgr.stopAll());
  assert.equal(mgr.list()[0].env.SIS_START_MIN, '1');
  await mgr.start('dummy');
  await waitFor(() => mgr.getLogs('dummy').includes('SISMIN='), 8000, 'env log');
  assert.ok(mgr.getLogs('dummy').includes('SISMIN=1'), mgr.getLogs('dummy'));
});

test('discoverProjects：归一化项目配置文件档位 profiles（数组 / 对象映射）与 defaultProfile', (t) => {
  const base = mkTmp('ws-profiles-');
  t.after(() => safeRm(base));
  write(path.join(base, 'eepro', 'run.py'), 'print(1)\n');
  write(path.join(base, 'svc', 'dev.py'), 'print(2)\n');

  const list = discoverProjects({
    baseDir: base,
    roots: [base],
    config: {
      overrides: {
        eepro: {
          command: 'python run.py --env dev',
          port: 4568,
          defaultProfile: 'dev',
          profiles: [
            {
              key: 'dev',
              label: '测试配置',
              shortLabel: '测试',
              description: 'config.dev.json · 测试连接',
              command: 'python run.py --env dev',
              port: 4568,
            },
            {
              key: 'prod',
              label: '正式配置',
              shortLabel: '正式',
              description: 'config.prod.json · 正式连接',
              command: 'python run.py --env prod',
              port: 4568,
              env: { APP_ENV: 'prod' },
              tone: 'warn',
            },
          ],
        },
        svc: {
          // 对象映射写法 + default:true 选默认档
          defaultProfile: 'not-exist',
          profiles: {
            local: { label: '本地', command: 'python dev.py --local', port: 1111 },
            prod: { label: '正式', command: 'python dev.py --prod', port: 2222, default: true },
          },
        },
      },
    },
  });
  const byId = Object.fromEntries(list.map((p) => [p.id, p]));

  assert.equal(byId.eepro.defaultProfile, 'dev');
  assert.equal(byId.eepro.profiles.length, 2);
  assert.equal(byId.eepro.profiles[1].key, 'prod');
  assert.equal(byId.eepro.profiles[1].label, '正式配置');
  assert.equal(byId.eepro.profiles[1].port, 4568);
  assert.equal(byId.eepro.profiles[1].tone, 'warn');

  // defaultProfile 指向不存在的 key 时退回 default:true 的档位（再否则第一个）
  assert.equal(byId.svc.defaultProfile, 'prod');
  assert.equal(byId.svc.profiles[0].key, 'local');
  assert.equal(byId.svc.profiles[0].port, 1111);
  assert.equal(byId.svc.profiles[1].command, 'python dev.py --prod');
});

test('createProjectManager：配置文件档位切换（命令/端口/env）、持久化、运行中禁止切换', async (t) => {
  const base = mkTmp('ws-profile-run-');
  t.after(() => safeRm(base));
  const dataDir = mkTmp('ws-profile-data-');
  t.after(() => safeRm(dataDir));
  const dir = path.join(base, 'svc');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'prof.js'),
    `const http = require('node:http');
const tag = process.argv[2] || '';
const port = process.argv[3] ? Number(process.argv[3]) : null;
console.log('ARG=' + tag + ' ENV=' + process.env.APP_PROFILE);
if (port) {
  const srv = http.createServer((req, res) => res.end('ok'));
  srv.listen(port, '127.0.0.1');
}
setInterval(() => {}, 1000);
`
  );
  const tmpSrv = net.createServer();
  await new Promise((res) => tmpSrv.listen(0, '127.0.0.1', res));
  const freePort = tmpSrv.address().port;
  await new Promise((res) => tmpSrv.close(res));

  const profileFile = path.join(dataDir, 'project-profiles.json');
  const config = {
    overrides: {
      svc: {
        command: 'node prof.js dev',
        defaultProfile: 'dev',
        profiles: [
          {
            key: 'dev',
            label: '测试配置',
            shortLabel: '测试',
            description: 'dev config',
            command: 'node prof.js dev',
            port: 4568,
            env: { APP_PROFILE: 'dev' },
          },
          {
            key: 'prod',
            label: '正式配置',
            shortLabel: '正式',
            description: 'prod config',
            command: `node prof.js prod ${freePort}`,
            port: freePort,
            env: { APP_PROFILE: 'prod' },
            tone: 'warn',
          },
        ],
      },
    },
    extra: [],
  };

  const mgr = createProjectManager({ baseDir: base, roots: [base], config, profileFile });
  t.after(() => mgr.stopAll());
  let p = mgr.list()[0];
  assert.equal(p.profile, 'dev');
  assert.equal(p.command, 'node prof.js dev');
  assert.equal(p.port, 4568);
  assert.equal(p.env.APP_PROFILE, 'dev');
  assert.equal(p.profiles.length, 2);
  assert.equal(p.profiles[1].tone, 'warn');
  assert.equal(p.profiles[0].default, true);

  // 切到 prod：命令 / 端口 / env 同步变化
  mgr.setProfile('svc', 'prod');
  p = mgr.list()[0];
  assert.equal(p.profile, 'prod');
  assert.equal(p.command, `node prof.js prod ${freePort}`);
  assert.equal(p.port, freePort);
  assert.equal(p.env.APP_PROFILE, 'prod');
  assert.equal(JSON.parse(fs.readFileSync(profileFile, 'utf8')).svc, 'prod');

  // 选择持久化：重建 manager（模拟重启）仍是 prod
  const mgrReload = createProjectManager({ baseDir: base, roots: [base], config, profileFile });
  assert.equal(mgrReload.list()[0].profile, 'prod');
  assert.equal(mgrReload.list()[0].port, freePort);

  // 未知档位报错
  assert.throws(() => mgr.setProfile('svc', 'nope'), /未知配置文件：nope/);
  assert.throws(() => mgr.setProfile('no-such', 'prod'), /项目不存在/);

  // 启动走选中的 prod 档
  await mgr.start('svc');
  await waitFor(() => mgr.getLogs('svc').includes('ARG=prod ENV=prod'), 8000, 'prod log');
  await waitFor(() => mgr.list()[0].portReady && mgr.list()[0].state === 'running', 8000, 'prod port ready');

  // 运行中禁止切换
  assert.throws(() => mgr.setProfile('svc', 'dev'), /运行中/);
  await mgr.stop('svc');
  await waitFor(() => mgr.list()[0].state === 'stopped', 6000, 'stopped');

  // 停止后可切回 dev，端口回到 4568（不残留上次运行的端口）
  mgr.setProfile('svc', 'dev');
  p = mgr.list()[0];
  assert.equal(p.profile, 'dev');
  assert.equal(p.command, 'node prof.js dev');
  assert.equal(p.port, 4568);

  // reloadRoots 后选择保留
  mgr.setProfile('svc', 'prod');
  mgr.reloadRoots({ baseDir: base, roots: [base] });
  assert.equal(mgr.list()[0].profile, 'prod');
  assert.equal(mgr.list()[0].command, `node prof.js prod ${freePort}`);

  // 没有任何 profiles 的项目切档报错
  const mgrPlain = createProjectManager({
    baseDir: base,
    roots: [base],
    config: { extra: [{ dir: 'svc', command: 'node prof.js' }] },
  });
  assert.throws(() => mgrPlain.setProfile('svc', 'prod'), /没有可切换的配置文件/);
});

async function freePort() {
  const srv = net.createServer();
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  const port = srv.address().port;
  await new Promise((res) => srv.close(res));
  return port;
}

test('createProjectManager：显式配置的端口不被日志嗅探覆盖（多命令计划里其它服务先打印了端口）', async (t) => {
  const base = mkTmp('ws-port-pin-');
  t.after(() => safeRm(base));
  const dir = path.join(base, 'svc');
  fs.mkdirSync(dir, { recursive: true });
  const noisePort = await freePort();
  const cfgPort = await freePort();
  assert.notEqual(noisePort, cfgPort);

  // 先打印一个「别的服务」的 host:port（模拟 conversation :8094），随后才在配置端口起 UI
  fs.writeFileSync(
    path.join(dir, 'noise.js'),
    `console.log('conversation http://127.0.0.1:${noisePort}'); setInterval(() => {}, 1000);`
  );
  fs.writeFileSync(
    path.join(dir, 'ui.js'),
    `const http = require('node:http');
setTimeout(() => {
  const s = http.createServer((q, r) => r.end('ok'));
  s.listen(${cfgPort}, '127.0.0.1');
}, 200);
setInterval(() => {}, 1000);`
  );

  const mgr = createProjectManager({
    baseDir: base,
    roots: [base],
    config: {
      overrides: {
        svc: {
          port: cfgPort,
          commands: [
            { name: 'conversation', command: 'node noise.js' },
            { name: 'ui-pmc', command: 'node ui.js' },
          ],
        },
      },
      extra: [],
    },
  });
  t.after(() => mgr.stopAll());

  await mgr.start('svc');
  await waitFor(() => mgr.getLogs('svc').includes(`127.0.0.1:${noisePort}`), 8000, 'noise log');
  await waitFor(() => mgr.list()[0].portReady, 8000, 'configured port ready');
  assert.equal(mgr.list()[0].port, cfgPort);
  assert.equal(mgr.list()[0].state, 'running');
});

test('projects.config.json：FortooSIS-EE 的 UI 走 corepack pnpm（裸 pnpm 在当前 Node 24 下不可用）且端口指向 PMC 5174', () => {
  const cfg = JSON.parse(fs.readFileSync(new URL('../projects.config.json', import.meta.url), 'utf8'));
  const ov = cfg.overrides['FortooSIS-EE'];
  assert.ok(ov);
  assert.equal(ov.port, 5174);
  const commands = (ov.commands || []).map((s) => String(s.command || '').trim());
  assert.ok(commands.includes('corepack pnpm dev'), commands.join(' | '));
  assert.ok(commands.includes('corepack pnpm install'), commands.join(' | '));
  assert.ok(!commands.some((c) => /^pnpm\b/.test(c)), `不应直接调用裸 pnpm：${commands.join(' | ')}`);
});

test('projects.config.json：fortoosis-ee-pro 测试/正式配置端口都与项目配置一致（都是 4568，不再写死 8000）', () => {
  const cfg = JSON.parse(fs.readFileSync(new URL('../projects.config.json', import.meta.url), 'utf8'));
  const ov = cfg.overrides['fortoosis-ee-pro'];
  assert.ok(ov);
  const byKey = Object.fromEntries((ov.profiles || []).map((p) => [p.key, p]));
  assert.equal(byKey.dev?.command, 'python run.py --env dev');
  assert.equal(byKey.dev?.port, 4568);
  assert.equal(byKey.prod?.command, 'python run.py --env prod');
  assert.equal(byKey.prod?.port, 4568);
  assert.equal(byKey.prod?.port, byKey.dev?.port);
});

/* ---------- 只监听 IPv6 回环（::1）的项目：Vite 6 / Node ≥17 的 localhost 就绑在 [::1] ---------- */

/** 拿一个只监听 ::1 的空闲端口（本机没有 IPv6 回环时返回 null） */
async function freePortV6() {
  const srv = net.createServer();
  try {
    await new Promise((res, rej) => {
      srv.once('error', rej);
      srv.listen(0, '::1', res);
    });
  } catch {
    return null;
  }
  const port = srv.address().port;
  await new Promise((res) => srv.close(res));
  return port;
}

test('isPortListening：只监听 IPv6 回环（::1）的端口也算在用（blog 的 Vite dev :5179 就是这样）', async (t) => {
  const srv = net.createServer();
  try {
    await new Promise((res, rej) => {
      srv.once('error', rej);
      srv.listen(0, '::1', res);
    });
  } catch {
    t.skip('本机没有 IPv6 回环（::1），跳过');
    return;
  }
  t.after(() => new Promise((res) => srv.close(res)));
  const port = srv.address().port;
  // 只监听 ::1：探 127.0.0.1 是连不上的（修复前就把它当成「端口没起来」）
  assert.equal(await isPortListening(port, 350), true);
  // 没监听的端口仍然是 false
  const deadPort = await freePortV6();
  assert.equal(await isPortListening(deadPort, 350), false);
});

test('createProjectManager：项目只监听 IPv6 回环（::1）时端口仍能就绪（不再一直标黄「启动中…」）', async (t) => {
  const base = mkTmp('ws-v6-');
  t.after(() => safeRm(base));
  const dir = path.join(base, 'vite-app');
  fs.mkdirSync(dir, { recursive: true });
  const v6Port = await freePortV6();
  if (!v6Port) {
    t.skip('本机没有 IPv6 回环（::1），跳过');
    return;
  }
  // 模仿 Vite 6 默认行为：只绑 host `::1`，配置端口写死（sniffPort 不参与，只能靠 probePort）
  fs.writeFileSync(
    path.join(dir, 'server.js'),
    `const http = require('node:http');
const srv = http.createServer((q, r) => r.end('ok'));
srv.listen(${v6Port}, '::1', () => console.log('V6_READY'));
setInterval(() => {}, 1000);`
  );

  const mgr = createProjectManager({
    baseDir: base,
    roots: [base],
    config: { extra: [{ dir: 'vite-app', command: 'node server.js', port: v6Port, kind: 'frontend' }] },
  });
  t.after(() => mgr.stopAll());

  await mgr.start('vite-app');
  await waitFor(() => mgr.getLogs('vite-app').includes('V6_READY'), 8000, 'v6 server started');
  await waitFor(() => mgr.list()[0].portReady, 8000, 'ipv6 port ready');
  assert.equal(mgr.list()[0].state, 'running');
  assert.equal(mgr.list()[0].port, v6Port);
  await mgr.stop('vite-app');
});

test('createProjectManager：端口被 IPv6 回环（::1）上的服务占用时预检能拦住', async (t) => {
  const base = mkTmp('ws-v6-busy-');
  t.after(() => safeRm(base));
  write(path.join(base, 'dummy', 'server.js'), 'setInterval(() => {}, 1000);');
  const srv = net.createServer();
  try {
    await new Promise((res, rej) => {
      srv.once('error', rej);
      srv.listen(0, '::1', res);
    });
  } catch {
    t.skip('本机没有 IPv6 回环（::1），跳过');
    return;
  }
  t.after(() => new Promise((res) => srv.close(res)));
  const busyPort = srv.address().port;

  const mgr = createProjectManager({
    baseDir: base,
    roots: [base],
    config: { extra: [{ dir: 'dummy', command: 'node server.js', port: busyPort }] },
  });
  t.after(() => mgr.stopAll());
  await assert.rejects(() => mgr.start('dummy'), new RegExp(`环境检查失败：端口 ${busyPort} 已被占用`));
  assert.equal(mgr.list()[0].state, 'stopped');
});
