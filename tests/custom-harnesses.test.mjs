import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';
import { stubPrimitives } from './primitives.mjs';
import { chromium, expect } from '@playwright/test';
import { Context, Service } from '@deepseek-ai/cordis';
import Typert from '@deepseek-ai/dsh-typert-registry';
import Schema from '@deepseek-ai/schemastery';
import { AcpAdapter } from '../dist/acp-adapter.js';
import { claudeProfile, codexProfile } from '../dist/acp-profiles.js';
import { ClaudeDshModels, dshModelId } from '../dist/claude-dsh-models.js';
import { supportsModelConfig } from '../dist/contracts.js';
import { delegationInstructions } from '../dist/delegation.js';
import { apply as applyHost, Config as PluginConfig, HarnessService, inject } from '../dist/dsh.js';
import { Config, defaultSettings, normalizeCustomHarnesses, settingsOf } from '../dist/settings.js';

async function writeFakeCli(dir, name, body) {
  const file = join(dir, name);
  await writeFile(file, body, 'utf8');
  await chmod(file, 0o755);
  return file;
}

test('customHarnesses 配置校验、JSON 往返与归一化去重正确生效', () => {
  assert.deepEqual(defaultSettings().customHarnesses, []);
  const sample = [
    { id: 'ducx', label: '百度 Codex', kind: 'codex', command: 'ducx', configDir: '~/ducx-home', args: ['--profile', 'work'], env: { DUCX_TOKEN: 'secret' } },
    { id: 'ducc', kind: 'claude-code', command: 'ducc', dshModels: true },
  ];
  const parsed = Config['~standard'].validate({ customHarnesses: sample, defaultHarness: 'ducx' });
  assert.equal(parsed.issues, undefined);
  assert.equal(settingsOf(parsed.value)().defaultHarness, 'ducx');

  const rebuilt = new Schema(JSON.parse(JSON.stringify(Config.toJSON())));
  assert.doesNotThrow(() => rebuilt({ ...defaultSettings(), customHarnesses: sample, defaultHarness: 'ducx' }));

  for (const badId of ['dsh', 'last', 'harness', 'codex', 'claude-code', 'antigravity', 'BadUpper', 'has space', '-dash']) {
    assert.ok(Config['~standard'].validate({ customHarnesses: [{ id: badId, kind: 'codex', command: 'x' }] }).issues?.length, `应拒绝保留或非法 ID: ${badId}`);
  }
  for (const invalid of [
    { customHarnesses: [{ id: 'ducx', kind: 'antigravity', command: 'agy' }] },
    { customHarnesses: [{ id: 'ducx', kind: 'codex', command: '   ' }] },
    { defaultHarness: 'harness' },
  ]) {
    assert.ok(Config['~standard'].validate(invalid).issues?.length, JSON.stringify(invalid));
  }

  const normalized = normalizeCustomHarnesses([
    { id: 'ducx', label: '  ', kind: 'codex', command: ' /opt/ducx ', configDir: '  ', args: [], env: {}, dshModels: true },
    { id: 'ducx', label: 'Duplicate', kind: 'claude-code', command: 'other', dshModels: true },
    { id: 'ducc', label: '百度 Claude', kind: 'claude-code', command: 'ducc' },
  ]);
  assert.deepEqual(normalized, [
    { id: 'ducx', label: 'ducx', kind: 'codex', command: '/opt/ducx', dshModels: true, oneApiQuota: false },
    { id: 'ducc', label: '百度 Claude', kind: 'claude-code', command: 'ducc', dshModels: false, oneApiQuota: false },
  ]);
});

