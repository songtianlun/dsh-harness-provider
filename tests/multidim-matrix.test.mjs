import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { Context, Service } from '@deepseek-ai/cordis';
import Typert from '@deepseek-ai/dsh-typert-registry';
import { createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { HarnessService, inject } from '../dist/dsh.js';
import { Bindings } from '../dist/bindings.js';
import { DshRunner } from '../dist/dsh-runner.js';
import { dshModelId } from '../dist/claude-dsh-models.js';
import { claudeRateLimitSnapshot, codexAccountSnapshot, antigravityAccountSnapshot } from '../dist/acp-profiles.js';
import { parseOneApiModelMultipliers, parseOneApiQuota } from '../dist/oneapi-quota.js';
import { stubPrimitives } from './primitives.mjs';

const encodeB64Ref = name => `b64.${Buffer.from(name, 'utf8').toString('base64url')}`;

const makeCatalog = (harness, models, extra = {}) => ({
  status: 'ready',
  capabilities: {
    configuration: { selectModel: true, selectThinkingOption: true, selectPermissionMode: true, permissionModeScope: 'live' },
    history: { fork: true, forkAcrossCwd: false, rollbackLastTurn: true },
  },
  catalog: {
    models,
    thinkingOptions: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }],
    defaultModel: models[0]?.ref,
    defaultThinkingOptionId: 'medium',
    configOptions: harness === 'codex'
      ? [{ id: 'fast-mode', label: 'Fast', currentValue: false }]
      : harness === 'claude-code'
        ? [{ id: 'fast', label: 'Fast', currentValue: false }, { id: 'ultracode', label: 'Ultra', currentValue: false }, { id: 'compact', label: 'Compact', currentValue: false }]
        : [],
  },
  permissionModes: harness === 'codex'
    ? { modes: [{ id: 'read-only', label: 'Ask' }, { id: 'agent', label: 'Auto' }, { id: 'agent-full-access', label: 'Full', dangerous: true }], defaultModeId: 'agent' }
    : harness === 'antigravity'
      ? { modes: [{ id: 'default', label: 'Default' }, { id: 'accept-edits', label: 'Accept edits' }, { id: 'auto', label: 'Auto' }, { id: 'plan', label: 'Plan' }, { id: 'bypassPermissions', label: 'Full', dangerous: true }], defaultModeId: 'default' }
      : { modes: [{ id: 'plan', label: 'Plan' }, { id: 'default', label: 'Manual' }, { id: 'auto', label: 'Auto' }, { id: 'bypassPermissions', label: 'Full', dangerous: true }], defaultModeId: 'auto' },
  ...extra,
});

