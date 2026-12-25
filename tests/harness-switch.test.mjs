import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';
import { stubPrimitives } from './primitives.mjs';
import { chromium, expect } from '@playwright/test';
import { Session } from './sessions.mjs';
import { createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { Context, Service } from '@deepseek-ai/cordis';
import Typert from '@deepseek-ai/dsh-typert-registry';
import { HarnessService, inject } from '../dist/dsh.js';
import { Bindings } from '../dist/bindings.js';
import { DshRunner } from '../dist/dsh-runner.js';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
const inspectReady = (harness, extra = {}) => ({
  status: 'ready',
  capabilities: { configuration: { selectModel: true, selectThinkingOption: true, selectPermissionMode: true, permissionModeScope: 'live' }, history: { fork: true, forkAcrossCwd: false, rollbackLastTurn: true } },
  catalog: {
    models: [{ ref: { id: `${harness}-m1` }, label: `${harness} M1` }],
    thinkingOptions: [{ id: 'medium', label: 'Medium' }],
    defaultModel: { id: `${harness}-m1` },
    defaultThinkingOptionId: 'medium',
  },
  permissionModes: harness === 'codex'
    ? { modes: [{ id: 'read-only', label: 'Ask' }, { id: 'agent', label: 'Auto' }, { id: 'agent-full-access', label: 'Full', dangerous: true }], defaultModeId: 'agent' }
    : harness === 'pi' ? { modes: [{ id: 'default', label: 'Full', dangerous: true }, { id: 'auto-read', label: 'Auto read' }, { id: 'ask', label: 'Ask' }], defaultModeId: 'default' }
    : harness === 'antigravity'
      ? { modes: [{ id: 'default', label: 'Default' }, { id: 'accept-edits', label: 'Accept edits' }, { id: 'auto', label: 'Auto' }, { id: 'plan', label: 'Plan' }, { id: 'bypassPermissions', label: 'Full', dangerous: true }], defaultModeId: 'default' }
      : { modes: [{ id: 'plan', label: 'Plan' }, { id: 'default', label: 'Manual' }, { id: 'acceptEdits', label: 'Accept edits' }, { id: 'auto', label: 'Auto' }, { id: 'bypassPermissions', label: 'Full', dangerous: true }], defaultModeId: 'auto' },
  ...extra,
});

async function createServiceFixture({
  adapters,
  metadata = {},
  defaultHarness = 'last',
  providers = [{ id: 'deepseek-official', name: 'DeepSeek' }],
  defaultModelSelection = { provider: 'deepseek-official', model: 'deepseek-chat' },
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'harness-switch-'));
  const ctx = new Context();
  const agents = new Map();
  let forkSeq = 0;

  const makeAgent = (id, { events = [], inheritedEventCount = 0, cwd = root, currentModel, headerOverrides = {} } = {}) => {
    const modelHistory = [];
    let activeModel = currentModel;
    let workingDir = cwd;
    const session = {
      id,
      header: { cwd, ...headerOverrides },
      inheritedEventCount,
      _requestHeader: undefined,
      snapshotEvents: () => events,
      requestHeader: () => session._requestHeader,
      append(type, data) {
        const event = { seq: events.length, type, data };
        events.push(event);
        if (type === 'request/header') session._requestHeader = data.header;
        return event;
      },
      _setWorkingDirectory(next) { workingDir = next; },
      _getWorkingDirectory() { return workingDir; },
    };
    const agent = {
      id,
      ctx,
      status: 'idle',
      inbox: { nextTurn: [], nextStep: [] },
      session,
      model: {
        current: () => activeModel,
        select: next => { activeModel = { ...next }; modelHistory.push(next); },
        history: modelHistory,
      },
      async whenIdle() {},
      followup(message) { this.inbox.nextTurn.push(message); },
      cancel() {},
    };
    agents.set(id, agent);
    return agent;
  };

  class Commands extends Service {
    constructor(c) { super(c, 'sessionController'); }
    async resolveAgent(id) {
      const agent = agents.get(id);
      return agent ? { agent } : { error: new Error(`missing ${id}`) };
    }
    async prompt() { return { accepted: true }; }
    async fork({ sessionId, atSeq }) {
      const source = agents.get(sessionId).session.snapshotEvents();
      const cut = atSeq ?? source.length - 1;
      const childId = `branch-${++forkSeq}`;
      makeAgent(childId, { events: source.slice(0, cut + 1).map(event => structuredClone(event)), inheritedEventCount: cut + 1 });
      return { sessionId: childId };
    }
    async selectModel() { return {}; }
    updateQueue() {}
  }

  class WorkingDirectoryService extends Service {
    constructor(c) { super(c, 'workingDirectory'); }
    get(session) { return session._getWorkingDirectory(); }
    async set(_agent, next) { _agent.session._setWorkingDirectory(next); return next; }
  }

  await ctx.plugin(Typert);
  await ctx.plugin(Commands);
  await ctx.plugin(WorkingDirectoryService);
  ctx.provide('agents', { get: id => agents.get(id) });
  ctx.provide('sessions', { async flush() {} });
  ctx.provide('userQuestions', {});
  ctx.provide('attachments', { admitPromptContent: async content => content });
  ctx.provide('fileUploads', { resolve: () => undefined });
  ctx.provide('sessionProjections', { stateOf: () => undefined });
  ctx.provide('llm', { listProviders: () => providers });
  ctx.provide('agentDefaultModel', { currentSelection: () => defaultModelSelection });
  ctx.provide('workspaceRegistry', { list: () => [{ id: 'ws-other', title: 'Other', path: join(root, 'other'), sessionIds: [] }] });

  const defaultAdapters = adapters ?? {
    codex: { isInstalled: () => true, inspect: async () => inspectReady('codex'), async open() { return { ok: true, value: { async close() {} } }; }, async close() {} },
    'claude-code': { isInstalled: () => true, inspect: async () => inspectReady('claude-code'), async open() { return { ok: true, value: { async close() {} } }; }, async close() {} },
    antigravity: { isInstalled: () => true, inspect: async () => inspectReady('antigravity'), async open() { return { ok: true, value: { async close() {} } }; }, async close() {} },
    ducx: { isInstalled: () => true, inspect: async () => inspectReady('codex'), async open() { return { ok: true, value: { async close() {} } }; }, async close() {} },
  };
  const mergedMeta = { ducx: { label: '百度 Codex', kind: 'codex' }, ...metadata };
  // Tests set a Harness's Settings config by mutating `configs`.
  const configs = {};
  const settings = () => ({ harnessConfigs: configs, defaultHarness, idleCloseSeconds: 60, catalogCacheSeconds: 60, recoveryCheckSeconds: 30, branchContextChars: 60_000, quotaCacheSeconds: 60, pluginCacheSeconds: 30, toolOutputChars: 64_000, requestTimeoutSeconds: 60, sessionLoadTimeoutSeconds: 120, progressFeedback: true, progressFeedbackText: '', acpStderr: false, codexCommand: 'codex', customHarnesses: [] });

  let service;
  await ctx.plugin({
    inject,
    apply(scope) {
      service = new HarnessService(scope, root, defaultAdapters, settings, mergedMeta);
    },
  });

  return {
    root,
    ctx,
    h: service,
    agents,
    configs,
    makeAgent,
    async close() {
      await ctx.fiber.dispose();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('普通已开始会话支持全方向切换 Harness（含 Antigravity 与自定义 Harness），关闭旧进程、同步 cwd/关联项目，权限按目标 Harness 的设置而非映射', async () => {
  const f = await createServiceFixture();
  try {
    const repo = join(f.root, 'repo');
    await mkdir(repo, { recursive: true });
    git(repo, 'init');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    await writeFile(join(repo, 'a.txt'), 'v1');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-m', 'init');

    const switchedCwd = join(f.root, 'switched-cwd');
    await mkdir(switchedCwd, { recursive: true });
    const extraDir = join(f.root, 'extra');
    await mkdir(extraDir, { recursive: true });

    const events = [
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '第一轮问题' }], source: { kind: 'user', rpcId: 'r1' } } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '第一轮回答' }] } } },
      { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ];
    const agent = f.makeAgent('s1', { events, cwd: switchedCwd });
    await f.h.bindings.write({
      version: 1,
      sessionId: 's1',
      harness: 'codex',
      cwd: repo,
      locked: true,
      permission: 'agent',
      usage: { contextUsedTokens: 500, totalTokens: 800 },
      nativeRef: { harnessId: 'codex', nativeSessionId: 'codex-native-1', formatVersion: 1 },
      turns: [{ turn: 1, key: 't1', checkpoint: { before: { repo, commit: 'a'.repeat(40) }, after: { repo, commit: 'b'.repeat(40) } } }],
      linked: ['ws-other'],
      linkedPaths: [extraDir],
    });
    agent.session._setWorkingDirectory(switchedCwd);

    // 确认普通已开始会话 state().locked === false
    const beforeState = await f.h.state({ sessionId: 's1' });
    assert.equal(beforeState.locked, false, '普通已开始会话不应锁定 Harness 选择器');

    let liveClosed = 0;
    f.h.runner.live.set('s1', {
      session: { harnessId: 'codex', hasBackgroundTasks: () => false, close: async () => { liveClosed++; } },
      cwd: repo,
      revision: 0,
      usage: null,
      queue: [],
      ended: false,
      wake: () => {},
      activeAt: Date.now(),
    });
    f.h.runner.retainedSubagents.set('s1', [{ id: 'sub-1' }]);

    // 1. Codex (agent) -> Claude Code (初始默认 auto，保留 cwd / linked / linkedPaths，清空 usage / nativeRef / turns)
    const toClaude = await f.h.select({ sessionId: 's1', harness: 'claude-code' });
    assert.equal(liveClosed, 1);
    assert.equal(f.h.runner.live.has('s1'), false);
    assert.equal(f.h.runner.retainedSubagents.has('s1'), false);
    assert.equal(toClaude.harness, 'claude-code');
    assert.equal(toClaude.locked, false);
    assert.equal(toClaude.permission, 'auto', '未设置时使用 Claude Code 的初始默认');
    assert.deepEqual(toClaude.linked, ['ws-other']);
    assert.deepEqual(toClaude.linkedPaths, [extraDir]);
    assert.deepEqual(toClaude.editableTurns, []);
    assert.deepEqual(toClaude.rewindableTurns, []);
    const claudeBinding = await f.h.bindings.read('s1');
    assert.equal(claudeBinding.cwd, switchedCwd, '切换后应同步工作目录服务当前的 cwd');
    assert.equal(claudeBinding.usage, undefined);
    assert.equal(claudeBinding.nativeRef, undefined);
    assert.equal(claudeBinding.turns, undefined);
    assert.equal(claudeBinding.carry?.reason, 'switch');
    assert.equal(claudeBinding.carry?.throughSeq, 4);
    assert.equal(events.at(-1).data.source.summary, 'Harness 已切换');

    // 2. Claude Code (auto) -> Antigravity：使用它的初始默认 auto
    const toAgyFromAuto = await f.h.select({ sessionId: 's1', harness: 'antigravity' });
    assert.equal(toAgyFromAuto.harness, 'antigravity');
    assert.equal(toAgyFromAuto.permission, 'auto');

    // 3. Claude Code (plan) -> 自定义 Codex ducx：不会命中最初 codex 的 stashed，plan 不带过去，使用底座的初始默认 agent
    await f.h.select({ sessionId: 's1', harness: 'claude-code' });
    await f.h.selectPermission({ sessionId: 's1', permission: 'plan' });
    const toDucxAsk = await f.h.select({ sessionId: 's1', harness: 'ducx' });
    assert.equal(toDucxAsk.harness, 'ducx');
    assert.equal(toDucxAsk.permission, 'agent', '来源的权限不映射到目标');

    // 4. ducx (agent-full-access) -> Antigravity -> claude-code：完全访问不带过去，各自按设置（此处为初始默认）
    await f.h.selectPermission({ sessionId: 's1', permission: 'agent-full-access' });
    const toAgyFull = await f.h.select({ sessionId: 's1', harness: 'antigravity' });
    assert.equal(toAgyFull.permission, 'auto');
    f.configs['claude-code'] = { permission: 'bypassPermissions' };
    const toClaudeFull = await f.h.select({ sessionId: 's1', harness: 'claude-code' });
    assert.equal(toClaudeFull.permission, 'bypassPermissions', '设置中的权限即使更宽也照用');
  } finally {
    await f.close();
  }
});

