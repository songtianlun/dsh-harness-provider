import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { Context, Service } from '@deepseek-ai/cordis';
import Typert from '@deepseek-ai/dsh-typert-registry';
import { modelRef } from '../dist/acp-adapter.js';
import { HarnessService, inject } from '../dist/dsh.js';
import { dshModelId } from '../dist/claude-dsh-models.js';
import { defaultSettings } from '../dist/settings.js';
import { parseOneApiModelMetadata } from '../dist/oneapi-quota.js';

const available = {
  success: true,
  data: [
    { model: 'GLM-5.3-Flash', capability: { ratio: '0.2x' }, price_type: '高性价比模型', model_status: { status: 'yellow', updated_at: '2026-12-05 16:00:00' } },
    { model: 'GLM-5.3', capability: { ratio: '1.0x' }, model_status: { status: 'red' } },
    { model: 'gpt-6.1-sol-满血版', capability: { ratio: '0.1x' }, price_type: '高级模型', model_status: { status: 'green' } },
    { model: 'dsh~fixture', capability: { ratio: '5x' } },
  ],
};

test('模型元数据独立解析繁忙度与倍率，未知或无效状态降级为暂无数据', async () => {
  const { parseOneApiModelMetadata } = await import('../dist/oneapi-quota.js');
  const metadata = parseOneApiModelMetadata({ success: true, data: [
    ...['green', 'yellow', 'red', 'gray', 'future'].map(status => ({ model: status, model_status: { status, updated_at: '2026-12-05 16:00:00' } })),
    { model: 'missing', capability: { ratio: '0x' } }, { model: 'broken', model_status: 42 }, null,
  ] });
  assert.deepEqual([...metadata.statuses.values()].map(value => value.status), ['green', 'yellow', 'red', 'gray', 'gray', 'gray', 'gray']);
  assert.equal(metadata.statuses.get('yellow').updatedAt, '2026-12-05 16:00:00');
  assert.equal(metadata.multipliers.get('missing'), 0);
  assert.equal(metadata.multipliers.has('yellow'), false, '无倍率的模型仍能显示繁忙状态');
});

test('OneAPI 计费倍数取 capability.ratio，POST 查询，不从计费分类推算或把缺失值当作一倍', async () => {
  const { fetchOneApiModelMultipliers, parseOneApiModelMultipliers } = await import('../dist/oneapi-quota.js');
  const calls = [];
  const credentials = { baseURL: 'http://oneapi.example:8602', username: 'alice', token: 'fixture-token' };
  const rates = await fetchOneApiModelMultipliers(credentials, async (url, options) => {
    calls.push([url, options.method, options.headers.Authorization, options.body, options.redirect]);
    return { ok: true, json: async () => available };
  });
  assert.equal(rates.get('GLM-5.3-Flash'), 0.2);
  assert.equal(rates.get('GLM-5.3'), 1);
  assert.equal(rates.get('gpt-6.1-sol-满血版'), 0.1);
  assert.deepEqual(calls, [['http://oneapi.example:8602/openapi/v2/available_models', 'POST', 'Bearer fixture-token', '{}', 'error']]);
  assert.equal((await fetchOneApiModelMultipliers(null, () => assert.fail('没有凭据时不发请求'))).size, 0);

  const parsed = parseOneApiModelMultipliers({ success: true, data: [
    { model: 'free', capability: { ratio: '0x' } },
    { model: 'expensive', capability: { ratio: '10.2x' } },
    { model: 'missing', price_type: '高级模型' },
    { model: 'negative', capability: { ratio: '-1x' } },
    { model: 'text', capability: { ratio: '昂贵模型' } },
    { model: 'without-unit', capability: { ratio: '2' } },
    { model: 'overflow', capability: { ratio: `${'9'.repeat(400)}x` } },
    null,
  ] });
  assert.deepEqual([...parsed], [['free', 0], ['expensive', 10.2]]);
  assert.equal(parseOneApiModelMultipliers({ ...available, success: false }).size, 0);
  assert.equal(parseOneApiModelMultipliers({ success: true, data: null }).size, 0);
  await assert.rejects(fetchOneApiModelMultipliers(credentials, async () => ({ ok: false, status: 503 })), /HTTP 503/);
  await assert.rejects(fetchOneApiModelMultipliers(credentials, async () => ({ ok: true, json: async () => ({ ...available, success: false }) })), /无有效模型目录/);
});