async function createMatrixFixture({
  adapters,
  metadata = {},
  configurableProviders = [],
  providerSettings = [],
  credentials = {},
  modelSelection,
  defaultSelection = { provider: 'deepseek-official', model: 'deepseek-chat' },
  providers = [
    { id: 'deepseek-official', name: 'DeepSeek' },
    { id: 'zai-coding-cn', name: 'Zai CN' },
    { id: 'zai', name: 'Zai Global' },
    { id: 'kimi-coding', name: 'Kimi' },
    { id: 'baidu-oneapi', name: 'Baidu OneAPI' },
    { id: 'openai-custom', name: 'OpenAI Proxy' },
  ],
  root: existingRoot,
} = {}) {
  const root = existingRoot ?? await mkdtemp(join(tmpdir(), 'harness-multidim-'));
  const ctx = new Context();
  const agents = new Map();
  let forkSeq = 0;

  const makeAgent = (id, { events = [], inheritedEventCount = 0, cwd = root, currentModel } = {}) => {
    let activeModel = currentModel;
    let workingDir = cwd;
    const modelHistory = [];
    const session = {
      id,
      header: { cwd },
      inheritedEventCount,
      _requestHeader: undefined,
      surface: { nodes: events.map(e => e.seq) },
      snapshotEvents: () => events,
      requestHeader: () => session._requestHeader,
      append(type, data, meta) {
        const event = { seq: events.length, type, data, ...(meta ? { meta } : {}) };
        events.push(event);
        if (meta?.surfaceOp === 'append' || (!meta && (type === 'user/message' || type === 'assistant/message'))) {
          session.surface.nodes.push(event.seq);
        } else if (meta?.surfaceOp?.op === 'replace') {
          const { startSeq, endSeq } = meta.surfaceOp;
          session.surface.nodes = session.surface.nodes.filter(s => s < startSeq || s > endSeq);
          session.surface.nodes.push(event.seq);
        }
        if (type === 'request/header') session._requestHeader = data.header;
        return event;
      },
      _setWorkingDirectory(next) { workingDir = next; },
      _getWorkingDirectory() { return workingDir; },
    };
    const agent = {
      id, ctx, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session,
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
    async set(agent, next) { agent.session._setWorkingDirectory(next); return next; }
  }

  await ctx.plugin(Typert);
  await ctx.plugin(Commands);
  await ctx.plugin(WorkingDirectoryService);
  ctx.provide('agents', { get: id => agents.get(id) });
  ctx.provide('sessions', { async flush() {} });
  ctx.provide('userQuestions', {});
  ctx.provide('attachments', { admitPromptContent: async content => content });
  ctx.provide('fileUploads', { resolve: () => undefined });
  ctx.provide('sessionProjections', {
    stateOf: (session, name) => name === 'modelSelection' ? modelSelection?.(session.id) : undefined,
  });
  ctx.provide('llm', {
    listProviders: () => providers,
    listConfigurableProviders: () => configurableProviders,
  });
  ctx.provide('agentDefaultModel', { currentSelection: () => defaultSelection });
  ctx.provide('settings', { describe: () => providerSettings });
  ctx.provide('credentials', {
    resolve: async envName => credentials[envName] ? { value: credentials[envName] } : undefined,
  });
  ctx.provide('workspaceRegistry', { list: () => [{ id: 'ws-linked', title: 'Linked Repo', path: join(root, 'linked'), sessionIds: [] }] });

  // Tests set a Harness's Settings config by mutating `configs`.
  const configs = {};
  const settings = () => ({
    harnessConfigs: configs, defaultHarness: 'dsh', idleCloseSeconds: 60, catalogCacheSeconds: 60, recoveryCheckSeconds: 30,
    branchContextChars: 60_000, quotaCacheSeconds: 60, pluginCacheSeconds: 30,
    toolOutputChars: 64_000, requestTimeoutSeconds: 60,
    sessionLoadTimeoutSeconds: 120, progressFeedback: true, progressFeedbackText: '', acpStderr: false,
    codexCommand: 'codex', customHarnesses: [], builtinHarnesses: {}, customHarnessOverrides: {},
  });

  let service;
  await ctx.plugin({
    inject,
    apply(scope) {
      service = new HarnessService(scope, root, adapters, settings, metadata);
    },
  });

  return {
    root, ctx, h: service, agents, makeAgent, configs,
    async close({ keepRoot = false } = {}) {
      await ctx.fiber.dispose();
      if (!keepRoot) await rm(root, { recursive: true, force: true });
    },
  };
}

test('维度1：DSH 原生会话连续切换 6 种 Provider 额度与凭据轮换矩阵', async () => {
  const credentials = {
    DS_KEY: 'sk-ds-acct-1',
    ZAI_CN_KEY: 'zai-cn-key',
    ZAI_GLOBAL_KEY: 'zai-global-key',
    KIMI_KEY: 'kimi-key',
    BAIDU_KEY: 'baidu-oneapi-key',
    PROXY_KEY: 'proxy-key',
  };
  let activeSelection = { pending: { provider: 'deepseek-official', model: 'deepseek-chat' } };
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    const auth = init.headers?.Authorization ?? '';
    calls.push({ href, auth });
    if (href === 'https://api.deepseek.com/user/balance') {
      if (auth === 'Bearer sk-ds-acct-2') {
        return new Response(JSON.stringify({
          is_available: true,
          balance_infos: [{ currency: 'USD', total_balance: '12.50', granted_balance: '0.00', topped_up_balance: '12.50' }],
        }), { status: 200 });
      }
      // 顺序颠倒时仍优先有余额的 CNY 主钱包
      return new Response(JSON.stringify({
        is_available: true,
        balance_infos: [
          { currency: 'USD', total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' },
          { currency: 'CNY', total_balance: '42.80', granted_balance: '2.80', topped_up_balance: '40.00' },
        ],
      }), { status: 200 });
    }
    if (href === 'https://open.bigmodel.cn/api/monitor/usage/quota/limit') {
      assert.equal(auth, 'zai-cn-key');
      return new Response(JSON.stringify({
        success: true,
        data: {
          level: 'Pro',
          limits: [
            { type: 'TIME_LIMIT', unit: 3, number: 5, percentage: 99 },
            { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 28, nextResetTime: 1800000000000 },
            { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 64, nextResetTime: 1800500000000 },
          ],
        },
      }), { status: 200 });
    }
    if (href === 'https://api.z.ai/api/monitor/usage/quota/limit') {
      assert.equal(auth, 'Bearer zai-global-key');
      return new Response(JSON.stringify({
        success: true,
        data: { level: 'Max', limits: [{ type: 'CREDIT_LIMIT', unit: 3, number: 5, currentValue: 30, usage: 200 }] },
      }), { status: 200 });
    }
    if (href === 'https://api.kimi.com/coding/v1/usages') {
      assert.equal(auth, 'Bearer kimi-key');
      return new Response(JSON.stringify({
        usages: {
          limit_5h: { used_ratio: 0, reset_time: '2026-12-04T06:00:00Z' },
          limit_7d: { used_ratio: 0.35, reset_time: '2026-12-10T00:00:00Z' },
        },
      }), { status: 200 });
    }
    if (href === 'https://oneapi.baidu.test/openapi/v2/available_models') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          { model: 'GLM-5.3-Flash', capability: { ratio: '0.2x' } },
          { model: 'DeepSeek-V3.2', capability: { ratio: '1.5x' } },
          { model: 'invalid-rate', capability: { ratio: 'free' } },
        ],
      }), { status: 200 });
    }
    throw new Error(`unexpected fetch: ${href}`);
  };

  const f = await createMatrixFixture({
    adapters: { codex: { isInstalled: () => true, inspect: async () => makeCatalog('codex', []), async open() { return { ok: true, value: { async close() {} } }; }, async close() {} } },
    configurableProviders: [
      { provider: 'deepseek-official', settingsNs: 'llm', settingsPath: ['ds'] },
      { provider: 'zai-coding-cn', settingsNs: 'llm', settingsPath: ['zaiCn'] },
      { provider: 'zai', settingsNs: 'llm', settingsPath: ['zai'] },
      { provider: 'kimi-coding', settingsNs: 'llm', settingsPath: ['kimi'] },
      { provider: 'baidu-oneapi', settingsNs: 'llm', settingsPath: ['baidu'] },
      { provider: 'openai-custom', settingsNs: 'llm', settingsPath: ['proxy'] },
    ],
    providerSettings: [{
      ns: 'llm',
      value: {
        ds: { apiKeyEnv: 'DS_KEY' },
        zaiCn: { apiKeyEnv: 'ZAI_CN_KEY' },
        zai: { apiKeyEnv: 'ZAI_GLOBAL_KEY' },
        kimi: { apiKeyEnv: 'KIMI_KEY' },
        baidu: { baseURL: 'https://oneapi.baidu.test/v1', apiKeyEnv: 'BAIDU_KEY' },
        proxy: { baseURL: 'https://custom-proxy.internal/v1', apiKeyEnv: 'PROXY_KEY' },
      },
    }],
    credentials,
    modelSelection: () => activeSelection,
  });

  try {
    f.makeAgent('s-native');

    // 1. DeepSeek CNY 优先
    const qDs = await f.h.quota({ sessionId: 's-native' });
    assert.deepEqual(qDs, { kind: 'balance', source: 'deepseek-official', currency: 'CNY', total: '42.80', granted: '2.80', toppedUp: '40.00' });

    // 2. 轮换 DeepSeek API Key 后自动绕过旧账号缓存，返回新账号 USD 余额
    credentials.DS_KEY = 'sk-ds-acct-2';
    const qDs2 = await f.h.quota({ sessionId: 's-native' });
    assert.deepEqual(qDs2, { kind: 'balance', source: 'deepseek-official', currency: 'USD', total: '12.50', granted: '0.00', toppedUp: '12.50' });

    // 3. 切到智谱国内 Coding Plan（忽略 MCP TIME_LIMIT）
    activeSelection = { pending: { provider: 'zai-coding-cn', model: 'glm-4.7' } };
    const qZaiCn = await f.h.quota({ sessionId: 's-native' });
    assert.equal(qZaiCn?.kind, 'windows');
    assert.equal(qZaiCn.plan, 'Pro');
    assert.deepEqual(qZaiCn.windows.map(w => [w.id, w.usedPercent]), [['five_hour', 28], ['seven_day', 64]]);

    // 4. 切到智谱国际版（Bearer + currentValue/usage 计算）
    activeSelection = { pending: { provider: 'zai', model: 'glm-4.7' } };
    const qZai = await f.h.quota({ sessionId: 's-native' });
    assert.equal(qZai?.kind, 'windows');
    assert.deepEqual(qZai.windows.map(w => [w.id, w.usedPercent]), [['five_hour', 15]]);

    // 5. 切到 Kimi Coding（保留零用量）
    activeSelection = { pending: { provider: 'kimi-coding', model: 'kimi-for-coding' } };
    const qKimi = await f.h.quota({ sessionId: 's-native' });
    assert.equal(qKimi?.kind, 'windows');
    assert.deepEqual(qKimi.windows.map(w => [w.id, w.usedPercent]), [['five_hour', 0], ['seven_day', 35]]);

    // 6. 切到百度 OneAPI（返回倍率映射与当前选中模型，忽略无效倍率）
    activeSelection = { pending: { provider: 'baidu-oneapi', model: 'GLM-5.3-Flash' } };
    const qBaidu = await f.h.quota({ sessionId: 's-native' });
    assert.ok(qBaidu && (qBaidu.kind === 'balance' || qBaidu.kind === 'multipliers'));
    assert.equal(qBaidu.selectedModel, 'GLM-5.3-Flash');
    assert.deepEqual(qBaidu.multipliers, { 'GLM-5.3-Flash': 0.2, 'DeepSeek-V3.2': 1.5 });

    // 7. 切到无额度接口的自建代理 Provider（必须干净返回 null，且不向未知域名发送请求）
    activeSelection = { pending: { provider: 'openai-custom', model: 'gpt-4o' } };
    const qProxy = await f.h.quota({ sessionId: 's-native' });
    assert.equal(qProxy, null);
    assert.equal(calls.some(c => c.href.includes('custom-proxy.internal')), false);
  } finally {
    globalThis.fetch = origFetch;
    await f.close();
  }
});

