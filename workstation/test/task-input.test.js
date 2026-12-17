import test from 'node:test';
import assert from 'node:assert/strict';
import { splitRequirements, parseRequirementItem } from '../web/src/task-input.js';

test('splitRequirements：空行分隔多条（每条可多行）', () => {
  assert.deepEqual(splitRequirements(''), []);
  assert.deepEqual(splitRequirements('   \n\n  '), []);
  assert.deepEqual(splitRequirements('修登录页'), ['修登录页']);
  assert.deepEqual(splitRequirements('修登录页\n\n加导出按钮'), ['修登录页', '加导出按钮']);
  assert.deepEqual(splitRequirements('改造登录页：\n1. 背景换蓝色\n2. 按钮圆角加大\n\n加导出按钮'), [
    '改造登录页：\n1. 背景换蓝色\n2. 按钮圆角加大',
    '加导出按钮',
  ]);
  assert.deepEqual(splitRequirements('修 A\r\n\r\n修 B'), ['修 A', '修 B']);
});

test('splitRequirements：无空行时仅纯列表按行拆，其余整段算一条', () => {
  // 编号列表（每行都是列表项）→ 一行一条
  assert.deepEqual(splitRequirements('1. 修 A\n2. 修 B'), ['1. 修 A', '2. 修 B']);
  assert.deepEqual(splitRequirements('- 修 A\n- 修 B\n- 加 C'), ['- 修 A', '- 修 B', '- 加 C']);
  assert.deepEqual(splitRequirements('① 修 A\n② 修 B'), ['① 修 A', '② 修 B']);
  assert.deepEqual(splitRequirements('（1）修 A\n（2）修 B'), ['（1）修 A', '（2）修 B']);

  // 标题 + 编号列表（不是每行都带标记）→ 整段算一条，不会被误拆
  assert.deepEqual(splitRequirements('改造登录页：\n1. 背景换蓝色\n2. 按钮圆角加大'), [
    '改造登录页：\n1. 背景换蓝色\n2. 按钮圆角加大',
  ]);

  // 普通多行（无空行、无列表标记）→ 整段算一条
  assert.deepEqual(splitRequirements('修复领料单同步 num 算错的问题\n顺便把日志补上'), [
    '修复领料单同步 num 算错的问题\n顺便把日志补上',
  ]);
});

test('parseRequirementItem：@项目名 前缀覆盖目标目录', () => {
  const projects = [
    { id: 'FortooSIS-EE', name: 'FortooSIS-EE', rel: 'FortooSIS-EE', dir: 'D:\\Codes\\FortooSIS-EE' },
    { id: 'projects/workstation', name: 'workstation', rel: 'projects\\workstation', dir: 'D:\\Codes\\projects\\workstation' },
  ];
  const fallback = 'D:\\Codes';

  const a = parseRequirementItem('@FortooSIS-EE 修复手写订单同步', projects, fallback);
  assert.equal(a.text, '修复手写订单同步');
  assert.equal(a.cwd, 'D:\\Codes\\FortooSIS-EE');
  assert.equal(a.projectName, 'FortooSIS-EE');

  // 用目录名 / id 也能命中（大小写不敏感）
  const b = parseRequirementItem('@workstation 给需求调度页面加个空态', projects, fallback);
  assert.equal(b.text, '给需求调度页面加个空态');
  assert.equal(b.cwd, 'D:\\Codes\\projects\\workstation');

  // 未命中项目 → 原样保留，用批次默认目录
  const d = parseRequirementItem('@不存在的项目 修一下', projects, fallback);
  assert.equal(d.text, '@不存在的项目 修一下');
  assert.equal(d.cwd, fallback);

  // 没有前缀 / 只有 @ 无正文
  const e = parseRequirementItem('修一下导出', projects, fallback);
  assert.equal(e.text, '修一下导出');
  assert.equal(e.cwd, fallback);
  assert.equal(parseRequirementItem('@workstation', projects, fallback).text, '@workstation');
});