test('ducc 与 ducx 无运行凭据时使用模型配置 Key 补充倍率，共享缓存且查询失败不阻断模型选择', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-model-billing-'));
  const ctx = new Context();
  let calls = 0, failing = false, credentials, settings = defaultSettings();
  const server = createServer(async (request, response) => {
    calls++;
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/openapi/v2/available_models');
    assert.match(request.headers.authorization, /^Bearer fixture-/);
    let body = '';
    for await (const chunk of request) body += chunk;
    assert.equal(body, '{}');
    response.writeHead(failing ? 503 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(available));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  credentials = { baseURL: `http://127.0.0.1:${server.address().port}`, username: 'alice', token: 'fixture-one' };
  const agent = { id: 'bound', status: 'idle', inbox: { nextTurn: [], nextStep: [] },
    session: { header: { cwd: root }, snapshotEvents: () => [] } };
  class Commands extends Service {
    constructor(scope) { super(scope, 'sessionController'); }
    async resolveAgent() { return { agent }; }
    async prompt() {} async fork() {} async selectModel() {} updateQueue() {}
  }
  const nativeModels = [
    { ref: { id: 'GLM-5.3-Flash' }, label: 'GLM-5.3-Flash', resolvedModelLabel: '原模型说明' },
    // 名称含中文时适配器把 ID 编成 b64.…（与真实 ducx 目录一致）；倍数按还原后的模型名匹配。
    { ref: modelRef('gpt-6.1-sol-满血版'), label: '6.1 Sol 满血版' },
    // ducc（Claude Code）模型带 [1m] 上下文后缀，网关目录只列出基础模型名。
    { ref: modelRef('GLM-5.3[1m]'), label: 'GLM-5.3' },
    { ref: { id: 'unknown' }, label: '未知倍数模型' },
    { ref: { id: 'dsh~fixture' }, label: '外部模型 (DSH)' },
  ];
  const adapter = { isInstalled: () => true, async inspect() {
    return { status: 'ready', capabilities: {}, catalog: { models: nativeModels, thinkingOptions: [],
      defaultModel: { id: 'GLM-5.3-Flash' } } };
  }, async close() {} };
  const probe = { credentials: async () => null };
  try {
    await ctx.plugin(Typert); await ctx.plugin(Commands);
    ctx.provide('agents', { get: () => agent }); ctx.provide('sessions', {});
    ctx.provide('userQuestions', {}); ctx.provide('sessionProjections', { stateOf: () => undefined });
    ctx.provide('attachments', {}); ctx.provide('fileUploads', {});
    await ctx.plugin({ inject, apply(scope) {
      new HarnessService(scope, root, { ducx: adapter, ducc: adapter, codex: adapter }, () => settings, {
        ducx: { label: 'ducx', kind: 'codex', oneApiQuota: probe },
        ducc: { label: 'ducc', kind: 'claude-code', oneApiQuota: probe },
      });
    } });
    ctx.harness.nativeRoute = async provider => {
      assert.equal(provider, 'baidu-oneapi');
      return credentials ? { baseURL: credentials.baseURL + '/v1', apiKey: credentials.token } : null;
    };
    ctx.harness.baiduCredentials = async () => null;
    const models = harness => ctx.harness.dispatchModels({ harness });
    const result = await models('ducx');
    assert.equal(result.models[0].billingMultiplier, 0.2, '截图中的 GLM 模型必须显示网关实际计费倍数');
    assert.equal(result.models[0].resolved, '原模型说明');
    assert.deepEqual(result.models[0].modelStatus, { status: 'yellow', updatedAt: '2026-12-05 16:00:00' });
    assert.equal(result.models[1].billingMultiplier, 0.1, '使用还原后的模型名匹配，显示名称可以不同');
    assert.equal(result.models[2].billingMultiplier, 1, 'ducc 带 [1m] 上下文后缀的模型名能匹配网关倍率');
    assert.deepEqual(result.models.slice(1, 3).map(model => model.modelStatus.status), ['green', 'red'], '状态也按还原后的精确模型名匹配');
    assert.equal(result.models[3].billingMultiplier, undefined);
    assert.equal(result.models[4].billingMultiplier, undefined, 'DSH 模型不使用 OneAPI 倍数');
    assert.equal(result.defaultModel.label, 'GLM-5.3-Flash', '计费信息不改变模型名称或选择 ID');
    await Promise.all([models('ducx'), models('ducc')]);
    assert.equal(calls, 1, '同网关账号的 ducc 和 ducx 共用模型倍数查询缓存');
    assert.ok((await models('codex')).models.every(model => model.billingMultiplier === undefined));
    assert.equal(calls, 1, '未启用 OneAPI 的 Harness 不查倍率');

    credentials = null;
    assert.ok((await models('ducx')).models.every(model => model.billingMultiplier === undefined));
    assert.equal(calls, 1, '模型配置 Key 缺失时不沿用旧 Key 的倍数');
    credentials = { baseURL: `http://127.0.0.1:${server.address().port}`, username: 'alice', token: 'fixture-two' };
    assert.equal((await models('ducx')).models[0].billingMultiplier, 0.2);
    assert.equal(calls, 2, '模型配置 Key 改变后重新查询');

    failing = true; credentials = { ...credentials, token: 'fixture-failure' };
    const failed = await models('ducx');
    assert.equal(failed.error, null);
    assert.equal(failed.models.length, nativeModels.length);
    assert.ok(failed.models.every(model => model.billingMultiplier === undefined));
    assert.ok(failed.models.slice(0, 4).every(model => model.modelStatus?.status === 'gray'), '查询失败不能显示过期的正常状态');
    assert.equal(failed.models[4].modelStatus, undefined, '其它提供商不显示百度模型状态');
    failing = false;
    assert.equal((await models('ducx')).models[0].billingMultiplier, 0.2);
    assert.equal(calls, 4, '失败请求不缓存，下一次打开模型菜单可以恢复');
    settings = { ...settings, catalogCacheSeconds: 0 };
    credentials = { ...credentials, token: 'fixture-no-cache' };
    await models('ducx'); await models('ducx');
    assert.equal(calls, 6, '模型目录缓存有效期为零时，每次读取重新查询倍数');
    assert.equal(nativeModels[0].label, 'GLM-5.3-Flash');
  } finally {
    await ctx.fiber.dispose();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await rm(root, { recursive: true, force: true });
  }
});

test('百度提供商在原生会话和外部目录复用运行账号，凭据消失后不显示旧余额', async t => {
  const h = Object.create(HarnessService.prototype);
  let credentials = { baseURL: 'https://example.test', username: 'alice', token: 'fixture-token' };
  h.baiduCredentials = async () => credentials;
  let modelKey = 'configured-model-key';
  h.nativeRoute = async () => modelKey ? { baseURL: 'https://example.test/v1', apiKey: modelKey } : null;
  h.agent = async () => ({ session: { requestHeader: () => ({ config: { provider: 'baidu-oneapi' } }) } });
  h.bindings = { read: async () => undefined };
  h.ctx = { get: key => key === 'sessionProjections' ? { stateOf: () => ({ pending: { provider: 'baidu-oneapi', model: 'GLM-5.3-Flash' } }) } : undefined };
  h.modelMetadata = new Map(); h.quotas = new Map(); h.settings = defaultSettings;
  h.adapters = { codex: {} }; h.registryMetadata = {};
  h.inspection = async () => ({ catalog: { models: ['baidu-oneapi', 'other'].map(p => ({
    ref: { id: dshModelId(p, 'GLM-5.3-Flash') }, label: p })), thinkingOptions: [] } });
  let remaining = 12;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).endsWith('/available_models')) {
      return init.headers.Authorization === 'Bearer configured-model-key'
        ? new Response(JSON.stringify(available)) : new Response('{}', { status: 401 });
    }
    assert.equal(init.headers.Authorization, 'Bearer fixture-token');
    return new Response(JSON.stringify({ success: true, data: { remaining_quota: remaining } }));
  });
  h.agent = async () => ({ session: { requestHeader: () => ({ config: { provider: 'zai-coding-cn' } }) } });
  const balance = await h.quota({ sessionId: 'native', provider: 'baidu-oneapi' });
  h.agent = async () => ({ session: { requestHeader: () => ({ config: { provider: 'baidu-oneapi' } }) } });
  assert.equal(balance?.total, '12');
  assert.equal(balance.selectedModel, 'GLM-5.3-Flash');
  assert.equal(balance?.multipliers['GLM-5.3-Flash'], 0.2);
  assert.deepEqual(balance.modelStatuses['GLM-5.3-Flash'], { status: 'yellow', updatedAt: '2026-12-05 16:00:00' });
  h.quotas.clear(); remaining = undefined;
  assert.equal((await h.quota({ sessionId: 'native' })).kind, 'multipliers');
  h.agent = async () => ({ session: { header: { cwd: '/tmp' } } });
  h.bindings.readDefaults = async () => ({});
  const catalog = await h.dispatchModels({ harness: 'codex' });
  assert.deepEqual(catalog.models.map(m => m.billingMultiplier), [0.2, undefined]);
  assert.deepEqual(catalog.models.map(m => m.modelStatus?.status), ['yellow', undefined]);
  credentials = null;
  h.bindings.read = async () => ({ harness: 'codex', model: { id: dshModelId('baidu-oneapi', 'GLM-5.3-Flash') } });
  h.usesDshModels = () => true;
  assert.equal((await h.quota({ sessionId: 'native' })).kind, 'multipliers', '没有 Ducc 登录时仍能用模型 Key 查询倍率');
  modelKey = null;
  assert.equal(await h.quota({ sessionId: 'native' }), null);
});