test('维度2：Codex / Claude Code / Antigravity / 自定义 ducc&ducx 跨 Provider 额度、倍率、配置屏蔽与切换边界矩阵', async () => {
  const credentials = { DS_KEY: 'ds-key', ZAI_CN_KEY: 'zai-key', KIMI_KEY: 'kimi-key', BAIDU_KEY: 'baidu-key' };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const href = String(url);
    if (href === 'https://api.deepseek.com/user/balance') {
      return new Response(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '66.66', granted_balance: '6.66', topped_up_balance: '60.00' }] }), { status: 200 });
    }
    if (href === 'https://open.bigmodel.cn/api/monitor/usage/quota/limit') {
      return new Response(JSON.stringify({ success: true, data: { level: 'Lite', limits: [{ type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 12 }] } }), { status: 200 });
    }
    if (href === 'https://api.kimi.com/coding/v1/usages') {
      return new Response(JSON.stringify({ usages: { limit_5h: { used_ratio: 0.42 } } }), { status: 200 });
    }
    if (href === 'https://gw.baidu.test/openapi/v2/available_models') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          { model: 'claude-sonnet-4-6', capability: { ratio: '2.5x' } },
          { model: '文心编码大模型', capability: { ratio: '0.5x' } },
          { model: 'GLM-5.3-Flash', capability: { ratio: '0.2x' } },
        ],
      }), { status: 200 });
    }
    if (href.startsWith('https://gw.baidu.test/openapi/v3/user/quota')) {
      return new Response(JSON.stringify({ success: true, data: { is_unlimited: false, remaining_quota: 123.45 } }), { status: 200 });
    }
    throw new Error(`unexpected fetch: ${href}`);
  };

  const dshDs = dshModelId('deepseek-official', 'deepseek-chat');
  const dshZai = dshModelId('zai-coding-cn', 'glm-4.7');
  const dshKimi = dshModelId('kimi-coding', 'kimi-k2');
  const dshBaidu = dshModelId('baidu-oneapi', 'GLM-5.3-Flash');
  const dshUnknown = dshModelId('openai-custom', 'gpt-4o');
  const encodedChineseModel = encodeB64Ref('文心编码大模型');
  const encodedSonnet1m = encodeB64Ref('claude-sonnet-4-6[1m]');

  const closedSessions = [];
  let claudeHasBg = false;
  const makeLiveSession = (harnessId, extra = {}) => ({
    harnessId,
    capabilities: { configuration: { selectModel: true, selectThinkingOption: true, selectPermissionMode: true, permissionModeScope: 'live' }, history: { fork: true, forkAcrossCwd: false, rollbackLastTurn: true } },
    initialState: {},
    initialUsage: null,
    outputs: { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) },
    hasBackgroundTasks: () => harnessId === 'claude-code' ? claudeHasBg : false,
    async execute() { return { ok: true, value: { completed: true } }; },
    async close() { closedSessions.push(harnessId); },
    ...extra,
  });

  const adapters = {
    codex: {
      isInstalled: () => true,
      inspect: async () => makeCatalog('codex', [
        { ref: { id: 'gpt-5' }, label: 'GPT-5', supportedThinkingOptionIds: ['low', 'high'], defaultThinkingOptionId: 'high' },
        { ref: { id: dshDs }, label: 'DSH DeepSeek' },
        { ref: { id: dshZai }, label: 'DSH Zai' },
        { ref: { id: dshBaidu }, label: 'DSH Baidu' },
        { ref: { id: dshUnknown }, label: 'DSH Unknown' },
      ]),
      inspectAccount: async () => codexAccountSnapshot({
        rateLimits: { planType: 'plus', primary: { usedPercent: 33, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { usedPercent: 18, windowDurationMins: 10080, resetsAt: 1800500000 } },
      }),
      async open() { return { ok: true, value: makeLiveSession('codex') }; },
      async close() {},
    },
    'claude-code': {
      isInstalled: () => true,
      inspect: async () => makeCatalog('claude-code', [
        { ref: { id: encodedSonnet1m }, label: 'Sonnet 4.6 (1M)' },
        { ref: { id: dshDs }, label: 'DSH DeepSeek' },
        { ref: { id: dshKimi }, label: 'DSH Kimi' },
        { ref: { id: dshBaidu }, label: 'DSH Baidu' },
      ]),
      inspectAccount: async () => claudeRateLimitSnapshot({ unifiedWindows: { five_hour: { utilization: 0.25, resetsAt: 1800000000 }, seven_day: { utilization: 0.5, resetsAt: 1800500000 } } }),
      async open() { return { ok: true, value: makeLiveSession('claude-code') }; },
      async close() {},
    },
    antigravity: {
      isInstalled: () => true,
      inspect: async () => makeCatalog('antigravity', [{ ref: { id: 'gemini-4' }, label: 'Gemini 4' }]),
      inspectAccount: async () => antigravityAccountSnapshot(`Gemini Models\tFive Hour Remaining\t80%\t${new Date(Date.now() + 3600_000).toISOString()}\nClaude Models\tWeekly Remaining\t45%\t${new Date(Date.now() + 86400_000).toISOString()}`),
      async open() { return { ok: true, value: makeLiveSession('antigravity') }; },
      async close() {},
    },
    ducc: {
      isInstalled: () => true,
      inspect: async () => makeCatalog('claude-code', [
        { ref: { id: encodedSonnet1m }, label: 'Sonnet 4.6 (1M)' },
        { ref: { id: dshDs }, label: 'DSH DeepSeek' },
      ]),
      inspectAccount: async () => parseOneApiQuota({ success: true, data: { is_unlimited: false, remaining_quota: 123.45 } }, 'ducc'),
      async open() { return { ok: true, value: makeLiveSession('ducc') }; },
      async close() {},
    },
    ducx: {
      isInstalled: () => true,
      inspect: async () => makeCatalog('codex', [
        { ref: { id: encodedChineseModel }, label: '文心编码大模型' },
        { ref: { id: dshZai }, label: 'DSH Zai' },
      ]),
      inspectAccount: async () => parseOneApiQuota({ success: true, data: { is_unlimited: false, remaining_quota: 88.8 } }, 'ducx'),
      async open() { return { ok: true, value: makeLiveSession('ducx') }; },
      async close() {},
    },
  };

  const oneApiCreds = async () => ({ baseURL: 'https://gw.baidu.test', username: 'u1', token: 'tok' });
  const f = await createMatrixFixture({
    adapters,
    metadata: {
      ducc: { label: 'Ducc', kind: 'claude-code', dshModels: true, oneApiQuota: { credentials: oneApiCreds } },
      ducx: { label: 'Ducx', kind: 'codex', dshModels: true, oneApiQuota: { credentials: oneApiCreds } },
    },
    configurableProviders: [
      { provider: 'deepseek-official', settingsNs: 'llm', settingsPath: ['ds'] },
      { provider: 'zai-coding-cn', settingsNs: 'llm', settingsPath: ['zai'] },
      { provider: 'kimi-coding', settingsNs: 'llm', settingsPath: ['kimi'] },
      { provider: 'baidu-oneapi', settingsNs: 'llm', settingsPath: ['baidu'] },
      { provider: 'openai-custom', settingsNs: 'llm', settingsPath: ['proxy'] },
    ],
    providerSettings: [{
      ns: 'llm',
      value: {
        ds: { apiKeyEnv: 'DS_KEY' },
        zai: { apiKeyEnv: 'ZAI_CN_KEY' },
        kimi: { apiKeyEnv: 'KIMI_KEY' },
        baidu: { baseURL: 'https://gw.baidu.test/v1', apiKeyEnv: 'BAIDU_KEY' },
        proxy: { baseURL: 'https://proxy.unknown.test/v1', apiKeyEnv: 'DS_KEY' },
      },
    }],
    credentials,
  });

  try {
    // ── Codex 矩阵 ──
    f.makeAgent('s-codex');
    await f.h.select({ sessionId: 's-codex', harness: 'codex' });
    const qCodexNative = await f.h.quota({ sessionId: 's-codex' });
    assert.equal(qCodexNative?.kind, 'windows');
    assert.equal(qCodexNative.source, 'codex');
    assert.equal(qCodexNative.plan, 'plus');
    assert.equal(qCodexNative.windows[0].usedPercent, 33);

    // 切到 DSH DeepSeek → 余额，且 fast-mode 被屏蔽
    await f.h.selectModel({ sessionId: 's-codex', model: dshDs });
    assert.deepEqual(await f.h.quota({ sessionId: 's-codex' }), { kind: 'balance', source: 'deepseek-official', currency: 'CNY', total: '66.66', granted: '6.66', toppedUp: '60.00' });
    const codexDshCatalog = await f.h.models({ sessionId: 's-codex' });
    assert.equal(codexDshCatalog.configOptions.some(o => o.id === 'fast-mode'), false);
    assert.equal(codexDshCatalog.models.find(m => m.id === dshBaidu)?.billingMultiplier, 0.2);

    // 切到 DSH Zai → 窗口；切到 DSH Unknown → null
    await f.h.selectModel({ sessionId: 's-codex', model: dshZai });
    assert.equal((await f.h.quota({ sessionId: 's-codex' }))?.kind, 'windows');
    await f.h.selectModel({ sessionId: 's-codex', model: dshUnknown });
    assert.equal(await f.h.quota({ sessionId: 's-codex' }), null);

    // 已开始 Codex 会话：禁止 DSH → 原生跨服务商切换，但允许 DSH → DSH 切换并关闭活跃进程
    const codexBinding = await f.h.bindings.read('s-codex');
    codexBinding.nativeRef = { harnessId: 'codex', nativeSessionId: 'thr-1', formatVersion: 1 };
    await f.h.bindings.write(codexBinding);
    f.h.runner.live.set('s-codex', { session: makeLiveSession('codex'), cwd: f.root, revision: 0, usage: null, queue: [], ended: false, wake: () => {}, activeAt: Date.now() });
    await assert.rejects(f.h.selectModel({ sessionId: 's-codex', model: 'gpt-5' }), /不能在原生模型与 DSH 外部模型之间切换/);
    await f.h.selectModel({ sessionId: 's-codex', model: dshDs });
    assert.equal(closedSessions.includes('codex'), true);

    // ── Claude Code 矩阵 ──
    f.makeAgent('s-claude');
    await f.h.select({ sessionId: 's-claude', harness: 'claude-code' });
    const qClaudeNative = await f.h.quota({ sessionId: 's-claude' });
    assert.equal(qClaudeNative?.kind, 'windows');
    assert.equal(qClaudeNative.windows[0].usedPercent, 25);

    await f.h.selectModel({ sessionId: 's-claude', model: dshKimi });
    const qClaudeKimi = await f.h.quota({ sessionId: 's-claude' });
    assert.equal(qClaudeKimi?.kind, 'windows');
    assert.equal(qClaudeKimi.source, 'kimi-coding');
    assert.equal(qClaudeKimi.windows[0].usedPercent, 42);
    // fast / ultracode 被屏蔽，普通配置保留
    const claudeCatalog = await f.h.models({ sessionId: 's-claude' });
    assert.deepEqual(claudeCatalog.configOptions.map(c => c.id), ['compact']);

    // 有后台任务时禁止跨服务商切模型
    claudeHasBg = true;
    f.h.runner.live.set('s-claude', { session: makeLiveSession('claude-code'), cwd: f.root, revision: 0, usage: null, queue: [], ended: false, wake: () => {}, activeAt: Date.now() });
    await assert.rejects(f.h.selectModel({ sessionId: 's-claude', model: encodedSonnet1m }), /后台任务/);
    claudeHasBg = false;
    await f.h.selectModel({ sessionId: 's-claude', model: encodedSonnet1m });
    assert.equal((await f.h.quota({ sessionId: 's-claude' }))?.source, 'claude-code');

    // ── Antigravity 矩阵 ──
    f.makeAgent('s-agy');
    await f.h.select({ sessionId: 's-agy', harness: 'antigravity' });
    const qAgy = await f.h.quota({ sessionId: 's-agy' });
    assert.equal(qAgy?.kind, 'windows');
    assert.equal(qAgy.windows[0].usedPercent, 20);
    await f.h.selectPermission({ sessionId: 's-agy', permission: 'plan' });
    assert.equal((await f.h.state({ sessionId: 's-agy' })).permission, 'plan');

    // ── 自定义 ducc & ducx（OneAPI 余额 + [1m]/base64 倍率 + dsh~ 互切）──
    f.makeAgent('s-ducc');
    await f.h.select({ sessionId: 's-ducc', harness: 'ducc' });
    const duccModels = await f.h.models({ sessionId: 's-ducc' });
    assert.equal(duccModels.models.find(m => m.id === encodedSonnet1m)?.billingMultiplier, 2.5);
    assert.deepEqual(await f.h.quota({ sessionId: 's-ducc' }), { kind: 'balance', source: 'ducc', currency: 'CNY', total: '123.45', granted: '0', toppedUp: '123.45' });
    await f.h.selectModel({ sessionId: 's-ducc', model: dshDs });
    assert.equal((await f.h.quota({ sessionId: 's-ducc' }))?.source, 'deepseek-official');
    await f.h.selectModel({ sessionId: 's-ducc', model: encodedSonnet1m });
    assert.equal((await f.h.quota({ sessionId: 's-ducc' }))?.source, 'ducc');

    f.makeAgent('s-ducx');
    await f.h.select({ sessionId: 's-ducx', harness: 'ducx' });
    const ducxModels = await f.h.models({ sessionId: 's-ducx' });
    assert.equal(ducxModels.models.find(m => m.id === encodedChineseModel)?.billingMultiplier, 0.5);
    assert.deepEqual(await f.h.quota({ sessionId: 's-ducx' }), { kind: 'balance', source: 'ducx', currency: 'CNY', total: '88.8', granted: '0', toppedUp: '88.8' });
    await f.h.selectModel({ sessionId: 's-ducx', model: dshZai });
    assert.equal((await f.h.quota({ sessionId: 's-ducx' }))?.source, 'zai-coding-cn');
  } finally {
    globalThis.fetch = origFetch;
    await f.close();
  }
});