test('自定义 codex Profile 完全隔离全局配置并端到端前置传递 args 且不泄漏内部环境变量', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'custom-codex-'));
  const bin = join(root, 'bin');
  const captureSpawn = join(root, 'spawn-capture.json');
  const captureServer = join(root, 'server-capture.json');
  await mkdir(bin, { recursive: true });
  try {
    const settings = { ...defaultSettings(), codexCommand: '/nonexistent/global-codex', codexConfigDir: '/nonexistent/global-codex-home' };
    const env = { HOME: root, PATH: `${bin}:${dirname(process.execPath)}`, SHELL: '/bin/false' };
    const ducx = codexProfile({
      harnessId: 'ducx',
      command: 'ducx',
      configDir: '~/custom-codex-home',
      args: ['--flag-a', 'val-a'],
      env: { CUSTOM_ENV: 'from-yaml' },
      isolated: true,
      environment: env,
      settings: () => settings,
    });
    assert.equal(ducx.harnessId, 'ducx');
    assert.equal(ducx.kind, 'codex');
    assert.equal(ducx.isInstalled(), false, '未创建可执行文件前应为未安装，不回落到全局 codexCommand');

    await writeFakeCli(bin, 'ducx', `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
const argv = process.argv.slice(2);
const record = { argv, CODEX_HOME: process.env.CODEX_HOME, CUSTOM_ENV: process.env.CUSTOM_ENV, leakedExtra: 'DSH_CODEX_EXTRA_ARGS' in process.env };
if (process.env.CAPTURE_TARGET === 'server') writeFileSync(${JSON.stringify(captureServer)}, JSON.stringify(record));
else writeFileSync(${JSON.stringify(captureSpawn)}, JSON.stringify(record));
createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ id: msg.id, result: { userAgent: 'fake-ducx' } }) + '\\n');
  else if (msg.method === 'plugin/installed') process.stdout.write(JSON.stringify({ id: msg.id, result: { marketplaces: [] } }) + '\\n');
  else if (msg.id !== undefined) process.stdout.write(JSON.stringify({ id: msg.id, result: {} }) + '\\n');
});
`);
    assert.equal(ducx.isInstalled(), true);

    const spawned = ducx.spawn({ ...env, CAPTURE_TARGET: 'spawn' }, 'HOST');
    assert.equal(spawned.env.CODEX_PATH, 'ducx');
    assert.equal(spawned.env.CODEX_HOME, join(root, 'custom-codex-home'));
    assert.equal(spawned.env.CUSTOM_ENV, 'from-yaml');
    assert.equal(spawned.env.DSH_CODEX_EXTRA_ARGS, JSON.stringify(['--flag-a', 'val-a']));

    // 通过打包后的 dist/codex-acp.mjs 验证 args 前置在 app-server 之前且删除了 DSH_CODEX_EXTRA_ARGS
    const child = spawn(spawned.command, spawned.args, { cwd: root, env: spawned.env, stdio: ['pipe', 'pipe', 'pipe'] });
    try {
      const lines = createInterface({ input: child.stdout });
      const firstReply = new Promise((resolveReply, rejectReply) => {
        const timer = setTimeout(() => rejectReply(new Error('codex-acp initialize timeout')), 5_000);
        lines.on('line', line => {
          const msg = JSON.parse(line);
          if (msg.id === 1) { clearTimeout(timer); resolveReply(msg); }
        });
        child.once('exit', code => { clearTimeout(timer); rejectReply(new Error(`codex-acp exited early: ${code}`)); });
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } })}\n`);
      await firstReply;
    } finally {
      child.kill();
    }
    const recordedSpawn = JSON.parse(await readFile(captureSpawn, 'utf8'));
    assert.deepEqual(recordedSpawn.argv, ['--flag-a', 'val-a', 'app-server']);
    assert.equal(recordedSpawn.CODEX_HOME, join(root, 'custom-codex-home'));
    assert.equal(recordedSpawn.CUSTOM_ENV, 'from-yaml');
    assert.equal(recordedSpawn.leakedExtra, false, 'DSH_CODEX_EXTRA_ARGS 不得泄漏到子进程');

    // 验证 withCodexServer (listPlugins) 同样前置传递 args 与自定义环境变量
    const profileForServer = codexProfile({
      harnessId: 'ducx', command: 'ducx', configDir: '~/custom-codex-home', args: ['--flag-a', 'val-a'],
      env: { CUSTOM_ENV: 'from-yaml', CAPTURE_TARGET: 'server' }, isolated: true, environment: env, settings: () => settings,
    });
    assert.deepEqual(await profileForServer.listPlugins(root), []);
    const recordedServer = JSON.parse(await readFile(captureServer, 'utf8'));
    assert.deepEqual(recordedServer.argv, ['--flag-a', 'val-a', 'app-server']);
    assert.equal(recordedServer.CUSTOM_ENV, 'from-yaml');
    assert.equal(recordedServer.CODEX_HOME, join(root, 'custom-codex-home'));

    // 自定义 codex 开启 dshModels 时接入 DSH 模型并屏蔽 fast-mode
    const dshModels = new ClaudeDshModels({
      listProviders: () => [{ id: 'p', name: 'P' }],
      listModels: async () => [{ id: 'm', name: 'M' }],
      resolveModelInfo: async (provider, id) => ({ provider, id, name: 'M' }),
      async *stream() {},
    });
    try {
      const ducxWithDsh = codexProfile({ harnessId: 'ducx', command: 'ducx', isolated: true, environment: env, settings: () => settings, dshModels });
      const catalog = await ducxWithDsh.modelCatalog();
      const dshId = dshModelId('p', 'm');
      assert.equal(catalog.models[0].ref.id, dshId);
      assert.equal(supportsModelConfig('ducx', dshId, 'fast-mode', 'codex'), false);
      assert.equal(supportsModelConfig('ducx', dshId, 'collaboration_mode', 'codex'), true);
      assert.equal(supportsModelConfig('ducx', 'gpt-5', 'fast-mode', 'codex'), true);
    } finally {
      await dshModels.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('自定义 claude-code Profile 隔离全局配置、支持 reclaude 探测、端到端前置传递 args 且按需开关 dshModels', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'custom-claude-'));
  const bin = join(root, 'bin');
  const localBin = join(root, '.local', 'bin');
  const capturePath = join(root, 'claude-capture.json');
  const inspectorCapture = join(root, 'inspector-capture.json');
  await mkdir(bin, { recursive: true });
  await mkdir(localBin, { recursive: true });
  try {
    const globalBin = await writeFakeCli(bin, 'claude', '#!/bin/sh\nexit 0\n');
    const settings = { ...defaultSettings(), claudeCommand: globalBin, claudeConfigDir: '/nonexistent/global-claude' };
    const env = { HOME: root, PATH: `${bin}:${dirname(process.execPath)}`, SHELL: '/bin/false' };

    const missingCustom = claudeProfile({
      harnessId: 'ducc', command: 'ducc', isolated: true, environment: env, settings: () => settings,
    });
    assert.equal(missingCustom.isInstalled(), false, '自定义 claude 命令不存在时绝不回落到全局 claude');

    // 1. 显式指向 reclaude 且无 configDir 时触发 status --json 探测
    const dataDir = join(root, '.rec-data');
    await writeFakeCli(localBin, 'reclaude', `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