test('百度原生与 Harness 外部模型用完整目录补齐倍率，账号倍率优先且补全失败不影响已有倍率', async t => {
  const h = Object.create(HarnessService.prototype);
  h.baiduCredentials = async () => ({ baseURL: 'https://baidu.test', username: 'alice', token: 'login' });
  h.nativeRoute = async () => ({ baseURL: 'https://baidu.test/v1', apiKey: 'model-key' });
  h.agent = async () => ({ session: { header: { cwd: '/tmp' }, requestHeader: () => ({ config: { provider: 'baidu-oneapi' } }) } });
  h.bindings = { read: async () => undefined, readDefaults: async () => ({}) };
  h.ctx = { get: key => key === 'sessionProjections' ? { stateOf: () => ({ pending: { provider: 'baidu-oneapi', model: 'ERNIE-Light-DT-1.0' } }) } : undefined };
  h.modelMetadata = new Map(); h.quotas = new Map(); h.settings = defaultSettings;
  h.adapters = { codex: {} }; h.registryMetadata = {};
  h.inspection = async () => ({ catalog: { models: [
    ['baidu-oneapi', 'ERNIE-Light-DT-1.0'], ['baidu-oneapi', 'Kimi-K2.7-Code'], ['baidu-oneapi', 'unknown'], ['other', 'ERNIE-Light-DT-1.0'],
  ].map(([provider, id]) => ({ ref: { id: dshModelId(provider, id) }, label: id })), thinkingOptions: [] } });
  let supplements = 0, accountRequests = 0;
  // 账号目录额外列出 ERNIE-Light-DT-1.0（不带倍率和状态），它的倍率仍由完整目录补齐。
  let directory = { ...available, data: [...available.data, { model: 'ERNIE-Light-DT-1.0' }] };
  h.comateModelMetadata = async () => { supplements++; return { statuses: new Map([['Kimi-K2.7-Code', { status: 'red' }]]), multipliers: new Map([
    ['ERNIE-Light-DT-1.0', 0.5], ['Kimi-K2.7-Code', 1], ['GLM-5.3-Flash', 9],
  ]) }; };
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).endsWith('/available_models')) { accountRequests++; return new Response(JSON.stringify(directory)); }
    return new Response(JSON.stringify({ success: true, data: { remaining_quota: 12 } }));
  });
  const quota = await h.quota({ sessionId: 'native' });
  assert.equal(quota.multipliers['ERNIE-Light-DT-1.0'], 0.5);
  assert.equal(quota.multipliers['Kimi-K2.7-Code'], 1);
  assert.equal(quota.modelStatuses['Kimi-K2.7-Code'].status, 'red');
  assert.equal(quota.multipliers['GLM-5.3-Flash'], 0.2, '不能用全量目录覆盖账号明确返回的倍率');
  const catalog = await h.dispatchModels({ harness: 'codex' });
  assert.deepEqual(catalog.models.map(model => model.billingMultiplier), [0.5, undefined], '账号目录没有的 Kimi-K2.7-Code 和 unknown 不展示');
  assert.deepEqual(catalog.models.map(model => model.id), [dshModelId('baidu-oneapi', 'ERNIE-Light-DT-1.0'), dshModelId('other', 'ERNIE-Light-DT-1.0')], '其它提供商的同名模型不受影响');
  assert.equal(supplements, 1); assert.equal(accountRequests, 1, '两个菜单共享倍率缓存');
  directory = { success: true, data: [] }; h.modelMetadata.clear();
  assert.equal((await h.dispatchModels({ harness: 'codex' })).models.length, 4, '空目录说明不了哪些模型缺席，不能把全部模型当作缺席');
  directory = available; h.modelMetadata.clear();
  h.comateModelMetadata = async () => { throw new Error('目录暂不可用'); };
  const fallback = await h.quota({ sessionId: 'native' });
  assert.equal(fallback.multipliers['GLM-5.3-Flash'], 0.2);
  assert.equal(fallback.multipliers['ERNIE-Light-DT-1.0'], undefined);
  h.modelMetadata.clear();
  t.mock.method(globalThis, 'fetch', async url => new Response(JSON.stringify(String(url).endsWith('/available_models')
    ? { success: true, data: [{ model: 'only-status', model_status: { status: 'red' } }] }
    : { success: true, data: { remaining_quota: 12 } })));
  const statusOnly = await h.quota({ sessionId: 'native' });
  assert.deepEqual(statusOnly.multipliers, {});
  assert.equal(statusOnly.modelStatuses['only-status'].status, 'red', '没有倍率时仍向原生菜单提供状态');
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 503 }));
  h.modelMetadata.clear();
  assert.equal((await h.dispatchModels({ harness: 'codex' })).models.length, 4, '目录读取失败时保留全部模型');
});