test('维度3：同会话五方多跳切换、误切无损恢复、跨 Harness 续聊、按设置启动的权限与冷重启一致性矩阵', async () => {
  const openCalls = [];
  const makeStubAdapter = (id, kind = id) => ({
    isInstalled: () => true,
    inspect: async () => makeCatalog(kind, [{ ref: { id: `${id}-m1` }, label: `${id} M1` }]),
    async open(input) {
      openCalls.push({ id, input });
      return {
        ok: true,
        value: {
          harnessId: id,
          capabilities: { configuration: { selectModel: true, selectThinkingOption: true, selectPermissionMode: true, permissionModeScope: 'live' }, history: { fork: true, forkAcrossCwd: false, rollbackLastTurn: true } },
          initialState: { nativeRef: { harnessId: id, nativeSessionId: `${id}-native-${openCalls.length}`, formatVersion: 1 } },
          initialUsage: input.usage ?? null,
          outputs: { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) },
          async execute() { return { ok: true, value: { completed: true } }; },
          async close() {},
        },
      };
    },
    async close() {},
  });

  const adapters = {
    codex: makeStubAdapter('codex', 'codex'),
    'claude-code': makeStubAdapter('claude-code', 'claude-code'),
    antigravity: makeStubAdapter('antigravity', 'antigravity'),
    ducc: makeStubAdapter('ducc', 'claude-code'),
    uninstalled: { isInstalled: () => false, inspect: async () => makeCatalog('codex', []), async open() { throw new Error('should not open'); }, async close() {} },
  };
  const metadata = { ducc: { label: 'Ducc', kind: 'claude-code' }, uninstalled: { label: 'Missing', kind: 'codex' } };
  const f = await createMatrixFixture({ adapters, metadata });

  try {
    const events = [
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { source: { kind: 'user', rpcId: 'r1' }, content: [{ type: 'text', text: '第一轮 Codex 问题' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Codex 回答 1' }] } } },
      { seq: 3, type: 'turn/end', data: { turn: 1 } },
    ];
    const agent = f.makeAgent('s-hop', { events, currentModel: { provider: 'codex', model: 'codex-m1' } });
    // 初始化一个已聊过一轮的 Codex 绑定（含 nativeRef, turns, usage, full-access 权限）
    await f.h.bindings.write({
      version: 1, sessionId: 's-hop', harness: 'codex', cwd: f.root, locked: true,
      model: { id: 'codex-m1' }, permission: 'agent-full-access',
      nativeRef: { harnessId: 'codex', nativeSessionId: 'codex-orig', formatVersion: 1 },
      turns: [{ turn: 1, key: 'k1' }],
      usage: { contextUsedTokens: 12_000, contextWindowTokens: 200_000, totalTokens: 15_000 },
    });

    // 1. 多跳未发消息切换：codex → claude-code → antigravity → ducc → 误切回 codex
    const toClaude = await f.h.select({ sessionId: 's-hop', harness: 'claude-code' });
    assert.equal(toClaude.harness, 'claude-code');
    assert.equal(toClaude.permission, 'auto'); // 来源的完全访问不带过去，使用 Claude Code 的初始默认
    assert.equal(await f.h.usage({ sessionId: 's-hop' }), null); // 切换后旧上下文环立即清零

    const toAgy = await f.h.select({ sessionId: 's-hop', harness: 'antigravity' });
    assert.equal(toAgy.harness, 'antigravity');
    assert.equal(toAgy.permission, 'auto');

    const toDucc = await f.h.select({ sessionId: 's-hop', harness: 'ducc' });
    assert.equal(toDucc.harness, 'ducc');
    assert.equal(toDucc.permission, 'auto');

    // 未发任何新消息前切回 codex：必须无损恢复原生会话、turns、usage 与权限
    const backCodex = await f.h.select({ sessionId: 's-hop', harness: 'codex' });
    assert.equal(backCodex.harness, 'codex');
    assert.equal(backCodex.permission, 'agent-full-access');
    assert.deepEqual(backCodex.editableTurns, [1]);
    assert.equal((await f.h.usage({ sessionId: 's-hop' }))?.contextUsedTokens, 12_000);
    assert.equal((await f.h.bindings.read('s-hop'))?.nativeRef?.nativeSessionId, 'codex-orig');

    // 2. 只读不跨 Harness 映射：目标按设置启动（claude-code 设为 plan，antigravity 未设置）
    await f.h.selectPermission({ sessionId: 's-hop', permission: 'read-only' });
    f.configs['claude-code'] = { permission: 'plan' };
    const roClaude = await f.h.select({ sessionId: 's-hop', harness: 'claude-code' });
    assert.equal(roClaude.permission, 'plan');
    const roAgy = await f.h.select({ sessionId: 's-hop', harness: 'antigravity' });
    assert.equal(roAgy.permission, 'auto');
    delete f.configs['claude-code'];

    // 3. 切回 DSH 原生：自动修复非法外部模型路由，且保留 stashed 以便误切恢复
    const toDsh = await f.h.select({ sessionId: 's-hop', harness: 'dsh' });
    assert.equal(toDsh.harness, 'dsh');
    assert.deepEqual(agent.model.current(), { provider: 'deepseek-official', model: 'deepseek-chat' });
    assert.equal(await f.h.usage({ sessionId: 's-hop' }), null);

    // 4. 在 DSH 原生发第 2 轮后，再切去 claude-code：旧 codex stash 失效，carry 涵盖第 1+2 轮
    agent.session.append('turn/start', { turn: 2 });
    agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: '第二轮 DSH 问题' }], source: { kind: 'user', rpcId: 'r2' } }));
    agent.session.append('assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: 'DSH 回答 2' }] } });
    agent.session.append('turn/end', { turn: 2 });

    await f.h.select({ sessionId: 's-hop', harness: 'claude-code' });
    const claudeBinding = await f.h.bindings.read('s-hop');
    assert.equal(claudeBinding?.stashed, undefined);
    assert.equal(claudeBinding?.carry?.reason, 'switch');
    assert.ok((claudeBinding?.carry?.throughSeq ?? 0) >= 8);

    // 5. 未安装 Harness 拒绝切换且保持原绑定不变
    await assert.rejects(f.h.select({ sessionId: 's-hop', harness: 'uninstalled' }), /未安装/);
    assert.equal((await f.h.bindings.read('s-hop'))?.harness, 'claude-code');

    // 6. 冷重启一致性：销毁服务并用同一持久化目录重建 HarnessService
    const persistedRoot = f.root;
    const savedEvents = structuredClone(events);
    await f.close({ keepRoot: true });

    const f2 = await createMatrixFixture({ adapters, metadata, root: persistedRoot });
    try {
      f2.makeAgent('s-hop', { events: savedEvents });
      const coldState = await f2.h.state({ sessionId: 's-hop' });
      assert.equal(coldState.harness, 'claude-code');
      const coldBinding = await f2.h.bindings.read('s-hop');
      assert.equal(coldBinding?.carry?.reason, 'switch');
    } finally {
      await f2.close();
    }
  } catch (error) {
    await f.close().catch(() => {});
    throw error;
  }
});