if (process.argv[2] === 'status' && process.argv[3] === '--json') {
  process.stdout.write(JSON.stringify({ global: { data_dir: ${JSON.stringify(dataDir)} }, claude: { current: { device_id: 'dev-9' } } }));
  process.exit(0);
}
writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ argv: process.argv.slice(2), CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }));
process.exit(0);
`);
    const recProfile = claudeProfile({ harnessId: 'reclaude', command: 'reclaude', isolated: true, environment: env, settings: () => settings });
    assert.equal(recProfile.isInstalled(), true);
    assert.equal(recProfile.spawn(env).env.CLAUDE_CONFIG_DIR, join(dataDir, 'claude', 'accounts', 'dev-9', 'config'));

    // 显式 configDir 优先于 reclaude 探测
    const recOverride = claudeProfile({ harnessId: 'reclaude', command: 'reclaude', configDir: '~/explicit-rec', isolated: true, environment: env, settings: () => settings });
    assert.equal(recOverride.spawn(env).env.CLAUDE_CONFIG_DIR, join(root, 'explicit-rec'));

    // 2. 自定义 ducc：前置 args 不泄漏 DSH_CLAUDE_EXTRA_ARGS，通过 dist/claude-agent-acp.mjs 与 ClaudeInspector 双路径验证
    await writeFakeCli(bin, 'ducc', `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