test('默认模型不在选项列表时仍显示它的 ID', async () => {
  const h = Object.create(HarnessService.prototype);
  h.bindings = { read: async () => undefined, readDefaults: async () => ({}) };
  h.ctx = { get: () => undefined };
  h.modelMetadata = new Map(); h.quotas = new Map(); h.settings = defaultSettings;
  h.adapters = { codex: {} }; h.registryMetadata = {};
  h.inspection = async () => ({ catalog: { models: [{ ref: { id: 'listed' }, label: 'Listed' }], defaultModel: { id: 'configured' }, thinkingOptions: [] } });
  // Ducx 配置的模型不在 Comate 目录时不会被补进列表，界面仍要说明默认用哪个模型。
  assert.deepEqual((await h.dispatchModels({ harness: 'codex' })).defaultModel, { id: 'configured', label: 'configured', resolved: null });
});

test('账号目录缺席的百度模型：会话菜单保留已绑定模型，派发列表与启动校验不再提供', async t => {
  const h = Object.create(HarnessService.prototype);
  h.baiduCredentials = async () => ({ baseURL: 'https://baidu.test', username: 'alice', token: 'login' });
  h.nativeRoute = async () => ({ baseURL: 'https://baidu.test/v1', apiKey: 'model-key' });
  h.agent = async () => ({ session: { header: { cwd: '/tmp' } } });
  h.bindings = { read: async () => undefined, readDefaults: async () => ({}) };
  h.ctx = { get: () => undefined };
  h.modelMetadata = new Map(); h.quotas = new Map(); h.settings = () => ({ ...defaultSettings(), dispatchModels: { codex: { model: dshModelId('baidu-oneapi', 'Kimi-K2.7-Code') } } });
  h.adapters = { codex: {} }; h.registryMetadata = {}; h.runner = { live: new Map() };
  const listed = dshModelId('baidu-oneapi', 'GLM-5.3-Flash'), retired = dshModelId('baidu-oneapi', 'Kimi-K2.7-Code');
  h.inspection = async () => ({ catalog: { models: [listed, retired].map(id => ({ ref: { id }, label: id })), defaultModel: { id: listed }, thinkingOptions: [] } });
  h.comateModelMetadata = async () => parseOneApiModelMetadata(null);
  t.mock.method(globalThis, 'fetch', async url => new Response(JSON.stringify(String(url).endsWith('/available_models') ? available : { success: true, data: {} })));
  // 菜单：目录里有 GLM-5.3-Flash，Kimi-K2.7-Code 不展示；会话已绑定它时仍显示。
  assert.deepEqual((await h.dispatchModels({ harness: 'codex' })).models.map(model => model.id), [listed]);
  h.bindings.read = async () => ({ harness: 'codex', model: { id: retired } });
  assert.deepEqual((await h.models({ sessionId: 'bound' })).models.map(model => model.id), [listed, retired], '会话已绑定的模型仍显示');
  h.bindings.read = async () => undefined;
  // Lead 的派发列表与菜单一致。
  assert.deepEqual((await h.delegationModels('lead')).codex.models.map(model => model.id), [listed], '派发列表不再提供缺席模型');
  // 启动校验：显式指定缺席模型报错，派发设置里保存的缺席模型退回默认。
  await assert.rejects(h.startingModel('codex', '/tmp', { model: retired }), /没有模型/);
  assert.deepEqual(await h.startingModel('codex', '/tmp', {}, true), { model: undefined, thinking: undefined });
});