test('维度4：前端 Playwright 多维度联动矩阵（切 Harness + 切多 Provider 模型 + 竞态防串台 + 多会话隔离 + 窄屏倍率核验）', async () => {
  const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
  const nodePaths = [dirname(dirname(require.resolve('react/package.json'))), dirname(dirname(require.resolve('react-dom/package.json')))];
  const source = await readFile('src/client.tsx', 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport { QuotaChip, styles, zh };\nexport { createRoot } from 'react-dom/client';\nexport { createElement, useState, useEffect, useCallback } from 'react';`,
      resolveDir: resolve('src'),
      loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'HP', jsx: 'automatic', nodePaths, logLevel: 'warning',
    plugins: [stubPrimitives],
  });

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
    await page.setContent('<style>:root{--dsw-alias-label-primary:#eee;--dsw-alias-label-secondary:#bbb;--dsw-alias-label-tertiary:#999;--dsw-alias-label-caption:#aaa;--dsw-alias-border-l2:#444;--dsw-alias-bg-layer-3:#29292c;--dsw-specific-menu:#29292c;--dsw-alias-interactive-bg-hover:#333;--dsw-alias-state-success-primary:#22c55e;--dsw-alias-state-warn-primary:#eab308;--dsw-alias-state-error-primary:#ef4444}body{margin:24px;background:#1b1b1b;color:#eee;font:14px -apple-system,sans-serif}#bar{display:flex;align-items:center;gap:12px;margin-top:240px}</style><div id="root"></div>');
    await page.addScriptTag({ content: 'window.require = () => ({});\n' + bundle.outputFiles[0].text });

    await page.evaluate(() => {
      const { createElement, createRoot, useState, HarnessSelect, HarnessModel, HarnessPermission, HarnessContext, styles, zh } = window.HP;
      document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
      const t = (key, params = {}) => Object.entries(params).reduce((text, [k, v]) => text.replaceAll('{' + k + '}', v), zh[key] ?? key);

      const harnessCatalog = [
        { id: 'dsh', label: 'DSH 原生', kind: 'dsh' },
        { id: 'codex', label: 'Codex', kind: 'codex' },
        { id: 'claude-code', label: 'Claude Code', kind: 'claude-code' },
        { id: 'ducc', label: 'Ducc', kind: 'claude-code' },
      ];
      const availableHarnesses = ['dsh', 'codex', 'claude-code', 'ducc'];
      const catalogs = {
        codex: {
          models: [{ id: 'gpt-5', label: 'GPT-5', resolved: null, thinkingOptionIds: ['low', 'high'] }],
          defaultModel: { id: 'gpt-5', label: 'GPT-5', resolved: null },
          thinkingOptions: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }], defaultThinkingOptionId: 'high',
          permissionModes: [
            { id: 'read-only', label: 'Read-only', dangerous: false },
            { id: 'workspace-write', label: 'Workspace access', dangerous: false },
            { id: 'agent', label: 'Auto review', dangerous: false },
            { id: 'agent-full-access', label: 'Full access', dangerous: true },
          ], defaultPermissionModeId: 'agent', configOptions: [], error: null,
        },
        'claude-code': {
          models: [
            { id: 'claude-sonnet-4-6[1m]', label: 'Sonnet 4.6', resolved: null, thinkingOptionIds: null },
            { id: 'dsh~deepseek~deepseek-chat', label: 'DeepSeek Chat', resolved: null, thinkingOptionIds: null },
            { id: 'dsh~zai-coding-cn~glm-4.7', label: 'GLM 4.7', resolved: null, thinkingOptionIds: null },
            { id: 'dsh~baidu-oneapi~GLM-5.3-Flash', label: 'GLM-5.3-Flash', resolved: null, thinkingOptionIds: null, billingMultiplier: 0.2 },
            { id: 'dsh~openai~gpt-4o', label: 'OpenAI Proxy', resolved: null, thinkingOptionIds: null },
          ],
          defaultModel: { id: 'claude-sonnet-4-6[1m]', label: 'Sonnet 4.6', resolved: null },
          thinkingOptions: [], defaultThinkingOptionId: null,
          permissionModes: [{ id: 'auto', label: '自动', dangerous: false }, { id: 'plan', label: '计划', dangerous: false }], defaultPermissionModeId: 'auto', configOptions: [], error: null,
        },
        ducc: {
          models: [{ id: 'claude-sonnet-4-6[1m]', label: 'Ducc Sonnet', resolved: null, thinkingOptionIds: null, billingMultiplier: 2.5 }],
          defaultModel: { id: 'claude-sonnet-4-6[1m]', label: 'Ducc Sonnet', resolved: null },
          thinkingOptions: [], defaultThinkingOptionId: null,
          permissionModes: [{ id: 'auto', label: '自动', dangerous: false }], defaultPermissionModeId: 'auto', configOptions: [], error: null,
        },
      };

      const sessions = {
        s1: { harness: 'codex', model: 'gpt-5', thinking: 'high', permission: 'read-only', usage: { contextUsedTokens: 80_000, contextWindowTokens: 200_000, totalTokens: 90_000 } },
        s2: { harness: 'dsh', model: null, thinking: null, permission: null, usage: null, nativeProvider: 'baidu-oneapi', nativeModel: 'GLM-5.3-Flash' },
      };
      const listeners = new Set();
      const notify = () => { for (const fn of listeners) fn(); };
      const providerListeners = { s1: new Set(), s2: new Set() };
      const modelProvider = id => ({
        get: () => sessions[id].nativeProvider ?? null,
        model: () => sessions[id].nativeModel ?? null,
        subscribe: fn => { providerListeners[id].add(fn); return () => providerListeners[id].delete(fn); },
      });

      const pendingSlow = [];
      let delayNextQuota = false;
      const quotaFor = id => {
        const s = sessions[id];
        if (s.harness === 'codex') return { kind: 'windows', source: 'codex', plan: 'plus', windows: [{ id: 'five_hour', label: 'five_hour', usedPercent: 30, resetsAt: null }] };
        if (s.harness === 'ducc') return { kind: 'balance', source: 'ducc', currency: 'CNY', total: '95.5', granted: '0', toppedUp: '95.5' };
        if (s.harness === 'claude-code') {
          if (s.model === 'dsh~deepseek~deepseek-chat') return { kind: 'balance', source: 'deepseek-official', currency: 'CNY', total: '55.00', granted: '5.00', toppedUp: '50.00' };
          if (s.model === 'dsh~zai-coding-cn~glm-4.7') return { kind: 'windows', source: 'zai-coding-cn', plan: 'Pro', windows: [{ id: 'five_hour', label: 'five_hour', usedPercent: 18, resetsAt: null }] };
          if (s.model === 'dsh~baidu-oneapi~GLM-5.3-Flash') return { kind: 'balance', source: 'baidu-oneapi', currency: 'CNY', total: '20.40', granted: '0', toppedUp: '20.40', multipliers: { 'GLM-5.3-Flash': 0.2, ignored: 9 }, selectedModel: 'GLM-5.3-Flash' };
          if (s.model === 'dsh~openai~gpt-4o') return null;
          return { kind: 'windows', source: 'claude-code', plan: 'max', windows: [{ id: 'five_hour', label: 'five_hour', usedPercent: 10, resetsAt: null }] };
        }
        if (s.nativeProvider === 'baidu-oneapi') return { kind: 'balance', source: 'baidu-oneapi', currency: 'CNY', total: '77.77', granted: '0', toppedUp: '77.77', multipliers: { 'GLM-5.3-Flash': 0.2 }, selectedModel: 'GLM-5.3-Flash' };
        return null;
      };

      const stateOf = id => ({
        harness: sessions[id].harness, availableHarnesses, harnessCatalog, locked: false,
        model: sessions[id].model, thinking: sessions[id].thinking, permission: sessions[id].permission,
        configs: {}, linked: [], linkedPaths: [], recoveryRequired: false, rewindRecoveryToken: null,
        rewindableTurns: [], editableTurns: [], supersededTurns: [],
      });

      const api = {
        useSessions: pick => pick({ byId: { s1: { running: false, blank: false, retainedBy: { mainView: 1 } }, s2: { running: false, blank: false, retainedBy: { mainView: 1 } } } }),
        read: async id => stateOf(id),
        select: async (id, harness) => {
          sessions[id].harness = harness;
          sessions[id].model = catalogs[harness]?.defaultModel?.id ?? null;
          sessions[id].thinking = catalogs[harness]?.defaultThinkingOptionId ?? null;
          sessions[id].permission = catalogs[harness]?.defaultPermissionModeId ?? null;
          sessions[id].usage = null;
          return stateOf(id);
        },
        models: async id => catalogs[sessions[id].harness] ?? { models: [], defaultModel: null, thinkingOptions: [], defaultThinkingOptionId: null, permissionModes: [], defaultPermissionModeId: null, configOptions: [], error: null },
        selectModel: async (id, model) => {
          sessions[id].model = model;
          window.__pickedModels.push(model);
          setTimeout(notify, 0);
          return stateOf(id);
        },
        selectThinking: async (id, thinking) => { sessions[id].thinking = thinking; return stateOf(id); },
        selectPermission: async (id, permission) => { window.__pickedPermission = sessions[id].permission = permission; return stateOf(id); },
        selectConfig: async id => stateOf(id),
        usage: async id => sessions[id].usage,
        quota: async id => {
          const val = quotaFor(id);
          if (delayNextQuota) {
            delayNextQuota = false;
            return new Promise(resolve => pendingSlow.push(() => resolve(val)));
          }
          return val;
        },
        viewing: async () => null,
        modelProvider,
        changed: () => { notify(); },
        subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
        secretStatus: async () => null, answerSecret: async () => ({ accepted: true }),
        recover: async id => stateOf(id), confirmRewind: async id => stateOf(id),
        t,
      };
      window.__pickedModels = [];
      window.__delayNextQuota = () => { delayNextQuota = true; };
      window.__flushSlowQuota = () => { while (pendingSlow.length) pendingSlow.shift()(); };

      function App() {
        const [sid, setSid] = useState('s1');
        window.__switchSid = setSid;
        return createElement('div', { id: 'bar' },
          createElement(HarnessSelect, { ...api, sessionId: sid }),
          createElement(HarnessPermission, { ...api, sessionId: sid, locked: false }),
          createElement(HarnessModel, { ...api, sessionId: sid, locked: false }),
          createElement(HarnessContext, { ...api, sessionId: sid }),
        );
      }
      createRoot(document.getElementById('root')).render(createElement(App));
    });

    const quotaBtn = page.getByRole('button', { name: '额度', exact: true });
    const harnessBtn = page.getByRole('button', { name: '选择 Harness', exact: true });
    const modelBtn = page.getByRole('button', { name: '选择 Harness 模型', exact: true });

    // 1. 初始 s1 (Codex)：显示 5 小时 70% + 40% 上下文环 + GPT-5
    await expect(quotaBtn).toContainText('5 小时 70%');
    await expect(page.getByRole('button', { name: /上下文已用 40%/ })).toBeVisible();
    await expect(modelBtn).toContainText('GPT-5');

    // 旧只读会话不自动提权，切换时只提供 Codex 客户端的三档。
    const permissionBtn = page.getByRole('button', { name: '权限模式' });
    await expect(permissionBtn).toHaveText('只读');
    await permissionBtn.click();
    await expect(page.locator('.hp-menu .hp-option-name')).toHaveText(['请求批准', '帮我批准', '完全访问权限']);
    assert.equal(await page.evaluate(() => window.__pickedPermission), undefined);
    for (const [name, id] of [['请求批准', 'workspace-write'], ['完全访问权限', 'agent-full-access'], ['帮我批准', 'agent']]) {
      await page.getByRole('menuitemradio', { name: new RegExp('^' + name) }).click();
      await expect(permissionBtn).toHaveText(name);
      assert.equal(await page.evaluate(() => window.__pickedPermission), id);
      await permissionBtn.click();
      await expect(page.getByRole('menuitemradio', { checked: true })).toContainText(name);
    }
    await permissionBtn.click();

    // 2. 切到 Claude Code：旧上下文环消失，额度切为 Claude 5 小时 90%，模型切为 Sonnet 4.6
    await harnessBtn.click();
    await page.getByRole('menuitemradio', { name: 'Claude Code' }).click();
    await expect(quotaBtn).toContainText('5 小时 90%');
    await expect(modelBtn).toContainText('Sonnet 4.6');
    await expect(page.getByRole('button', { name: /上下文已用/ })).toHaveCount(0);

    // 3. Claude Code 内连续切 4 个不同 Provider 模型，验证额度形态切换 + 倍率展示 + 慢请求竞态不覆写
    // 先把 DeepSeek 的额度标记为慢请求，再立刻切到 GLM 4.7（先返回），然后放行慢请求
    await page.evaluate(() => window.__delayNextQuota());
    await modelBtn.click();
    await page.getByRole('menuitem', { name: /模型/ }).click();
    await page.getByRole('menuitemradio', { name: /DeepSeek Chat/ }).click();
    await expect(modelBtn).toContainText('DeepSeek Chat');

    await modelBtn.click();
    await page.getByRole('menuitem', { name: /模型/ }).click();
    await page.getByRole('menuitemradio', { name: /GLM 4\.7/ }).click();
    await expect(quotaBtn).toContainText('5 小时 82%');
    // 放行迟到的 DeepSeek ¥55.00 响应：页面不能被旧余额覆写
    await page.evaluate(() => window.__flushSlowQuota());
    await page.waitForTimeout(80);
    await expect(quotaBtn).toContainText('5 小时 82%');

    // 切到百度 OneAPI 模型：菜单里显示 0.2× 且选择传原始模型 ID，余额面板只显示当前模型倍率
    await modelBtn.click();
    await page.getByRole('menuitem', { name: /模型/ }).click();
    const baiduOption = page.getByRole('menuitemradio', { name: /GLM-5\.3-Flash/ });
    await expect(baiduOption).toContainText('0.2×');
    await baiduOption.click();
    await expect(quotaBtn).toContainText('¥20.40');
    await quotaBtn.click();
    await expect(page.getByRole('dialog')).toContainText('GLM-5.3-Flash');
    await expect(page.getByRole('dialog')).not.toContainText('ignored');
    // 窄屏下弹窗不超出视口
    await page.setViewportSize({ width: 390, height: 760 });
    await page.waitForFunction(() => {
      const box = document.querySelector('.hp-panel')?.getBoundingClientRect();
      return box && box.left >= 0 && box.right <= innerWidth;
    });
    await quotaBtn.click();
    await page.setViewportSize({ width: 1000, height: 760 });
    assert.equal(await page.evaluate(() => window.__pickedModels.at(-1)), 'dsh~baidu-oneapi~GLM-5.3-Flash');

    // 切到无额度接口的 OpenAI Proxy：额度芯片干净消失，绝不残留 ¥20.40
    await modelBtn.click();
    await page.getByRole('menuitem', { name: /模型/ }).click();
    await page.getByRole('menuitemradio', { name: /OpenAI Proxy/ }).click();
    await expect(quotaBtn).toHaveCount(0);

    // 4. 切到自定义 Ducc：显示 ¥95.50 两位小数与 2.5× 倍率
    await harnessBtn.click();
    await page.getByRole('menuitemradio', { name: 'Ducc' }).click();
    await expect(quotaBtn).toContainText('¥95.50');

    // 5. 多会话隔离：切去 s2 (DSH 原生 + 百度 ¥77.77)，再切回 s1 (Ducc ¥95.50)，互不串台
    await page.evaluate(() => window.__switchSid('s2'));
    await expect(harnessBtn).toContainText('DSH 原生');
    await expect(quotaBtn).toContainText('¥77.77');
    await expect(modelBtn).toHaveCount(0);

    await page.evaluate(() => window.__switchSid('s1'));
    await expect(harnessBtn).toContainText('Ducc');
    await expect(quotaBtn).toContainText('¥95.50');
  } finally {
    await browser.close();
  }
});