if (process.argv[2] === 'auth' && process.argv[3] === 'status') {
  process.stdout.write(JSON.stringify({ loggedIn: true }));
  process.exit(0);
}
const out = process.env.INSPECTOR_RUN ? ${JSON.stringify(inspectorCapture)} : ${JSON.stringify(capturePath)};
writeFileSync(out, JSON.stringify({ argv: process.argv.slice(2), CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, DUCC_ENV: process.env.DUCC_ENV, leakedExtra: 'DSH_CLAUDE_EXTRA_ARGS' in process.env }));
process.exit(1);
`);
    const ducc = claudeProfile({
      harnessId: 'ducc', command: 'ducc', configDir: '~/ducc-home', args: ['--custom-arg', 'abc'],
      env: { DUCC_ENV: 'ok' }, isolated: true, environment: env, settings: () => settings,
    });
    assert.equal(ducc.kind, 'claude-code');
    assert.equal(ducc.isInstalled(), true);
    assert.equal(ducc.modelCatalog, undefined, 'dshModels 默认关闭');

    const spawned = ducc.spawn(env);
    assert.equal(spawned.env.CLAUDE_CONFIG_DIR, join(root, 'ducc-home'));
    assert.equal(spawned.env.DUCC_ENV, 'ok');
    assert.equal(spawned.env.DSH_CLAUDE_EXTRA_ARGS, JSON.stringify(['--custom-arg', 'abc']));

    // 触发真实的 AcpAdapter -> dist/claude-agent-acp.mjs -> claude-agent-sdk -> ducc 进程启动
    const adapter = new AcpAdapter({ profile: ducc, environment: env });
    const inspected = await adapter.inspect({ cwd: root });
    assert.notEqual(inspected.status, 'notInstalled');
    const recorded = JSON.parse(await readFile(capturePath, 'utf8'));
    assert.deepEqual(recorded.argv.slice(0, 2), ['--custom-arg', 'abc']);
    assert.equal(recorded.CLAUDE_CONFIG_DIR, join(root, 'ducc-home'));
    assert.equal(recorded.DUCC_ENV, 'ok');
    assert.equal(recorded.leakedExtra, false, 'DSH_CLAUDE_EXTRA_ARGS 不得泄漏到子进程');

    // ClaudeInspector (inspectAccount) 同样前置传递 args
    const duccInspector = claudeProfile({
      harnessId: 'ducc', command: 'ducc', configDir: '~/ducc-home', args: ['--custom-arg', 'abc'],
      env: { DUCC_ENV: 'ok', INSPECTOR_RUN: '1' }, isolated: true, environment: env, settings: () => settings,
    });
    await assert.rejects(() => duccInspector.inspectAccount());
    const insp = JSON.parse(await readFile(inspectorCapture, 'utf8'));
    assert.deepEqual(insp.argv.slice(0, 2), ['--custom-arg', 'abc']);
    assert.equal(insp.CLAUDE_CONFIG_DIR, join(root, 'ducc-home'));
    assert.equal(insp.leakedExtra, false);

    // 3. 开启 dshModels 时接入 DSH 外部模型，且 supportsModelConfig 对 dsh~ 隐藏 fast/ultracode
    const dshModels = new ClaudeDshModels({
      listProviders: () => [{ id: 'p', name: 'P' }],
      listModels: async () => [{ id: 'm', name: 'M' }],
      resolveModelInfo: async (provider, id) => ({ provider, id, name: 'M' }),
      async *stream() {},
    });
    try {
      const withDsh = claudeProfile({ harnessId: 'ducc', command: 'ducc', isolated: true, environment: env, settings: () => settings, dshModels });
      const catalog = await withDsh.modelCatalog();
      const dshId = dshModelId('p', 'm');
      assert.equal(catalog.models[0].ref.id, dshId);
      assert.equal(supportsModelConfig('ducc', dshId, 'fast', 'claude-code'), false);
      assert.equal(supportsModelConfig('ducc', 'sonnet', 'fast', 'claude-code'), true);
    } finally {
      // 验证幂等 close
      await dshModels.close();
      await dshModels.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('HarnessService 全链路支持自定义 Harness 并处理配置隔离、后台默认配置、团队说明、脱敏与移除兜底', async () => {
  const root = await mkdtemp(join(tmpdir(), 'custom-harness-service-'));
  const ctx = new Context();
  const agents = {};
  const created = [];
  const opens = [];
  const agent = id => agents[id] ??= {
    id, status: 'idle', inbox: { nextTurn: [], nextStep: [] },
    ctx: { get: () => undefined },
    session: {
      header: { cwd: root, createdAt: Date.now() },
      snapshotEvents: () => [],
      append() {},
    },
    followup(message) {
      this.session.snapshotEvents = () => [{ type: 'user/message', seq: 1, data: message }, { type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'completed' } } }];
    },
    whenIdle: async () => {},
  };
  class Commands extends Service {
    constructor(ctx) { super(ctx, 'sessionController'); }
    async resolveAgent(id) { return { agent: agent(id) }; }
    async create(request) { created.push(request); agent(request.sessionId); }
    async prompt(request) { agent(request.sessionId).followup({ content: request.content, source: { kind: 'user', rpcId: request.requestId } }); }
    async rename() {}
    async fork() {} async selectModel() {} updateQueue() {}
  }
  const makeAdapter = (id, modelId) => ({
    harnessId: id,
    isInstalled: () => true,
    inspect: async () => ({
      status: 'ready',
      catalog: { models: [{ ref: { id: modelId }, label: `${id}:${modelId}` }], thinkingOptions: [{ id: 'high', label: '高' }] },
      permissionModes: { modes: [{ id: 'agent', label: 'Agent' }, { id: 'read-only', label: 'ReadOnly' }, { id: 'plan', label: 'Plan' }, { id: 'auto', label: 'Auto' }, { id: 'bypassPermissions', label: 'Bypass', dangerous: true }, { id: 'agent-full-access', label: 'Full', dangerous: true }], defaultModeId: id === 'ducc' ? 'auto' : 'agent' },
      capabilities: { configuration: { selectModel: true, selectThinkingOption: true, selectPermissionMode: true, permissionModeScope: 'live' }, history: { fork: true, forkAcrossCwd: false, rollbackLastTurn: true } },
    }),
    listSkills: async () => [],
    async open(input) {
      opens.push({ id, input });
      return {
        harnessId: id,
        capabilities: { configuration: { selectModel: true, selectThinkingOption: true, selectPermissionMode: true, permissionModeScope: 'live' }, history: { fork: true, forkAcrossCwd: false, rollbackLastTurn: true } },
        initialState: { nativeRef: { harnessId: id, nativeSessionId: `${id}-native`, formatVersion: 1 }, effectivePermissionModeId: input.permissionModeId },
        initialUsage: null,
        outputs: { async *[Symbol.asyncIterator]() {} },
        async execute() { return { ok: true, value: { accepted: true } }; },
        async close() {},
      };
    },
    async close() {},
  });

  const rawSettings = {
    ...defaultSettings(),
    customHarnesses: [
      { id: 'ducx', label: '百度 Codex', kind: 'codex', command: 'ducx', env: { TOP_SECRET: 'token-123' } },
      { id: 'ducc', label: '百度 Claude', kind: 'claude-code', command: 'ducc', dshModels: true },
      { id: 'missing-custom', label: '已下线', kind: 'codex', command: 'missing-custom' },
    ],
  };
  let mutated = false;
  try {
    await ctx.plugin(Typert);
    await ctx.plugin(Commands);
    ctx.provide('agents', { get: agent });
    ctx.provide('sessions', { async flush() {} });
    ctx.provide('userQuestions', {});
    ctx.provide('attachments', { admitPromptContent: async content => content });
    ctx.provide('fileUploads', {});
    ctx.provide('tools', {
      _map: new Map(),
      register(def) { this._map.set(def.name, def); return () => this._map.delete(def.name); },
      get(name) { return this._map.get(name); },
    });
    ctx.provide('sessionTitle', {});
    ctx.provide('settings', {
      writable: true,
      describe: () => [{ ns: 'harness-plugin', value: rawSettings, user: { customHarnesses: rawSettings.customHarnesses }, revision: 1 }],
      async mutate() { mutated = true; },
    });
    await ctx.plugin({
      inject,
      apply(scope) {
        new HarnessService(scope, join(root, 'bindings'), {
          codex: makeAdapter('codex', 'gpt-5'),
          'claude-code': makeAdapter('claude-code', 'sonnet'),
          ducx: makeAdapter('ducx', 'ducx-pro'),
          ducc: makeAdapter('ducc', 'ducc-opus'),
          'missing-custom': { harnessId: 'missing-custom', isInstalled: () => false, async inspect() { assert.fail('未安装项不可探测'); }, async close() {} },
        }, () => rawSettings, {
          codex: { label: 'Codex', kind: 'codex' },
          'claude-code': { label: 'Claude Code', kind: 'claude-code' },
          ducx: { label: '百度 Codex', kind: 'codex' },
          ducc: { label: '百度 Claude', kind: 'claude-code', dshModels: true },
          'missing-custom': { label: '已下线', kind: 'codex' },
        });
      },
    });
    const h = ctx.harness;

    // 1. 目录与安装过滤
    assert.deepEqual(await h.availableHarnesses({}), ['dsh', 'codex', 'claude-code', 'ducx', 'ducc']);
    assert.deepEqual(await h.harnessCatalog({}), [
      { id: 'dsh', label: 'DSH 原生', kind: 'dsh' },
      { id: 'codex', label: 'Codex', kind: 'codex' },
      { id: 'claude-code', label: 'Claude Code', kind: 'claude-code' },
      { id: 'ducx', label: '百度 Codex', kind: 'codex', custom: { label: '百度 Codex' } },
      { id: 'ducc', label: '百度 Claude', kind: 'claude-code', custom: { label: '百度 Claude' } },
      { id: 'missing-custom', label: '已下线', kind: 'codex', custom: { label: '已下线' } },
    ]);
    assert.deepEqual(await h.managedHarnesses({}), [
      { id: 'dsh', label: 'DSH 原生' },
      { id: 'codex', label: 'Codex' },
      { id: 'claude-code', label: 'Claude Code' },
      { id: 'ducx', label: '百度 Codex' },
      { id: 'ducc', label: '百度 Claude' },
    ]);

    // 2. 自定义 Harness 按自己的后台配置启动；会话内的选择不带到下一个会话
    await h.select({ sessionId: 's1', harness: 'ducx' });
    await h.selectModel({ sessionId: 's1', model: 'ducx-pro' });
    await h.selectThinking({ sessionId: 's1', thinking: 'high' });
    await h.select({ sessionId: 's4', harness: 'ducx' });
    assert.equal((await h.state({ sessionId: 's4' })).model, null, '会话内选择的模型不应成为下一个会话的默认');
    rawSettings.harnessConfigs = { ducx: { model: 'ducx-pro', thinking: 'high' } };
    await h.select({ sessionId: 's2', harness: 'codex' });
    assert.equal((await h.state({ sessionId: 's2' })).model, null, '内置 codex 不应使用 ducx 的后台配置');
    await h.select({ sessionId: 's3', harness: 'ducx' });
    const s3 = await h.state({ sessionId: 's3' });
    assert.deepEqual([s3.model, s3.thinking], ['ducx-pro', 'high'], '新 ducx 会话应使用 ducx 的后台配置');
    delete rawSettings.harnessConfigs;

    // 3. 团队说明以自定义 Harness 的显示名列出可派出的队友
    assert.match(delegationInstructions([{ id: 'ducx', label: '百度 Codex' }]), /百度 Codex（ducx）/);

    // 4. 受控会话
    await h.manageSession('managed-ducx', { owner: 'ticket-plugin', harness: 'ducx', context: async () => ({ instructions: 'run', mcpServers: [] }) });
    assert.equal((await h.bindings.read('managed-ducx')).permission, 'agent-full-access');

    // 5. readSettings 剥离 customHarnesses[*].env 且 updateSettings 拒绝修改 customHarnesses
    const settingsView = await h.readSettings({});
    assert.equal('env' in settingsView.value.customHarnesses[0], false, 'readSettings 不得泄露 env');
    assert.equal('env' in settingsView.user.customHarnesses[0], false, 'readSettings user 层也不得泄露 env');
    assert.equal(rawSettings.customHarnesses[0].env.TOP_SECRET, 'token-123', '原始配置对象不得被篡改');
    await assert.rejects(() => h.updateSettings({ ops: [{ op: 'set', path: ['customHarnesses'], value: [] }], revision: 1 }), /不能修改设置项 customHarnesses/);
    assert.equal(mutated, false);

    // 6. 移除配置后重启：历史会话可只读打开不崩溃，操作明确报错且不回退内置底座
    await ctx.fiber.dispose();
    const ctx2 = new Context();
    try {
      await ctx2.plugin(Typert);
      await ctx2.plugin(Commands);
      ctx2.provide('agents', { get: agent });
      ctx2.provide('sessions', { async flush() {} });
      ctx2.provide('userQuestions', {});
      ctx2.provide('attachments', { admitPromptContent: async content => content });
      ctx2.provide('fileUploads', {});
      await ctx2.plugin({
        inject,
        apply(scope) {
          new HarnessService(scope, join(root, 'bindings'), { codex: makeAdapter('codex', 'gpt-5') }, () => defaultSettings());
        },
      });
      const h2 = ctx2.harness;
      const legacyState = await h2.state({ sessionId: 's1' });
      assert.equal(legacyState.harness, 'ducx', '移除配置后历史会话仍应保留原 harness 身份供只读查看');
      const legacyMarks = await h2.harnesses({ sessionIds: ['s1'] });
      assert.equal(legacyMarks.s1.harness, 'ducx');
      const legacyModels = await h2.models({ sessionId: 's1' });
      assert.match(legacyModels.error, /未配置或已移除/);
      await assert.rejects(() => h2.selectModel({ sessionId: 's1', model: 'gpt-5' }), /未配置或已移除/);
      await assert.rejects(() => ctx2.sessionController.prompt({ sessionId: 's1', requestId: 'after-remove', mode: 'queue', content: [{ type: 'text', text: 'hi' }] }, new AbortController().signal), /未配置或已移除/);
    } finally {
      await ctx2.fiber.dispose();
    }
  } finally {
    await ctx.fiber.dispose().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

test('前端选择器、设置页、额度芯片和动态侧边栏样式完整支持自定义 Harness', async () => {
  const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
  const nodePaths = [dirname(dirname(require.resolve('react/package.json'))), dirname(dirname(require.resolve('react-dom/package.json')))];
  const bundle = await build({
    stdin: {
      contents: `${await readFile('src/client.tsx', 'utf8')}