test('默认模型被账号目录过滤隐藏时不再返回', async t => {
  const h = Object.create(HarnessService.prototype);
  h.baiduCredentials = async () => ({ baseURL: 'https://baidu.test', username: 'alice', token: 'login' });
  h.nativeRoute = async () => ({ baseURL: 'https://baidu.test/v1', apiKey: 'model-key' });
  h.bindings = { read: async () => undefined, readDefaults: async () => ({}) };
  h.ctx = { get: () => undefined };
  h.modelMetadata = new Map(); h.quotas = new Map(); h.settings = defaultSettings;
  h.adapters = { codex: {} }; h.registryMetadata = {};
  const retired = dshModelId('baidu-oneapi', 'Kimi-K2.7-Code');
  h.inspection = async () => ({ catalog: { models: [{ ref: { id: retired }, label: 'Kimi-K2.7-Code' }], defaultModel: { id: retired }, thinkingOptions: [] } });
  h.comateModelMetadata = async () => parseOneApiModelMetadata(null);
  t.mock.method(globalThis, 'fetch', async url => new Response(JSON.stringify(String(url).endsWith('/available_models') ? available : { success: true, data: {} })));
  // 默认模型仍能调用时，界面不能把它当作默认。
  assert.equal((await h.dispatchModels({ harness: 'codex' })).defaultModel, null);
});