test('误切改回原 Harness 在未发消息前无损恢复原生会话与轮次状态，一旦发新消息则旧快照失效', async () => {
  const f = await createServiceFixture();
  try {
    const events = [
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '帮我看下代码' }], source: { kind: 'user', rpcId: 'r1' } } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '已查看' }] } } },
      { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ];
    const agent = f.makeAgent('s-revert', { events });
    await f.h.bindings.write({
      version: 1,
      sessionId: 's-revert',
      harness: 'codex',
      cwd: f.root,
      locked: true,
      model: { id: 'codex-m1' },
      thinking: 'medium',
      permission: 'agent-full-access',
      beforePlan: 'agent',
      configs: { collaboration_mode: 'default' },
      usage: { contextUsedTokens: 1200, contextWindowTokens: 10_000, totalTokens: 1500 },
      nativeRef: { harnessId: 'codex', nativeSessionId: 'codex-keep', formatVersion: 1 },
      turns: [{ turn: 1, key: 'turn-key-1' }],
    });

    // 误切到 Claude Code
    await f.h.select({ sessionId: 's-revert', harness: 'claude-code' });
    // 再误切到 DSH 原生（仍未在 Claude Code 或 DSH 发过消息，Codex 的快照依然不能丢！）
    await f.h.select({ sessionId: 's-revert', harness: 'dsh' });
    // 改回 Codex -> 应无损还原
    const restored = await f.h.select({ sessionId: 's-revert', harness: 'codex' });
    assert.equal(restored.harness, 'codex');
    assert.equal(restored.model, 'codex-m1');
    assert.equal(restored.thinking, 'medium');
    assert.equal(restored.permission, 'agent-full-access');
    assert.deepEqual(restored.editableTurns, [1]);
    const restoredBinding = await f.h.bindings.read('s-revert');
    assert.equal(restoredBinding.nativeRef?.nativeSessionId, 'codex-keep');
    assert.deepEqual(restoredBinding.turns, [{ turn: 1, key: 'turn-key-1' }]);
    assert.equal(restoredBinding.beforePlan, 'agent');
    assert.deepEqual(restoredBinding.configs, { collaboration_mode: 'default' });
    assert.equal(restoredBinding.usage?.contextUsedTokens, 1200);
    assert.match(events.at(-1).data.content[0].text, /保留原原生上下文/);

    // 再次切到 DSH 原生，并在 DSH 原生发起第 2 轮对话，使 Codex 旧快照失效
    await f.h.select({ sessionId: 's-revert', harness: 'dsh' });
    events.push(
      { seq: events.length, type: 'turn/start', data: { turn: 2 } },
      { seq: events.length + 1, type: 'user/message', data: { content: [{ type: 'text', text: 'DSH 原生追问' }], source: { kind: 'user', rpcId: 'r2' } } },
      { seq: events.length + 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'DSH 原生回复' }] } } },
      { seq: events.length + 3, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
    );

    const freshCodex = await f.h.select({ sessionId: 's-revert', harness: 'codex' });
    assert.deepEqual(freshCodex.editableTurns, []);
    const freshBinding = await f.h.bindings.read('s-revert');
    assert.equal(freshBinding.nativeRef, undefined, '中间已有新对话后不应恢复旧原生会话');
    assert.equal(freshBinding.carry?.reason, 'switch');
    assert.equal(freshBinding.carry?.throughSeq, events.length - 1);
    assert.doesNotMatch(events.at(-1).data.content[0].text, /保留原原生上下文/);
  } finally {
    await f.close();
  }
});