import { createRoot } from 'react-dom/client';
document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
const catalog = [
  { id: 'dsh', label: 'DSH 原生', kind: 'dsh' },
  { id: 'codex', label: 'Codex', kind: 'codex' },
  { id: 'ducx', label: '百度 Codex', kind: 'codex' },
  { id: 'ducc', label: '百度 Claude', kind: 'claude-code' },
];
const useSessions = pick => pick({ byId: {
  s1: { running: false, blank: true, retainedBy: { mainView: 1 } },
} });
const idle = async () => null;
const baseState = {
  harness: 'ducx',
  availableHarnesses: ['dsh', 'codex', 'ducx'],
  harnessCatalog: catalog,
  locked: false, model: null, thinking: null, permission: null, configs: {}, linked: [], linkedPaths: [],
  recoveryRequired: false, rewindRecoveryToken: null, rewindableTurns: [], editableTurns: [], supersededTurns: [],
};
let state = { ...baseState };
const t = (key, params = {}) => Object.entries(params).reduce((text, [name, value]) => text.replaceAll('{' + name + '}', value), zh[key] ?? key);
const initialSettings = { ...${JSON.stringify(defaultSettings())}, defaultHarness: 'ducx' };
const quota = { kind: 'windows', source: 'ducx', plan: 'pro', windows: [{ id: 'five_hour', label: '5h', usedPercent: 20, resetsAt: null }] };
function App() {
  const [snapshot, setSnapshot] = useState({ status: 'ready', value: initialSettings, writable: true, user: {} });
  const form = {
    set: async (field, value) => { setSnapshot(cur => ({ ...cur, value: { ...cur.value, [field]: value }, user: { ...cur.user, [field]: value } })); return true; },
    unset: async () => true,
  };
  return <div style={{ display: 'grid', gap: 24 }}>
    <div id="composer" style={{ paddingTop: 140 }}>
      <HarnessSelect sessionId="s1" useSessions={useSessions} read={async () => state} select={async (_id, harness) => (state = { ...state, harness })}
        quota={async () => quota} viewing={idle} modelProvider={() => null} changed={() => {}} subscribe={() => () => {}} secretStatus={idle} answerSecret={idle} recover={idle} confirmRewind={idle} t={t} />
    </div>
    <div id="settings-host">
      <HarnessSettingsSection useHarnessSettings={pick => pick(snapshot)} form={form}
        loadAvailableHarnesses={async () => ['dsh', 'codex', 'ducx']} loadHarnessCatalog={async () => catalog} t={t} />
    </div>
  </div>;
}
window.dynamicStyle = () => buildMarkStyles(catalog);
createRoot(document.querySelector('#root')).render(<App />);`,
      resolveDir: resolve('src'), loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', nodePaths, logLevel: 'warning',
    plugins: [stubPrimitives],
  });

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 960, height: 1000 } });
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });

    const chip = page.locator('#composer button.hp-chip').first();
    await expect(chip).toHaveText('百度 Codex');
    await chip.click();
    assert.deepEqual(await page.locator('#composer [role="menuitemradio"]').allTextContents(), ['DSH 原生', 'Codex', '百度 Codex']);
    await chip.click();

    // 自定义外部 Harness 的额度显示 label 与“每轮对话后同步”
    const quotaBtn = page.getByRole('button', { name: '额度', exact: true });
    await quotaBtn.click();
    await expect(page.getByRole('dialog')).toContainText('百度 Codex · pro · 每轮对话后同步');

    // 设置页默认 Harness 与派发模型选择器展示自定义名称，并隐藏未安装项 (ducc 不在 availableHarnesses 中)
    const select = page.locator('#settings-host').getByRole('button', { name: '新会话默认 Harness', exact: true });
    await expect(select).toHaveText('百度 Codex');
    assert.deepEqual(await page.locator('#settings-host .hp-set-row').filter({ has: page.locator('.hp-set-title', { hasText: '派发默认设置' }) }).locator('.hp-dispatch .hp-set-builtin-name').allTextContents(), ['DSH 原生', 'Codex', '百度 Codex']);

    // 动态侧边栏样式：自定义 Harness 的图标与高亮色沿用同底座内置 Harness
    const css = await page.evaluate(() => window.dynamicStyle());
    assert.match(css, /\[data-hp-harness="ducx"\][^{]*\{[^}]*background:#10A37F/);
    assert.match(css, /\[data-hp-harness="ducc"\][^{]*\{[^}]*background:#D97757/);
  } finally {
    await browser.close();
  }
});

test('apply 注入自定义 Harness 并保持默认插件入口行为', async () => {
  const root = await mkdtemp(join(tmpdir(), 'custom-apply-'));
  const bin = join(root, 'bin');
  await mkdir(bin, { recursive: true });
  await writeFakeCli(bin, 'ducx-entry', '#!/bin/sh\nexit 0\n');
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}:${previousPath ?? ''}`;
  const ctx = new Context();
  try {
    await ctx.plugin(Typert);
    ctx.provide('llm', { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}), async *stream() {} });
    ctx.provide('sessionController', { async resolveAgent() { return { agent: { id: 'a', status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session: { header: { cwd: root }, snapshotEvents: () => [] } } }; }, async prompt() {}, async fork() {}, async selectModel() {}, updateQueue() {} });
    ctx.provide('sessions', { async flush() {} });
    ctx.provide('agents', { get() {} });
    ctx.provide('userQuestions', {});
    ctx.provide('attachments', { admitPromptContent: async content => content });
    ctx.provide('fileUploads', {});
    await ctx.plugin({
      inject: ['llm', ...inject],
      apply: scope => applyHost(scope, PluginConfig({
        root,
        customHarnesses: [{ id: 'ducx', label: '百度 Codex', kind: 'codex', command: 'ducx-entry', color: '#2932E1' }],
        customHarnessOverrides: { ducx: { label: 'Codex 内网', color: '#112233', hidden: true, dshModels: true, oneApiQuota: true } },
      })),
    });
    const catalog = await ctx.harness.harnessCatalog({});
    assert.deepEqual(catalog.find(entry => entry.id === 'ducx'), { id: 'ducx', label: 'Codex 内网', kind: 'codex', custom: { label: '百度 Codex' } },
      '页面名称覆盖生效并附带 YAML 名称；旧配置残留的颜色与开关被忽略');
    assert.ok(!(await ctx.harness.availableHarnesses({})).includes('ducx'), '页面隐藏的自定义 Harness 不进选择列表');
  } finally {
    process.env.PATH = previousPath;
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('oneApiQuota 自定义 claude-code Harness 从运行中的 ducc 引擎进程读取凭据并读取网关余额，不启动 CLI', { skip: process.platform === 'win32' }, async () => {
  const { createServer } = await import('node:http');
  const { findDuccCredentials } = await import('../dist/oneapi-quota.js');
  // 一棵进程表：只有 ducc 启动的引擎进程带凭据；网关地址取自该进程的环境。
  const processes = [
    { pid: '21', command: '/Users/u/.baidu-cc/baidu-cc/bin/ducc --output-format stream-json' },
    { pid: '22', command: '/Users/u/.baidu-cc/baidu-cc/claude-code/bin/claude.exe --settings x' },
  ];
  const readEnvironment = async pid => pid === '22' ? { ANTHROPIC_BASE_URL: base, BAIDU_CC_USERNAME: 'alice', DUCC_AUTH_TOKEN: 't-alice' } : null;
  // 本地假网关：记录请求，返回固定额度。
  const seen = [];
  const server = createServer((request, response) => {
    seen.push([request.method, request.url, request.headers.authorization]);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ code: 200, success: true, message: '', data: { is_unlimited: false, month_quota_limit: 1500, remaining_quota: 1470.5, used_quota: 29.5 } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const environment = { HOME: tmpdir(), PATH: '/usr/bin', SHELL: '/bin/false' };
    const settings = { ...defaultSettings(), claudeCommand: '/nonexistent/claude' };
    // 1. 未开启 oneApiQuota：保持原有行为，启动 CLI 探测订阅窗口（这里因 CLI 不存在而读不到），不请求网关。
    const plain = new AcpAdapter({ profile: claudeProfile({ harnessId: 'ducc', command: 'ducc', configDir: '/nonexistent/ducc-home', isolated: true, environment, settings: () => settings }), environment });
    try { assert.equal(await plain.inspectAccount(), null); } finally { await plain.close(); }
    assert.deepEqual(seen, []);
    // 2. 开启后：不启动 CLI，从进程表取凭据，按该进程的网关地址请求余额。
    const gateway = new AcpAdapter({ profile: claudeProfile({ harnessId: 'ducc', command: 'ducc', configDir: '/nonexistent/ducc-home', isolated: true, environment, settings: () => settings,
      oneApiQuota: { credentials: () => findDuccCredentials(readEnvironment, async () => processes) } }), environment });
    try {
      assert.deepEqual(await gateway.inspectAccount(), { kind: 'balance', source: 'ducc', currency: 'CNY', total: '1470.5', granted: '0', toppedUp: '1470.5' });
    } finally { await gateway.close(); }
    assert.deepEqual(seen, [['GET', '/openapi/v3/user/quota?username=alice', 'Bearer t-alice']]);
    // 3. codex 底座（ducx）同样接入：不启动 CLI，凭据读取函数由配置档调用。
    const plainCodex = new AcpAdapter({ profile: codexProfile({ harnessId: 'ducx', command: 'ducx', configDir: '/nonexistent/ducx-home', isolated: true, environment, settings: () => settings }), environment });
    try { assert.equal(await plainCodex.inspectAccount(), null); } finally { await plainCodex.close(); }
    assert.equal(seen.length, 1, '未开启开关的 codex 底座不请求网关');
    const codexGateway = new AcpAdapter({ profile: codexProfile({ harnessId: 'ducx', command: 'ducx', configDir: '/nonexistent/ducx-home', isolated: true, environment, settings: () => settings,
      oneApiQuota: { credentials: () => findDuccCredentials(readEnvironment, async () => processes) } }), environment });
    try { assert.deepEqual(await codexGateway.inspectAccount(), { kind: 'balance', source: 'ducx', currency: 'CNY', total: '1470.5', granted: '0', toppedUp: '1470.5' }); }
    finally { await codexGateway.close(); }
    assert.equal(seen.length, 2);
    // 4. 设置页切换开关：同一 Profile 在读取额度时才取开关值，不需要重建 adapter。
    let quota = false;
    const live = new AcpAdapter({ profile: claudeProfile({ harnessId: 'ducc', command: 'ducc', configDir: '/nonexistent/ducc-home', isolated: true, environment, settings: () => settings,
      get oneApiQuota() { return quota ? { credentials: () => findDuccCredentials(readEnvironment, async () => processes) } : undefined; } }), environment });
    try {
      assert.equal(await live.inspectAccount(), null, '关闭时走 CLI 探测');
      quota = true;
      assert.equal((await live.inspectAccount())?.kind, 'balance', '打开后下一次读取即改读网关余额');
    } finally { await live.close(); }
    assert.equal(seen.length, 3);
    // 4. 配置归一化：开关默认关闭，开启后随自定义项传递。
    assert.equal(normalizeCustomHarnesses([{ id: 'ducc', kind: 'claude-code', command: 'ducc' }])[0].oneApiQuota, false);
    assert.equal(normalizeCustomHarnesses([{ id: 'ducc', kind: 'claude-code', command: 'ducc', oneApiQuota: true }])[0].oneApiQuota, true);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('自定义 Harness 的 DSH 外部模型开关在读取模型目录时生效，切换不需要重建 Profile', async () => {
  let enabled = true;
  const dshModels = { catalog: async () => ({ provider: 'marker' }), close: async () => {} };
  for (const make of [codexProfile, claudeProfile]) {
    const profile = make({ harnessId: 'custom', command: 'custom-cli', isolated: true, environment: {}, dshModels, dshModelsEnabled: () => enabled });
    enabled = true;
    assert.deepEqual(await profile.modelCatalog(), { provider: 'marker' });
    enabled = false;
    assert.equal(await profile.modelCatalog(), undefined, `${profile.kind} 关闭后不再提供 DSH 外部模型`);
  }
});