test('百度完整倍率补全不向其它网关发送 Comate 认证', async t => {
  const h = Object.create(HarnessService.prototype);
  h.baiduCredentials = async () => ({ baseURL: 'https://comate.test', username: 'alice', token: 'login' });
  t.mock.method(globalThis, 'fetch', () => assert.fail('不同网关不应发起补全请求'));
  assert.equal((await h.comateModelMetadata({ baseURL: 'https://other.test', username: '', token: 'key' })).statuses.size, 0);
  h.baiduCredentials = async () => null;
  assert.equal((await h.comateModelMetadata({ baseURL: 'https://comate.test', username: '', token: 'key' })).statuses.size, 0);
});

test('构建后的模型菜单显示计费倍数和 DSH Provider，选择时仍使用原始模型 ID', async () => {
  const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
  const runtime = await build({ stdin: { contents: `
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as JSX from 'react/jsx-runtime';
import { createRoot } from 'react-dom/client';
const modules = { react: React, 'react-dom': ReactDOM, 'react/jsx-runtime': JSX };
const text = (key, params) => ({ model: '选择 Harness 模型', menuModel: '模型', billingMultiplier: '计费 ' + params?.value, 'modelStatus.green': '正常', 'modelStatus.yellow': '繁忙', 'modelStatus.red': '不稳定', 'modelStatus.gray': '暂无繁忙度数据', modelStatusUpdated: '更新于 ' + params?.value }[key] ?? key);
window.__ModuleLoader__ = { load({ factory }) { window.client = factory(name => modules[name] ?? {}); } };
window.mountNativeLabels = () => {
  createRoot(document.querySelector('#native-root')).render(React.createElement('div', { role: 'menu' },
    ...[
      { provider: { id: 'baidu-oneapi' }, model: { id: 'ERNIE-Light-DT-1.0', name: 'ERNIE-Light-DT-1.0' }, placement: 'option' },
      { provider: { id: 'baidu-oneapi' }, model: { id: 'Kimi-K2.7-Code', name: 'Kimi-K2.7-Code' }, placement: 'option' },
      { provider: { id: 'baidu-oneapi' }, model: { id: 'unknown', name: '未知模型' }, placement: 'option' },
      { provider: { id: 'zai-coding-cn' }, model: { id: 'GLM-5.4', name: 'GLM-5.4' }, placement: 'option' },
    ].map(props => React.createElement('div', { role: 'menuitem', key: props.model.id },
      React.createElement(window.client.NativeModelLabel, { ...props, sessionId: 'bound',
        readQuota: async () => ({ kind: 'balance', multipliers: { 'ERNIE-Light-DT-1.0': 0.5, 'Kimi-K2.7-Code': 1 }, modelStatuses: { 'ERNIE-Light-DT-1.0': { status: 'green' }, 'Kimi-K2.7-Code': { status: 'yellow' } } }),
        resolveText: text => text, t: text })))));
};
let harnessRoot;
window.mountModel = (catalog, harness = 'ducx') => {
  window.catalog = catalog;
  let state = { harness, model: 'gpt-6.1-sol-满血版', thinking: null, configs: {}, recoveryRequired: false };
  (harnessRoot ??= createRoot(document.querySelector('#root'))).render(React.createElement(window.client.HarnessModel, {
    key: harness, sessionId: 'bound', locked: false, useSessions: pick => pick({ byId: { bound: { running: false } } }),
    read: async () => state, models: async () => catalog, subscribe: () => () => {},
    selectModel: async (_, model) => { window.selectedModel = model; return state = { ...state, model }; },
    selectThinking: async () => state, selectConfig: async () => state,
    t: text,
  }));
};`, resolveDir: resolve('.'), loader: 'js' }, bundle: true, write: false, platform: 'browser', format: 'iife',
    alias: { react: require.resolve('react'), 'react/jsx-runtime': require.resolve('react/jsx-runtime'),
      'react-dom': require.resolve('react-dom'), 'react-dom/client': require.resolve('react-dom/client') } });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 640 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent(`<style>
:root{--dsw-alias-label-primary:#eee;--dsw-alias-label-secondary:#ccc;--dsw-alias-label-tertiary:#aaa;--dsw-alias-border-l2:#444;--dsw-specific-menu:#303135;--dsw-alias-interactive-bg-hover:#444;--dsw-alias-border-l1:#444}
body{margin:24px;background:#202124;color:#eee;font:14px sans-serif}#root{position:fixed;right:24px;bottom:32px}
</style><div id="root"></div>`);
    await page.addScriptTag({ content: runtime.outputFiles[0].text });
    await page.addScriptTag({ content: await readFile('dist/client.js', 'utf8') });
    await page.evaluate(async supplemental => {
      await window.client.apply({ effect: execute => execute(), inject() {},
        remote: { $mount: async () => () => {} }, locale: { register: () => () => {} } });
      window.mountModel({
        models: [
          ...supplemental,
          { id: 'GLM-5.3-Flash', label: 'GLM-5.3-Flash', resolved: 'GLM-5 系列原生多模态模型，支持复杂编码任务。', billingMultiplier: 0.2, modelStatus: { status: 'yellow', updatedAt: '2026-12-05 16:00:00' } },
          { id: 'GLM-5.3', label: 'GLM-5.3', resolved: '适用于复杂编码任务', billingMultiplier: 1, modelStatus: { status: 'red' } },
          { id: 'gpt-6.1-sol-满血版', label: '6.1 Sol 满血版', resolved: '高性能模型，专注复杂编程与 Agent 工作流。', billingMultiplier: 0.1, modelStatus: { status: 'green' } },
          { id: 'long-model', label: '非常长的模型名称用来确认窄屏中不会挤掉计费倍数', resolved: null, billingMultiplier: 10.2 },
          { id: 'unknown', label: '未知倍数模型', resolved: '接口未提供计费倍数', modelStatus: { status: 'gray' } },
        ],
        defaultModel: { id: 'gpt-6.1-sol-满血版', label: '6.1 Sol 满血版' },
        thinkingOptions: [], configOptions: [], error: null,
      });
    }, [
      { id: dshModelId('baidu-oneapi', 'ERNIE-Light-DT-1.0'), label: 'ERNIE-Light-DT-1.0', resolved: 'baidu-oneapi (DSH) · ERNIE-Light-DT-1.0', billingMultiplier: 0.5 },
      { id: dshModelId('baidu-oneapi', 'Kimi-K2.7-Code'), label: 'Kimi-K2.7-Code', resolved: 'baidu-oneapi (DSH) · Kimi-K2.7-Code', billingMultiplier: 1 },
    ]);
    await mkdir('.cache', { recursive: true });
    const providerHints = ['baidu-oneapi (DSH) · ERNIE-Light-DT-1.0', 'baidu-oneapi (DSH) · Kimi-K2.7-Code'];
    for (const width of [900, 414]) {
      await page.setViewportSize({ width, height: 640 });
      await page.locator('.hp-chip').click();
      await page.locator('.hp-menu .hp-cell').first().click();
      await expect(page.getByRole('menuitemradio', { name: /ERNIE-Light-DT-1.0.*计费 0.5×/ })).toBeVisible();
      await expect(page.getByRole('menuitemradio', { name: /Kimi-K2.7-Code.*计费 1×/ })).toBeVisible();
      await expect(page.getByRole('menuitemradio', { name: /GLM-5.3-Flash.*计费 0.2×/ })).toBeVisible();
      await expect(page.locator('.hp-option-hint'), 'Ducx 只显示 DSH Provider，不显示 Comate 原生模型说明').toHaveText(providerHints);
      await expect(page.getByRole('menuitemradio', { name: /6.1 Sol 满血版.*计费 0.1×/ })).toBeVisible();
      await expect(page.getByRole('menuitemradio', { name: /未知倍数模型/ }).locator('.hp-option-billing')).toHaveCount(0);
      await expect(page.getByRole('img', { name: '繁忙', exact: true })).toHaveAttribute('title', '繁忙 · 更新于 2026-12-05 16:00:00');
      for (const status of ['green', 'yellow', 'red', 'gray']) await expect(page.locator('.hp-model-status[data-status=' + status + ']')).toBeVisible();
      assert.equal(await page.locator('.hp-option-billing').evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth)), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.locator('.hp-menu').screenshot({ path: resolve(`.cache/ducx-model-provider-${width === 414 ? 'mobile' : 'desktop'}.png`) });
      await page.keyboard.press('Escape');
    }
    await page.locator('.hp-chip').click();
    await page.locator('.hp-menu .hp-cell').first().click();
    await page.getByRole('menuitemradio', { name: /GLM-5.3-Flash.*计费 0.2×/ }).click();
    assert.equal(await page.evaluate(() => window.selectedModel), 'GLM-5.3-Flash');
    await expect(page.locator('.hp-chip-label')).toHaveText('GLM-5.3-Flash');
    for (const harness of ['ducc', 'codex']) {
      await page.evaluate(harness => window.mountModel(window.catalog, harness), harness);
      await page.locator('.hp-chip').click();
      await page.locator('.hp-menu .hp-cell').first().click();
      await expect(page.getByRole('menuitemradio', { name: /GLM-5.3-Flash.*计费 0.2×/ })).toBeVisible();
      if (harness === 'ducc') {
        await expect(page.locator('.hp-option-hint'), 'Ducc 同样只显示 DSH Provider').toHaveText(providerHints);
        await page.locator('.hp-menu').screenshot({ path: resolve('.cache/ducc-model-provider-mobile.png') });
      } else await expect(page.locator('.hp-option-hint')).toHaveCount(6);
      await page.keyboard.press('Escape');
    }
    await page.setViewportSize({ width: 414, height: 640 });
    await page.evaluate(() => { document.body.innerHTML = '<style>body{background:#26272a;color:#eee;font:16px sans-serif} [role=menuitem]{padding:16px;width:300px}</style><div id="native-root"></div>'; });
    await page.evaluate(() => window.mountNativeLabels());
    await expect(page.getByRole('menuitem', { name: /ERNIE-Light-DT-1.0.*计费 0.5×/ })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /Kimi-K2.7-Code.*计费 1×/ })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /暂无繁忙度数据.*未知模型/ })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'GLM-5.4', exact: true })).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await expect(page.getByRole('img', { name: '正常', exact: true })).toBeVisible();
    await expect(page.getByRole('img', { name: '繁忙', exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'GLM-5.4', exact: true }).locator('.hp-model-status')).toHaveCount(0);
    await page.screenshot({ path: resolve('.cache/comate-native-rates-mobile.png') });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