test('DshRunner 仅携带有效切换前记录、忽略切换提示且发新轮次后清理 stashed，切回 DSH 原生自动修复外部模型路由', async () => {
  const f = await createServiceFixture();
  try {
    const events = [
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '先查一下登录逻辑' }], source: { kind: 'user', rpcId: 'r1' } } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '已经定位到 auth.ts' }] } } },
      { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ];
    // 模拟外部 Harness 问题曾经写入过非宿主 provider 的 request/header
    const invalidModel = { provider: 'claude-code', model: 'sonnet' };
    const agent = f.makeAgent('s-runner', { events, currentModel: invalidModel });
    await f.h.bindings.write({
      version: 1,
      sessionId: 's-runner',
      harness: 'claude-code',
      cwd: f.root,
      locked: true,
      nativeRef: { harnessId: 'claude-code', nativeSessionId: 'claude-1', formatVersion: 1 },
      turns: [{ turn: 1, key: 'k1' }],
    });

    // 1. 外部切回 DSH 原生：修复无效模型路由、持久化 nativeSelection、写入提示
    const toDsh = await f.h.select({ sessionId: 's-runner', harness: 'dsh' });
    assert.equal(toDsh.harness, 'dsh');
    assert.equal(toDsh.locked, false);
    assert.deepEqual(agent.model.current(), { provider: 'deepseek-official', model: 'deepseek-chat' });
    assert.equal(await f.h.bindings.isNative('s-runner'), true);
    // 即使 defaultHarness 为 codex，重新 state() 也不会被改写回 codex
    assert.equal((await f.h.state({ sessionId: 's-runner' })).harness, 'dsh');

    // 2. DSH 原生切回 Codex：用 DshRunner 验证传递给 adapter.open 的 instructions
    const opened = [];
    const bindings = f.h.bindings;
    const runner = new DshRunner(f.ctx, bindings, {
      codex: {
        async open(input) {
          opened.push(input);
          return {
            ok: true,
            value: {
              harnessId: 'codex',
              initialUsage: null,
              initialState: { nativeRef: { harnessId: 'codex', nativeSessionId: 'codex-new', formatVersion: 1 } },
              outputs: (async function* () {
                yield { kind: 'event', event: { type: 'turn.started', turnId: 'dsh:s-runner:2', nativeTurnRef: { harnessId: 'codex', nativeSessionId: 'codex-new', nativeTurnKey: 'tk-2', formatVersion: 1 } } };
                yield { kind: 'event', event: { type: 'turn.completed', turnId: 'dsh:s-runner:2', nativeTurnRef: { harnessId: 'codex', nativeSessionId: 'codex-new', nativeTurnKey: 'tk-2', formatVersion: 1 }, outcome: { status: 'succeeded' } } };
              })(),
              async execute() { return { ok: true, value: { turnId: 'dsh:s-runner:2' } }; },
              async close() {},
            },
          };
        },
      },
    });
    await f.h.select({ sessionId: 's-runner', harness: 'codex' });
    const switchedBinding = await bindings.read('s-runner');
    assert.ok(switchedBinding.stashed, '切换后应保留原 Claude 会话的 stashed 快照');

    await runner.run({
      agent,
      messages: [{ role: 'user', source: { kind: 'user', rpcId: 'r2' }, content: [{ type: 'text', text: '继续重构' }] }],
      turn: 2,
      step: 1,
      signal: new AbortController().signal,
    }, switchedBinding);

    assert.equal(opened.length, 1);
    assert.equal(opened[0].kind, 'create');
    assert.match(opened[0].instructions, /\[切换 Harness 前的对话记录，由宿主提供\]/);
    assert.match(opened[0].instructions, /先查一下登录逻辑/);
    assert.match(opened[0].instructions, /已经定位到 auth\.ts/);
    assert.doesNotMatch(opened[0].instructions, /Harness 已切换/);
    assert.equal((await bindings.read('s-runner')).stashed, undefined, '新轮次提交后应清除 stashed');
  } finally {
    await f.close();
  }
});

