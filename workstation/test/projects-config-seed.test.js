import test from 'node:test';
import assert from 'node:assert/strict';
import seedMerge from '../electron/projects-config-seed.cjs';

const { mergeSeedConfig } = seedMerge;

const SEED = {
  defaultNodeVersion: '24.14.1',
  exclude: [],
  overrides: {
    eepro: {
      command: 'python run.py --env dev',
      port: 4568,
      defaultProfile: 'dev',
      profiles: [
        { key: 'dev', label: '测试配置', command: 'python run.py --env dev', port: 4568 },
        { key: 'prod', label: '正式配置', command: 'python run.py --env prod', port: 4568, tone: 'warn' },
      ],
    },
    huni: { port: 9890, command: 'node_modules\\.bin\\uni.cmd' },
  },
  extra: [],
};

test('mergeSeedConfig：没有用户配置时直接拷贝随包默认配置', () => {
  const r = mergeSeedConfig(null, SEED);
  assert.equal(r.changed, true);
  assert.equal(r.config.defaultNodeVersion, '24.14.1');
  assert.equal(r.config.overrides.eepro.profiles.length, 2);
});

test('mergeSeedConfig：已有项目缺 profiles 时补上，且不覆盖用户已改字段', () => {
  const cur = {
    defaultNodeVersion: '24.14.1',
    exclude: [],
    overrides: {
      // 老版本 seed 拷过来的 override：用户改过 command/port，但没有 profiles
      eepro: { command: 'python run.py --env dev --custom', port: 9999 },
      mine: { command: 'my-command' },
    },
    extra: [],
  };
  const r = mergeSeedConfig(cur, SEED);
  assert.equal(r.changed, true);
  assert.equal(r.config.overrides.eepro.command, 'python run.py --env dev --custom');
  assert.equal(r.config.overrides.eepro.port, 9999);
  assert.equal(r.config.overrides.eepro.profiles.length, 2);
  assert.equal(r.config.overrides.eepro.defaultProfile, 'dev');
  // 用户自己的 override 保留，随包新增的 huni 也补进来
  assert.equal(r.config.overrides.mine.command, 'my-command');
  assert.equal(r.config.overrides.huni.port, 9890);
});

test('mergeSeedConfig：已有 profiles 不覆盖；缺 defaultNodeVersion 补上', () => {
  const cur = {
    exclude: [],
    overrides: {
      eepro: {
        command: 'python run.py --env dev',
        port: 4568,
        profiles: [{ key: 'dev', label: '我的配置', command: 'python run.py --env dev', port: 4568 }],
        defaultProfile: 'dev',
      },
      huni: { port: 9890, command: 'node_modules\\.bin\\uni.cmd' },
    },
    extra: [],
  };
  const r = mergeSeedConfig(cur, SEED);
  assert.equal(r.changed, true); // 仅补 defaultNodeVersion
  assert.equal(r.config.defaultNodeVersion, '24.14.1');
  assert.equal(r.config.overrides.eepro.profiles.length, 1);
  assert.equal(r.config.overrides.eepro.profiles[0].label, '我的配置');

  const r2 = mergeSeedConfig(r.config, SEED);
  assert.equal(r2.changed, false);
  assert.equal(r2.config.overrides.eepro.profiles.length, 1);
});