test('/clear 后切换不复活已清理的对话；/clear 后新聊再切换仅携带清理后的内容', async () => {
  const f = await createServiceFixture();
  try {
    const events = [
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '被清理的旧秘密' }], source: { kind: 'user', rpcId: 'r1' } } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '旧回复' }] } } },
      { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ];
    const agent = f.makeAgent('s-clear', { events });
    await f.h.bindings.write({
      version: 1,
      sessionId: 's-clear',
      harness: 'claude-code',
      cwd: f.root,
      locked: true,
      nativeRef: { harnessId: 'claude-code', nativeSessionId: 'old-claude', formatVersion: 1 },
      turns: [{ turn: 1, key: 'k1' }],
    });

    // 通过命令服务触发 /clear
    const clearCtx = new Context();
    await clearCtx.plugin(Typert);
    await clearCtx.plugin(class extends Service {
      constructor(c) { super(c, 'sessionController'); }
      async resolveAgent() { return { agent }; }
      async prompt() {} async fork() {} async selectModel() {} updateQueue() {}
    });
    await clearCtx.plugin(class extends Service {
      constructor(c) { super(c, 'commands'); }
      list() { return [{ name: 'clear', description: 'clear' }]; }
      async execute() { return { commandId: 'c1', result: { kind: 'success' } }; }
    });
    clearCtx.provide('agents', { get: () => agent });
    clearCtx.provide('sessions', { async flush() {} });
    clearCtx.provide('userQuestions', {});
    clearCtx.provide('attachments', {});
    clearCtx.provide('fileUploads', {});
    const root2 = await mkdtemp(join(tmpdir(), 'harness-switch-clear-'));
    try {
      await clearCtx.plugin({
        inject,
        apply(scope) {
          new HarnessService(scope, root2, {
            codex: { isInstalled: () => true, inspect: async () => inspectReady('codex'), async close() {} },
            'claude-code': { isInstalled: () => true, inspect: async () => inspectReady('claude-code'), async close() {} },
          });
        },
      });
      await clearCtx.harness.bindings.write({
        version: 1, sessionId: 's-clear', harness: 'claude-code', cwd: root2, locked: true,
        nativeRef: { harnessId: 'claude-code', nativeSessionId: 'old-claude', formatVersion: 1 }, turns: [{ turn: 1, key: 'k1' }],
      });
      await clearCtx.commands.execute(agent, '/clear', [], new AbortController().signal);
      const afterClear = await clearCtx.harness.bindings.read('s-clear');
      assert.equal(afterClear.clearedThroughSeq, 4);

      // /clear 后立即切换：不携带已清理内容
      await clearCtx.harness.select({ sessionId: 's-clear', harness: 'codex' });
      const switchedEmpty = await clearCtx.harness.bindings.read('s-clear');
      assert.equal(switchedEmpty.carry, undefined, '/clear 后立即切换不得携带历史记录');
      assert.match(events.at(-1).data.content[0].text, /空白上下文/);

      // /clear 后新聊一轮再切换：只携带清理边界之后的新内容
      events.push(
        { seq: events.length, type: 'turn/start', data: { turn: 2 } },
        { seq: events.length + 1, type: 'user/message', data: { content: [{ type: 'text', text: '清理后的新话题' }], source: { kind: 'user', rpcId: 'r2' } } },
        { seq: events.length + 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '新话题回复' }] } } },
        { seq: events.length + 3, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
      );
      await clearCtx.harness.select({ sessionId: 's-clear', harness: 'claude-code' });
      const switchedAfterNew = await clearCtx.harness.bindings.read('s-clear');
      assert.equal(switchedAfterNew.carry?.fromSeq, 4);
      const { branchTranscript } = await import('../dist/branch-context.js');
      const carriedText = branchTranscript(events, switchedAfterNew.carry.throughSeq, 60_000, switchedAfterNew.carry);
      assert.match(carriedText, /清理后的新话题/);
      assert.doesNotMatch(carriedText, /被清理的旧秘密/);
    } finally {
      await clearCtx.fiber.dispose();
      await rm(root2, { recursive: true, force: true });
    }
  } finally {
    await f.close();
  }
});

test('刚切换尚未发消息的会话可直接创建分支并正确继承上下文', async () => {
  const f = await createServiceFixture();
  try {
    const events = [
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '原对话问题' }], source: { kind: 'user', rpcId: 'r1' } } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '原对话回答' }] } } },
      { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ];
    f.makeAgent('s-fork', { events });
    await f.h.bindings.write({
      version: 1, sessionId: 's-fork', harness: 'codex', cwd: f.root, locked: true,
      nativeRef: { harnessId: 'codex', nativeSessionId: 'codex-1', formatVersion: 1 }, turns: [{ turn: 1, key: 'k1' }],
    });
    await f.h.select({ sessionId: 's-fork', harness: 'claude-code' });

    // 不传 atSeq 分叉（整段分支）和传 atSeq 分叉都必须成功，且不携带源会话的 stashed
    const childFull = await f.ctx.sessionController.fork({ sessionId: 's-fork' });
    const fullBinding = await f.h.bindings.read(childFull.sessionId);
    assert.equal(fullBinding.harness, 'claude-code');
    assert.equal(fullBinding.locked, false);
    assert.equal(fullBinding.stashed, undefined);
    assert.equal(fullBinding.carry?.throughSeq, 4);

    const childEarly = await f.ctx.sessionController.fork({ sessionId: 's-fork', atSeq: 2 });
    const earlyBinding = await f.h.bindings.read(childEarly.sessionId);
    assert.equal(earlyBinding.carry?.throughSeq, 3);
  } finally {
    await f.close();
  }
});

test('新会话的权限通知不阻止切换 Harness，仍保留通知且不把会话视为已经开始', async () => {
  const f = await createServiceFixture();
  try {
    const agent = f.makeAgent('permission-notice', { events: [] });
    const notice = createUserMessage({ source: { kind: 'user-approval' }, content: [{ type: 'text', text: '权限已更新' }] });
    agent.inbox.nextStep.push(notice);
    const state = await f.h.select({ sessionId: agent.id, harness: 'codex' });
    assert.equal(state.harness, 'codex');
    assert.equal(state.locked, false);
    assert.deepEqual(agent.inbox.nextStep, [notice]);
    assert.equal(agent.session.snapshotEvents().some(event => event.type === 'user/message'), false, '空白会话不应附加已经开始会话的切换通知');
    // The notice waits for the first prompt, so picking the new Harness's model, effort and permission is not blocked by it.
    assert.equal((await f.h.selectModel({ sessionId: agent.id, model: 'codex-m1' })).model, 'codex-m1');
    assert.equal((await f.h.selectThinking({ sessionId: agent.id, thinking: 'medium' })).thinking, 'medium');
    assert.equal((await f.h.selectPermission({ sessionId: agent.id, permission: 'read-only' })).permission, 'read-only');
    assert.deepEqual(agent.inbox.nextStep, [notice]);

    agent.status = 'running';
    await assert.rejects(f.h.select({ sessionId: agent.id, harness: 'antigravity' }), /请先等待/);
    agent.status = 'idle';
    agent.inbox.nextStep.push(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '真实请求' }] }));
    await assert.rejects(f.h.select({ sessionId: agent.id, harness: 'antigravity' }), /请先等待/);
    agent.inbox.nextStep.length = 0;
    agent.inbox.nextTurn.push(notice);
    await assert.rejects(f.h.select({ sessionId: agent.id, harness: 'antigravity' }), /请先等待/);
  } finally { await f.close(); }
});

test('安全拦截边界：运行中、排队中、待确认、待恢复文件、后台任务、未安装及受控/委派/讨论会话均拒绝切换且无副作用', async () => {
  const f = await createServiceFixture({
    adapters: {
      codex: { isInstalled: () => true, inspect: async () => inspectReady('codex'), async close() {} },
      'claude-code': { isInstalled: () => false, inspect: async () => inspectReady('claude-code'), async close() {} },
      antigravity: { isInstalled: () => true, inspect: async () => inspectReady('antigravity'), async close() {} },
    },
  });
  try {
    const baseEvents = [
      { seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: 'hello' }], source: { kind: 'user', rpcId: 'r0' } } },
    ];
    const makeBound = async (id, extraBinding = {}, extraAgent = {}) => {
      const agent = f.makeAgent(id, { events: baseEvents.map(e => structuredClone(e)) });
      Object.assign(agent, extraAgent);
      await f.h.bindings.write({ version: 1, sessionId: id, harness: 'codex', cwd: f.root, locked: true, ...extraBinding });
      return agent;
    };

    await makeBound('running', {}, { status: 'running' });
    await assert.rejects(f.h.select({ sessionId: 'running', harness: 'antigravity' }), /请先等待/);

    await makeBound('queued', {}, { inbox: { nextTurn: [{ id: 'q1' }], nextStep: [] } });
    await assert.rejects(f.h.select({ sessionId: 'queued', harness: 'antigravity' }), /请先等待/);

    await makeBound('pending', { pending: 'dsh:pending:1' });
    await assert.rejects(f.h.select({ sessionId: 'pending', harness: 'antigravity' }), /未确认|请先等待/);

    await makeBound('rewind', {
      fileRewind: { token: 't', keep: 0, fromSeq: 0, target: null, applied: false, plan: { repo: f.root, current: 'a', merged: 'b', paths: [], conflicts: [] } },
    });
    await assert.rejects(f.h.select({ sessionId: 'rewind', harness: 'antigravity' }), /恢复/);

    let closedBg = 0;
    const bgEvents = baseEvents.map(e => structuredClone(e));
    const bgAgent = f.makeAgent('bg', { events: bgEvents });
    await f.h.bindings.write({ version: 1, sessionId: 'bg', harness: 'codex', cwd: f.root, locked: true });
    f.h.runner.live.set('bg', { session: { harnessId: 'codex', hasBackgroundTasks: () => true, close: async () => { closedBg++; } } });
    await assert.rejects(f.h.select({ sessionId: 'bg', harness: 'antigravity' }), /后台任务/);
    assert.equal(closedBg, 0);
    assert.equal(bgAgent.session.snapshotEvents().length, 1);

    await makeBound('uninstalled');
    await assert.rejects(f.h.select({ sessionId: 'uninstalled', harness: 'claude-code' }), /未安装/);
    await assert.rejects(f.h.select({ sessionId: 'uninstalled', harness: 'removed-custom' }), /未配置或已移除/);

    await makeBound('delegated', { delegation: { parentSessionId: 'p', requestHash: 'h' } });
    assert.equal((await f.h.state({ sessionId: 'delegated' })).locked, true);
    await assert.rejects(f.h.select({ sessionId: 'delegated', harness: 'antigravity' }), /委派/);

    await makeBound('discussion', { delegation: { parentSessionId: 'p', requestHash: 'h2', discussion: true } });
    assert.equal((await f.h.state({ sessionId: 'discussion' })).locked, true);
    await assert.rejects(f.h.select({ sessionId: 'discussion', harness: 'antigravity' }), /只读会话/);

    await makeBound('managed', { managedBy: 'superagent' });
    assert.equal((await f.h.state({ sessionId: 'managed' })).locked, true);
    await assert.rejects(f.h.select({ sessionId: 'managed', harness: 'antigravity' }), /受控/);
  } finally {
    await f.close();
  }
});

test('前端 UI：普通已开始会话可点击切换 Harness、清空旧目录并立即刷新编辑/回滚按钮；锁定与忙碌态正确禁用并提示', async () => {
  const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
  const nodePaths = [dirname(dirname(require.resolve('react/package.json'))), dirname(dirname(require.resolve('react-dom/package.json')))];
  const bundle = await build({
    stdin: {
      contents: `import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
${await readFile('src/client.tsx', 'utf8')}
window.__HarnessTest = { React, useCallback, useEffect, useState, useSyncExternalStore, createRoot, HarnessSelect, HarnessModel, HarnessPermission, EditableUserMessage, zh, styles };`,
      resolveDir: resolve('src'),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    nodePaths,
    logLevel: 'warning',
    plugins: [stubPrimitives],
  });

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 960, height: 900 } });
    await page.setContent('<style>:root{--dsw-alias-label-primary:#eee;--dsw-alias-label-secondary:#bbb;--dsw-alias-label-tertiary:#888;--dsw-alias-label-dimmed:#555;--dsw-alias-label-caption:#888;--dsw-alias-border-l1:#444;--dsw-alias-border-l2:#333;--dsw-alias-border-l3:#555;--dsw-alias-interactive-bg-hover:#262629;--dsw-specific-menu:#2c2c30;--dsw-specific-bubble:#232327;--dsw-elevation-prominent:0 8px 24px rgba(0,0,0,.45)}body{margin:24px;background:#18181b;color:#eee;font:14px -apple-system,sans-serif}.row{display:flex;align-items:center;gap:12px;padding:12px 16px;border:1px solid #333;border-radius:12px;background:#1f1f24;margin-bottom:16px}.label{width:140px;color:#999;font-size:12px;flex:none}</style><div id="root"></div>');
    await page.addScriptTag({ content: 'window.require = () => ({});\n' + bundle.outputFiles[0].text });
    await page.evaluate(() => {
      const { React, createRoot, useCallback, useEffect, useState } = window.__HarnessTest;
      const { HarnessSelect, HarnessModel, HarnessPermission, EditableUserMessage, zh, styles } = window.__HarnessTest;
      document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
      const t = key => zh[key] ?? key;
      const listeners = new Set();
      const notify = () => { for (const fn of listeners) fn(); };
      const server = {
        harness: 'codex',
        editableTurns: [1],
        rewindableTurns: [1],
        catalogs: {
          codex: {
            models: [{ id: 'gpt-5', label: 'GPT-5', resolved: null, thinkingOptionIds: null }],
            defaultModel: { id: 'gpt-5', label: 'GPT-5', resolved: null },
            thinkingOptions: [], defaultThinkingOptionId: null,
            permissionModes: [{ id: 'agent', label: '自动审批', dangerous: false }], defaultPermissionModeId: 'agent', configOptions: [], error: null,
          },
          'claude-code': {
            models: [{ id: 'sonnet', label: 'Sonnet 4.6', resolved: null, thinkingOptionIds: null }],
            defaultModel: { id: 'sonnet', label: 'Sonnet 4.6', resolved: null },
            thinkingOptions: [], defaultThinkingOptionId: null,
            permissionModes: [{ id: 'auto', label: '自动', dangerous: false }], defaultPermissionModeId: 'auto', configOptions: [], error: null,
          },
        },
        state(id) {
          if (id === 'locked-delegated') return { harness: 'codex', availableHarnesses: ['dsh', 'codex', 'claude-code'], locked: true, model: null, thinking: null, permission: 'agent', configs: {}, linked: [], linkedPaths: [], recoveryRequired: false, rewindRecoveryToken: null, rewindableTurns: [], editableTurns: [], supersededTurns: [] };
          if (id === 'recovery') return { harness: 'codex', availableHarnesses: ['dsh', 'codex', 'claude-code'], locked: false, model: null, thinking: null, permission: 'agent', configs: {}, linked: [], linkedPaths: [], recoveryRequired: true, rewindRecoveryToken: null, rewindableTurns: [], editableTurns: [], supersededTurns: [] };
          return {
            harness: server.harness, availableHarnesses: ['dsh', 'codex', 'claude-code'], locked: false,
            model: server.harness === 'codex' ? 'gpt-5' : 'sonnet', thinking: null,
            permission: server.harness === 'codex' ? 'agent' : 'auto',
            configs: {}, linked: [], linkedPaths: [], recoveryRequired: false, rewindRecoveryToken: null,
            rewindableTurns: server.rewindableTurns, editableTurns: server.editableTurns, supersededTurns: [],
          };
        },
      };
      const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
      const read = async id => server.state(id);
      const select = async (_id, next) => {
        server.harness = next;
        server.editableTurns = next === 'codex' ? [1] : [];
        server.rewindableTurns = next === 'codex' ? [1] : [];
        return server.state('normal');
      };
      const models = async id => {
        const current = server.state(id).harness;
        // 延迟响应，用于观察切换瞬间的旧目录残留问题
        await new Promise(resolveDelay => setTimeout(resolveDelay, 60));
        return server.catalogs[current];
      };
      const useSessions = pick => pick({ byId: { normal: { running: false, blank: false, retainedBy: { mainView: 1 } }, 'locked-delegated': { running: false, blank: false, retainedBy: { mainView: 1 } }, recovery: { running: false, blank: false, retainedBy: { mainView: 1 } } } });
      const idle = async () => null;
      function App() {
        const [, setTick] = useState(0);
        useEffect(() => subscribe(() => setTick(n => n + 1)), []);
        const changed = useCallback(() => notify(), []);
        return React.createElement('div', { style: { paddingTop: 120 } },
          React.createElement('div', { id: 'normal-bar', className: 'row' },
            React.createElement('span', { className: 'label' }, '普通已开始会话'),
            React.createElement(HarnessSelect, { sessionId: 'normal', useSessions, read, select, quota: idle, viewing: idle, modelProvider: () => null, changed, subscribe, secretStatus: idle, answerSecret: idle, recover: idle, confirmRewind: idle, t }),
            React.createElement(HarnessPermission, { sessionId: 'normal', locked: false, useSessions, read, models, selectPermission: async () => server.state('normal'), subscribe, t }),
            React.createElement(HarnessModel, { sessionId: 'normal', locked: false, useSessions, read, models, selectModel: async () => server.state('normal'), selectThinking: async () => server.state('normal'), selectConfig: async () => server.state('normal'), subscribe, t }),
          ),
          React.createElement('div', { id: 'normal-msg', className: 'row' },
            React.createElement('span', { className: 'label' }, '第 1 轮用户消息'),
            React.createElement('div', { style: { flex: 1, background: '#26262c', padding: '10px 14px', borderRadius: 10 } },
              React.createElement(EditableUserMessage, {
                sessionId: 'normal',
                node: { data: { seq: 1, content: [{ type: 'text', text: '第一问：请帮我检查登录接口' }] }, location: { kind: 'turn', turn: { turn: 1 } } },
                useSessions, read, edit: async () => server.state('normal'), previewRewind: idle, confirmRewind: idle, subscribe,
                host: () => () => React.createElement('div', null, '第一问：请帮我检查登录接口'), ht: t,
              }),
            ),
          ),
          React.createElement('div', { id: 'locked-bar', className: 'row' },
            React.createElement('span', { className: 'label' }, '委派/讨论/受控'),
            React.createElement(HarnessSelect, { sessionId: 'locked-delegated', useSessions, read, select, quota: idle, viewing: idle, modelProvider: () => null, changed: () => {}, subscribe, secretStatus: idle, answerSecret: idle, recover: idle, confirmRewind: idle, t }),
          ),
          React.createElement('div', { id: 'recovery-bar', className: 'row' },
            React.createElement('span', { className: 'label' }, '未确认/忙碌拦截'),
            React.createElement(HarnessSelect, { sessionId: 'recovery', useSessions, read, select, quota: idle, viewing: idle, modelProvider: () => null, changed: () => {}, subscribe, secretStatus: idle, answerSecret: idle, recover: idle, confirmRewind: idle, t }),
          ),
        );
      }
      createRoot(document.getElementById('root')).render(React.createElement(App));
    });

    // 初始状态：Codex、GPT-5、编辑入口显示
    await expect(page.locator('#normal-bar button[aria-label="选择 Harness"]')).toHaveText('Codex');
    await expect(page.locator('#normal-bar button[aria-label="选择 Harness 模型"]')).toHaveText('GPT-5');
    await expect(page.locator('#normal-msg button[aria-label="编辑"]')).toBeVisible();

    // 点击切换到 Claude Code：按钮立刻变化，加载期间不残留旧模型 GPT-5，且编辑按钮立即消失
    await page.locator('#normal-bar button[aria-label="选择 Harness"]').click();
    await mkdir('.cache', { recursive: true });
    await page.locator('#root').screenshot({ path: resolve('.cache/harness-switch-ui.png') });
    await page.locator('#normal-bar [role="menuitemradio"]', { hasText: 'Claude Code' }).click();
    await expect(page.locator('#normal-bar button[aria-label="选择 Harness"]')).toHaveText('Claude Code');
    await expect(page.locator('#normal-bar button[aria-label="选择 Harness 模型"]')).not.toHaveText('GPT-5');
    await expect(page.locator('#normal-bar button[aria-label="选择 Harness 模型"]')).toHaveText('Sonnet 4.6');
    await expect(page.locator('#normal-msg button[aria-label="编辑"]')).toHaveCount(0);

    // 误切回 Codex：编辑入口立即恢复
    await page.locator('#normal-bar button[aria-label="选择 Harness"]').click();
    await page.locator('#normal-bar [role="menuitemradio"]', { hasText: 'Codex' }).click();
    await expect(page.locator('#normal-msg button[aria-label="编辑"]')).toBeVisible();

    // 锁定与待确认状态均禁用选择器并展示区分提示
    const lockedBtn = page.locator('#locked-bar button[aria-label="选择 Harness"]');
    await expect(lockedBtn).toBeDisabled();
    assert.match((await lockedBtn.getAttribute('title')) ?? '', /委派|讨论|受控/);

    const recoveryBtn = page.locator('#recovery-bar button[aria-label="选择 Harness"]');
    await expect(recoveryBtn).toBeDisabled();
    assert.match((await recoveryBtn.getAttribute('title')) ?? '', /等待|恢复/);
  } finally {
    await browser.close();
  }
});


test('外部权限缺失时切换保守映射，不继承宿主完全访问权限', async () => {
  const f = await createServiceFixture();
  try {
    f.ctx.provide('shell', { sandboxMode: 'danger-full-access' });
    for (const [target, permission] of [['antigravity', 'auto'], ['claude-code', 'auto'], ['ducx', 'agent']]) {
      f.makeAgent(target);
      await f.h.bindings.write({ version: 1, sessionId: target, harness: 'codex', cwd: f.root, locked: true });
      assert.equal((await f.h.select({ sessionId: target, harness: target })).permission, permission);
    }
  } finally { await f.close(); }
});

test('Antigravity 不提供自动模式时，新绑定和设置中的自动都落到目录给出的默认模式', async () => {
  const adapters = {
    codex: { isInstalled: () => true, inspect: async () => inspectReady('codex'), async close() {} },
    'claude-code': { isInstalled: () => true, inspect: async () => inspectReady('claude-code'), async close() {} },
    antigravity: { isInstalled: () => true, inspect: async () => ({
      ...inspectReady('antigravity'),
      permissionModes: { modes: [{ id: 'default', label: 'Default' }, { id: 'accept-edits', label: 'Accept edits' }, { id: 'plan', label: 'Plan' }], defaultModeId: 'default' },
    }), async close() {} },
  };
  const f = await createServiceFixture({ adapters });
  try {
    f.makeAgent('unset');
    await f.h.bindings.write({ version: 1, sessionId: 'unset', harness: 'codex', cwd: f.root, locked: true });
    assert.equal((await f.h.select({ sessionId: 'unset', harness: 'antigravity' })).permission, 'default');

    f.configs.antigravity = { permission: 'auto' };
    f.makeAgent('configured');
    await f.h.bindings.write({ version: 1, sessionId: 'configured', harness: 'codex', cwd: f.root, locked: true });
    assert.equal((await f.h.select({ sessionId: 'configured', harness: 'antigravity' })).permission, 'default', '设置中的 auto 已不提供时回落到目录默认模式');
  } finally { await f.close(); }
});

test('继承分支 clear 后切换与再次分支均不复活历史，明确选择清理前消息仍可分支', async () => {
  const f = await createServiceFixture();
  try {
    f.makeAgent('cleared-branch', { inheritedEventCount: 2, events: [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '清理前的继承记录' }] } },
      { seq: 1, type: 'turn/end', data: { turn: 1 } },
    ] });
    await f.h.bindings.write({ version: 1, sessionId: 'cleared-branch', harness: 'codex', cwd: f.root, locked: false });
    await f.h.harnessCommand('cleared-branch', 'clear', '/clear', '', [], new AbortController().signal);
    const child = await f.ctx.sessionController.fork({ sessionId: 'cleared-branch' });
    await f.h.select({ sessionId: child.sessionId, harness: 'claude-code' });
    assert.equal((await f.h.bindings.read(child.sessionId)).carry, undefined);
    await f.h.select({ sessionId: 'cleared-branch', harness: 'claude-code' });
    assert.equal((await f.h.bindings.read('cleared-branch')).carry, undefined);
    const early = await f.ctx.sessionController.fork({ sessionId: 'cleared-branch', atSeq: 0 });
    assert.deepEqual((await f.h.bindings.read(early.sessionId)).carry, { throughSeq: 1 });
  } finally { await f.close(); }
});

test('clear 后切回原生的模型历史排除旧对话，保留系统说明与界面记录，冷恢复仍生效', async () => {
  const f = await createServiceFixture();
  try {
    const session = Session.create('native-clear');
    session._getWorkingDirectory = () => f.root;
    const agent = f.makeAgent('native-clear');
    agent.session = session;
    session.append('system/message', { turn: 1, step: 1, message: createSystemMessage('保留系统说明') }, { surfaceOp: 'append' });
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '清理前的旧秘密' }] }), { surfaceOp: 'append' });
    await f.h.bindings.write({ version: 1, sessionId: agent.id, harness: 'codex', cwd: f.root, locked: true });
    await f.h.harnessCommand(agent.id, 'clear', '/clear', '', [], new AbortController().signal);
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '清理后的新问题' }] }), { surfaceOp: 'append' });
    await f.h.select({ sessionId: agent.id, harness: 'dsh' });
    const replacement = session.snapshotEvents().findLast(event => event.type === 'system/message');
    assert.ok(replacement.data.turn > 0 && replacement.data.step > 0, 'v4 系统消息的轮次和步骤必须为正数');
    const text = current => JSON.stringify(current.deriveMessages());
    assert.doesNotMatch(text(session), /旧秘密/);
    assert.match(text(session), /保留系统说明/);
    assert.match(text(session), /清理后的新问题/);
    assert.match(JSON.stringify(session.snapshotEvents()), /旧秘密/, '界面事件必须保留');
    const restored = Session.create(session.id, session.snapshotEvents(), session.header);
    assert.doesNotMatch(text(restored), /旧秘密/);
    assert.match(text(restored), /清理后的新问题/);
    const child = await f.ctx.sessionController.fork({ sessionId: agent.id });
    await f.h.select({ sessionId: child.sessionId, harness: 'claude-code' });
    assert.equal((await f.h.bindings.read(child.sessionId)).carry.fromSeq, 2, '原生分支应保留清理边界');
    const early = Session.create('early', session.snapshotEvents().slice(0, 2), { ...session.header, id: 'early' });
    assert.match(text(early), /旧秘密/, '明确从清理前分支仍能继承当时历史');
  } finally { await f.close(); }
});

test('新的 DSH 原生会话和切到 DSH 原生时按 DSH 的后台配置设置模型、推理强度与权限预设；新会话只设置一次，不可用的项不设置', async () => {
  const f = await createServiceFixture();
  try {
    const current = new Map(), sets = [];
    f.ctx.provide('permissionPresets', { names: ['read-only', 'workspace-write'], defaultPreset: 'workspace-write', resolve: name => ({ sandbox: name }),
      current: session => current.get(session.id) ?? 'workspace-write', set: (session, name) => { sets.push([session.id, name]); current.set(session.id, name); } });
    Object.assign(f.ctx.get('llm'), { listModels: async () => [{ id: 'deepseek-chat', name: 'Chat' }, { id: 'deepseek-reasoner', name: 'Reasoner' }],
      resolveModelInfo: async (_provider, model) => model === 'deepseek-reasoner' ? { reasoning: { efforts: [{ id: 'high', name: 'High' }, { id: 'max', name: 'Max' }] } } : {} });
    const chat = { provider: 'deepseek-official', model: 'deepseek-chat' };
    const reasoner = { provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'max' };
    f.configs.dsh = { model: 'deepseek-official/deepseek-reasoner', thinking: 'max', permission: 'read-only' };

    // A new native session takes the config once; a pick made before its first message survives later reads.
    const fresh = f.makeAgent('fresh-native', { currentModel: chat });
    assert.equal((await f.h.state({ sessionId: 'fresh-native' })).harness, 'dsh');
    assert.deepEqual(fresh.model.current(), reasoner);
    assert.deepEqual(sets, [['fresh-native', 'read-only']]);
    fresh.model.select(chat); current.set('fresh-native', 'workspace-write');
    await f.h.state({ sessionId: 'fresh-native' });
    assert.deepEqual(fresh.model.current(), chat);
    assert.equal(sets.length, 1);

    // Switching an external session to native takes it too.
    const switched = f.makeAgent('to-native', { currentModel: chat });
    await f.h.bindings.write({ version: 1, sessionId: 'to-native', harness: 'codex', cwd: f.root, locked: false, permission: 'agent' });
    assert.equal((await f.h.select({ sessionId: 'to-native', harness: 'dsh' })).harness, 'dsh');
    assert.deepEqual(switched.model.current(), reasoner);
    assert.deepEqual(sets.at(-1), ['to-native', 'read-only']);

    // A started native session is left as it is on reads; a round trip through another Harness lands on the config again,
    // unlike an external Harness switched back to before sending, which gets its own state back.
    const started = f.makeAgent('started-native', { currentModel: chat, events: [{ seq: 0, type: 'user/message', data: { source: { kind: 'user', rpcId: 'r1' }, content: [{ type: 'text', text: 'hi' }] } }] });
    await f.h.state({ sessionId: 'started-native' });
    assert.deepEqual(started.model.current(), chat);
    await f.h.select({ sessionId: 'started-native', harness: 'codex' });
    await f.h.select({ sessionId: 'started-native', harness: 'dsh' });
    assert.deepEqual(started.model.current(), reasoner);
    assert.equal(sets.length, 3);

    // A model or preset the host no longer offers changes nothing.
    f.configs.dsh = { model: 'gone/model', permission: 'gone' };
    const kept = f.makeAgent('kept-native', { currentModel: chat });
    await f.h.state({ sessionId: 'kept-native' });
    assert.deepEqual(kept.model.current(), chat);
    assert.equal(sets.length, 3);
  } finally { await f.close(); }
});

test('切换 Harness 不映射权限：目标按它在设置中的权限启动，否则用初始默认；不可用时回退，目录读取失败仍用设置', async () => {
  let claudeDown = false;
  const adapter = (harness, down = () => false) => ({ isInstalled: () => true, async open() { return { ok: true, value: { async close() {} } }; }, async close() {},
    inspect: async () => down() ? { status: 'unavailable', error: { code: 'unavailable', message: 'timeout', retryable: true } } : inspectReady(harness) });
  const f = await createServiceFixture({
    adapters: { codex: adapter('codex'), 'claude-code': adapter('claude-code', () => claudeDown), antigravity: adapter('antigravity'), ducx: adapter('codex'), ducc: adapter('claude-code'), pi: adapter('pi') },
    metadata: { ducc: { label: '百度 Claude', kind: 'claude-code' } },
  });
  try {
    const switched = async (from, permission, to) => {
      const id = `${from}-${permission}-${to}-${Object.keys(f.configs).join()}`;
      f.makeAgent(id);
      await f.h.bindings.write({ version: 1, sessionId: id, harness: from, cwd: f.root, locked: false, permission });
      return (await f.h.select({ sessionId: id, harness: to })).permission;
    };
    // Nothing set: each target's initial default (a custom Harness takes its base's), whatever the source ran in.
    for (const [from, permission, to, expected] of [
      ['claude-code', 'default', 'ducx', 'agent'],
      ['claude-code', 'bypassPermissions', 'antigravity', 'auto'],
      ['codex', 'agent-full-access', 'claude-code', 'auto'],
      ['codex', 'read-only', 'pi', 'default'],
      ['antigravity', 'plan', 'ducc', 'auto'],
    ]) assert.equal(await switched(from, permission, to), expected, `${from} ${permission} -> ${to}`);

    // Set in Settings: taken, keyed by the target's own id; one the target no longer offers falls back to the initial default.
    f.configs['claude-code'] = { permission: 'plan' };
    f.configs.ducx = { permission: 'gone' };
    assert.equal(await switched('codex', 'agent-full-access', 'claude-code'), 'plan');
    assert.equal(await switched('antigravity', 'default', 'ducc'), 'auto', '自定义 Harness 不读取同底座内置 Harness 的配置');
    assert.equal(await switched('claude-code', 'default', 'ducx'), 'agent');
    claudeDown = true;
    assert.equal(await switched('codex', 'agent', 'claude-code'), 'plan', '目录读取失败仍按设置');
    claudeDown = false;

    // The native sandbox no longer maps across either.
    delete f.configs['claude-code'];
    f.ctx.provide('shell', { sandboxMode: 'read-only' });
    f.makeAgent('native-read-only');
    assert.equal((await f.h.select({ sessionId: 'native-read-only', harness: 'claude-code' })).permission, 'auto');

    // 重启型权限切换关闭 live 进程后，紧接着再次切权限或切模型不应报 ACP session closed
    f.makeAgent('agy-rapid');
    await f.h.select({ sessionId: 'agy-rapid', harness: 'antigravity' });
    let closedSession = false;
    f.h.runner.live.set('agy-rapid', {
      session: {
        harnessId: 'antigravity',
        async execute(cmd) {
          if (closedSession) return { ok: false, error: { code: 'invalidState', message: 'ACP session closed', retryable: false } };
          if (cmd.type === 'permissionMode.select' && cmd.permissionModeId === 'bypassPermissions') closedSession = true;
          return { ok: true, value: { completed: true } };
        },
        async close() { closedSession = true; },
      },
      cwd: f.root, revision: 0, usage: null, queue: [], ended: false, wake: () => {}, activeAt: Date.now(),
    });
    assert.equal((await f.h.selectPermission({ sessionId: 'agy-rapid', permission: 'bypassPermissions' })).permission, 'bypassPermissions');
    assert.equal((await f.h.selectPermission({ sessionId: 'agy-rapid', permission: 'accept-edits' })).permission, 'accept-edits');
    assert.equal(f.h.runner.live.has('agy-rapid'), false);
  } finally { await f.close(); }
});
