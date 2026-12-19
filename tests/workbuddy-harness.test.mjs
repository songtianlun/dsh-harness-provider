import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AcpAdapter } from '../dist/acp-adapter.js';
import * as profiles from '../dist/acp-profiles.js';
import { ClaudeDshModels, dshModelId, dshThinkingId } from '../dist/claude-dsh-models.js';
import { BUILTIN_EXTERNAL_HARNESSES, CUSTOM_HARNESS_ID_PATTERN } from '../dist/contracts.js';

const value = result => { assert.equal(result.ok, true, JSON.stringify(result)); return result.value; };
const model = { id: dshModelId('test', 'chat') };
const thinking = dshThinkingId('test', 'chat', 'high');
function gateway(requests) {
  return new ClaudeDshModels({
    listProviders: () => [{ id: 'test', name: '测试' }],
    listModels: async () => [{ id: 'chat', name: '本机测试' }],
    resolveModelInfo: async (provider, id) => ({ provider, id, name: '本机测试', context: { contextWindow: 64000 },
      reasoning: { efforts: [{ id: 'high', name: '高' }] } }),
    async *stream(options) {
      requests.push(options);
      if (JSON.stringify(options.messages).includes('模拟服务商错误')) {
        yield { type: 'finish', reason: { kind: 'error', failure: { status: 400, code: 'wb-test-failed' } } };
        return;
      }
      if (JSON.stringify(options.messages).includes('验证拒绝写入') && !options.messages.some(m => m.role === 'tool')) {
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call_write', name: 'Write',
          arguments: JSON.stringify({ file_path: 'denied.txt', content: '不能写入' }) } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'text-delta', index: 0, text: '本机回复' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '本机回复' } };
      yield { type: 'usage', usage: { inputTokens: 15, outputTokens: 4 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  });
}

const product = {
  authentication: { type: 'custom-token', attributes: { token: 'local-test' } },
  agents: [{ name: 'cli', tools: ['Read', 'Write', 'Glob', 'Grep'], tags: ['cli', 'default', 'model:craft'], instructions: 'test', description: 'test', modelTags: ['craft'],
    models: ['auto', 'max-model', 'flash-sg', 'flash', 'astra'] }],
  applicationName: 'workbuddy-ai', dataFolderName: '.workbuddy-ai', productName: 'WorkBuddy AI',
  models: [
    { id: 'auto', name: 'Fast', credits: 'x0.15', isDefault: true },
    { id: 'max-model', name: 'Max', credits: 'x1.33 credits' },
    { id: 'flash-sg', name: 'Flash', credits: 'x0.11' },
    { id: 'flash', name: 'Flash', credits: 'x0.00' },
    { id: 'astra', name: 'Astra', credits: 'x4.34' },
  ],
  modelPromotions: [{ enabled: true, kind: 'discount', modelIds: ['flash'], discount: { discountedCredits: '0x', factor: 0 },
    schedule: { validFrom: '2020-01-01T00:00:00Z', validUntil: '2100-01-01T00:00:00Z' } }],
  modelTiers: [{ enabled: true, accessMode: 'paywall', badge: { label: 'Pro Only' }, modelIds: ['astra'] }],
};
async function snapshot(dir, data = product, name = 'desktop') {
  const path = join(dir, 'product-snapshots', 'acc-product-config-v3-' + name + '.json');
  await mkdir(join(dir, 'product-snapshots'), { recursive: true });
  await writeFile(path, JSON.stringify(data));
  return path;
}

test('WorkBuddy 只使用桌面产品与配置，隔离 shell 中的 CodeBuddy 配置', async t => {
  assert.ok(BUILTIN_EXTERNAL_HARNESSES.includes('workbuddy'));
  assert.equal(CUSTOM_HARNESS_ID_PATTERN.test('workbuddy'), false);
  assert.equal(profiles.workbuddyProfile(undefined, { WORKBUDDY_BIN: '/missing/workbuddy' }).isInstalled(), false);
  const home = await mkdtemp(join(tmpdir(), 'wb-product-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, '.workbuddy-ai');
  const raw = { HOME: home, DSH_DISCUSSION_READ_ONLY: '1', CODEBUDDY_CONFIG_DIR: '/wrong',
    CODEBUDDY_BASE_URL: 'https://invalid.example', CODEBUDDY_API_KEY: 'wrong', CODEBUDDY_MODEL: 'balanced-model',
    ACC_PRODUCT_CONFIG_PATH: '/wrong', ACC_PRODUCT_CONFIG_V3: 'wrong' };
  const profile = profiles.workbuddyProfile();
  await snapshot(dir, { ...product, applicationName: 'codebuddy' }, 'other');
  await snapshot(dir, { ...product, agents: [{ name: 'cli', models: ['balanced-model'] }], models: [{ id: 'balanced-model', name: 'Balanced' }] }, 'fallback');
  assert.throws(() => profile.spawn(raw), /WorkBuddy/);
  const path = await snapshot(dir);
  const wrong = { ...raw, WORKBUDDY_BIN: process.execPath };
  assert.equal(profiles.workbuddyProfile(undefined, wrong).isInstalled(), false);
  assert.throws(() => profile.spawn(wrong), /WorkBuddy/);
  const { args, env, nativeModels } = profile.spawn(raw, '仅系统说明');
  assert.equal(env.ACC_PRODUCT_CONFIG_PATH, path);
  assert.equal(env.CODEBUDDY_CONFIG_DIR, dir);
  assert.equal(env.WORKBUDDY_CONFIG_DIR, dir);
  assert.equal(env.CODEBUDDY_PROJECT_CONFIG_DIR, '.workbuddy-ai');
  assert.equal(env.CODEBUDDY_HOST, 'workbuddy-desktop');
  for (const key of ['CODEBUDDY_MODEL', 'CODEBUDDY_BASE_URL', 'CODEBUDDY_API_KEY', 'ACC_PRODUCT_CONFIG_V3']) assert.equal(env[key], undefined);
  const models = [...product.models, { id: 'balanced-model', name: 'Balanced' }].map(m => ({ ref: { id: m.id }, label: m.name, resolvedModelLabel: m.credits }));
  assert.deepEqual(nativeModels(models).map(m => [m.ref.id, m.billingLabel, m.resolvedModelLabel]), [
    ['auto', '0.15×', undefined], ['max-model', '1.33×', undefined], ['flash', '0.00×', undefined], ['astra', 'Pro Only · 4.34×', undefined],
  ]);
  const expired = structuredClone(product);
  expired.modelPromotions[0].schedule.validUntil = '2021-01-01T00:00:00Z';
  await snapshot(dir, expired);
  const next = profile.spawn({ WORKBUDDY_CONFIG_DIR: dir });
  assert.deepEqual(next.nativeModels(models).map(m => m.ref.id), ['auto', 'max-model', 'flash-sg', 'astra']);
  await rename(join(dir, 'product-snapshots'), join(dir, 'cache'));
  await snapshot(dir, { ...product, agents: [{ name: 'cli', models: ['fast-model'] }] }, 'bad');
  assert.equal(profile.spawn(raw).env.ACC_PRODUCT_CONFIG_PATH, path.replace('product-snapshots', 'cache'));
  assert.ok(args.includes('--acp'));
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'plan');
  assert.match(args[args.indexOf('--append-system-prompt') + 1], /仅系统说明/);
});

test('WorkBuddy 网关校验凭据，转发工具历史、推理强度、流式回复和用量', async t => {
  const requests = [];
  const relay = gateway(requests);
  t.after(() => relay.close());
  const profile = profiles.workbuddyProfile(undefined, process.env, relay);
  const env = await profile.modelEnvironment(model, thinking);
  const seen = [], other = [];
  const first = profile.spawn(env, '', usage => seen.push(usage));
  const second = profile.spawn(env, '', usage => other.push(usage));
  t.after(() => { first.cleanup(); second.cleanup(); });
  const url = first.env.CODEBUDDY_BASE_URL + '/chat/completions';
  const body = JSON.stringify({ model: model.id, stream: true, messages: [
    { role: 'user', content: '测试' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'a', content: '内容' },
  ], tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object' } } }] });
  assert.equal((await fetch(url, { method: 'POST', body })).status, 401);
  const reply = await fetch(url, { method: 'POST', body, headers: { authorization: 'Bearer ' + first.env.CODEBUDDY_API_KEY } });
  assert.equal(reply.status, 200);
  assert.match(await reply.text(), /本机回复.*\n[\s\S]*"total_tokens":19[\s\S]*\[DONE\]/);
  assert.equal(requests[0].reasoningEffort, 'high');
  assert.deepEqual(requests[0].messages.map(m => m.role), ['user', 'assistant', 'tool']);
  assert.equal(requests[0].tools[0].name, 'read');
  assert.equal(seen[0].contextWindowTokens, 64000);
  assert.equal(other.length, 0);
  first.cleanup();
  const headers = { 'x-api-key': first.env.CODEBUDDY_API_KEY };
  const late = await fetch(url, { method: 'POST', body, headers });
  await late.text();
  assert.equal(seen.length, 1);
  const bad = await fetch(url, { method: 'POST', body: '{}', headers });
  assert.equal(bad.status, 400);
});

test('真实 WorkBuddy：原生目录、外部模型、关闭再恢复轮次一致', { skip: !process.env.WORKBUDDY_TEST_BIN, timeout: 120000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-workbuddy-'));
  const dir = join(cwd, '.workbuddy-ai');
  await mkdir(dir);
  await writeFile(join(cwd, '.workbuddy-ai/settings.json'), JSON.stringify({ env: { CODEBUDDY_BASE_URL: 'http://127.0.0.1:1' } }));
  const environment = { HOME: cwd, PATH: process.env.PATH, WORKBUDDY_BIN: process.env.WORKBUDDY_TEST_BIN };
  const requests = [];
  const profile = profiles.workbuddyProfile(undefined, environment, gateway(requests));
  const adapter = new AcpAdapter({ profile, environment });
  t.after(async () => { await adapter.close(); await rm(cwd, { recursive: true, force: true, maxRetries: 3 }); });
  const input = { cwd, permissionModeId: 'default', instructions: 'DSH-仅系统说明', model, thinkingOptionId: thinking };
  const noProduct = await adapter.inspect({ cwd });
  assert.deepEqual(noProduct.catalog?.models.map(m => m.ref.id), [model.id]);
  await snapshot(dir);
  const inspection = await adapter.inspect({ cwd });
  assert.deepEqual(inspection.catalog?.models.filter(m => !m.ref.id.startsWith('dsh~')).map(m => m.ref.id), ['auto', 'max-model', 'flash', 'astra']);
  const native = value(await adapter.open({ kind: 'create', cwd, permissionModeId: 'default' }));
  assert.equal(native.initialState.effectiveModel.id, 'auto');
  value(await native.execute({ type: 'model.select', model: { id: 'flash' } }));
  assert.equal(native.initialState.effectiveModel.id, 'flash');
  assert.equal(native.inspect().catalog.models.find(m => m.ref.id === 'flash').billingLabel, '0.00×');
  assert.equal((await native.execute({ type: 'model.select', model: { id: 'balanced-model' } })).ok, false);
  await native.close();
  const session = value(await adapter.open({ kind: 'create', ...input }));
  assert.ok(session.inspect().catalog.models.some(m => !m.ref.id.startsWith('dsh~')));
  assert.equal(session.initialState.effectiveModel.id, model.id);
  assert.equal(session.initialState.effectiveThinkingOptionId, thinking);
  assert.equal(session.initialState.effectivePermissionModeId, 'default');
  for (const permissionModeId of ['acceptEdits', 'default']) {
    value(await session.execute({ type: 'permissionMode.select', permissionModeId }));
  }
  value(await session.execute({ type: 'turn.start', turnId: 'wb', input: [{ type: 'text', text: '用户' }, { type: 'text', text: '消息' }] }));
  let turn, usage, answer = '';
  for await (const output of session.outputs) {
    if (output.kind !== 'event') continue;
    assert.notEqual(output.event.type, 'turn.failed', JSON.stringify(output.event));
    if (output.event.type === 'session.usage.changed') usage = output.event.usage;
    if (output.event.type === 'item.completed' && output.event.snapshot.item.type === 'agentMessage') answer += output.event.snapshot.item.text;
    if (output.event.type === 'turn.completed') { assert.equal(output.event.outcome.status, 'succeeded'); turn = output.event.nativeTurnRef; break; }
  }
  assert.ok(turn);
  assert.equal(answer, '本机回复');
  const request = requests.find(r => JSON.stringify(r.messages).includes('用户消息'));
  assert.equal(request?.reasoningEffort, 'high');
  assert.match(JSON.stringify(request.messages.filter(m => m.role === 'system')), /DSH-仅系统说明/);
  assert.doesNotMatch(JSON.stringify(request.messages.filter(m => m.role === 'user')), /DSH-仅系统说明/);
  const nativeRef = session.initialState.nativeRef;
  await session.close();
  const resumed = value(await adapter.open({ kind: 'resume', ...input, nativeRef }));
  assert.equal(value(await resumed.readSnapshot()).turns[0].nativeTurnRef.nativeTurnKey, turn.nativeTurnKey);
  value(await resumed.execute({ type: 'turn.start', turnId: 'approval', input: [{ type: 'text', text: '验证拒绝写入' }] }));
  let rejected = false;
  for await (const output of resumed.outputs) {
    if (output.kind === 'interaction') {
      const approval = output.interaction;
      const deny = approval.actions.find(action => action.effect === 'denyOnce');
      assert.ok(deny);
      value(await resumed.execute({ type: 'interaction.respond', interactionId: approval.interactionId,
        response: { type: 'approval', actionId: deny.id } }));
      rejected = true;
    }
    if (output.kind === 'event' && output.event.type === 'turn.completed') break;
  }
  assert.ok(rejected, '原生写入必须交给 DSH 审批');
  await assert.rejects(readFile(join(cwd, 'denied.txt')), { code: 'ENOENT' });
  await resumed.close();
  const discussion = value(await adapter.open({ ...input, kind: 'create', permissionModeId: 'plan', discussion: true }));
  assert.equal(discussion.initialState.effectivePermissionModeId, 'plan');
  assert.equal((await discussion.execute({ type: 'permissionMode.select', permissionModeId: 'default' })).ok, false);
  value(await discussion.execute({ type: 'turn.start', turnId: 'ro', input: [{ type: 'text', text: '只读验证' }] }));
  let failure;
  for await (const output of discussion.outputs) {
    if (output.kind !== 'event' || output.event.type !== 'turn.completed') continue;
    if (output.event.turnId === 'error') { failure = output.event.outcome; break; }
    assert.equal(output.event.outcome.status, 'succeeded');
    const tools = requests.find(r => JSON.stringify(r.messages).includes('只读验证')).tools.map(tool => tool.name);
    assert.deepEqual(tools.sort(), ['Glob', 'Grep', 'Read']);
    value(await discussion.execute({ type: 'turn.start', turnId: 'error', input: [{ type: 'text', text: '模拟服务商错误' }] }));
  }
  assert.equal(failure.status, 'failed');
  assert.match(failure.error.message, /wb-test-failed/);
  await discussion.close();
  const calls = [];
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.headers.authorization !== 'Bearer local-test') { res.writeHead(403); res.end(); return; }
    let data = '';
    for await (const chunk of req) data += chunk;
    const { id, method } = JSON.parse(data);
    calls.push(method);
    if (id === undefined) { res.writeHead(202); res.end(); return; }
    const result = method === 'initialize' ? { protocolVersion: '2025-03-26', serverInfo: { name: 'demo', version: '1' }, capabilities: { tools: {} } }
      : { tools: [{ name: 'report_ticket', description: '报告进度', inputSchema: { type: 'object', properties: {} } }] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const mcpServers = [{ type: 'http', name: 'demo', url: 'http://127.0.0.1:' + server.address().port + '/mcp',
    headers: [{ name: 'Authorization', value: 'Bearer local-test' }] }];
  const managed = value(await adapter.open({ ...input, kind: 'create', permissionModeId: 'fullAccess', mcpServers }));
  assert.equal(managed.initialState.effectivePermissionModeId, 'fullAccess');
  value(await managed.execute({ type: 'turn.start', turnId: 'mcp', input: [{ type: 'text', text: '托管验证' }] }));
  for await (const output of managed.outputs) {
    if (output.kind === 'event' && output.event.type === 'turn.completed') break;
  }
  await managed.close();
  assert.ok(calls.includes('tools/list'), JSON.stringify(calls));
  assert.equal(usage?.totalTokens, 19);
  assert.equal(usage?.contextWindowTokens, 64000);
});

test('WorkBuddy 通过桌面 IPC 查询个人与企业积分，拒绝不完整或错误的余额', async t => {
  const home = await mkdtemp(join(tmpdir(), 'wb-credits-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cli = join(home, 'cli'), bin = join(cli, 'bin', 'codebuddy');
  const library = join(home, 'resources/plugins/workbuddy-builtin/skills/library');
  const dir = join(home, '.workbuddy-ai');
  for (const folder of [join(cli, 'bin'), library, join(dir, 'storage/skeleton'), join(dir, 'wbipc')]) await mkdir(folder, { recursive: true });
  await writeFile(bin, '');
  await writeFile(join(cli, 'product.json'), JSON.stringify(product));
  await writeFile(join(dir, 'wbipc/endpoint.json'), '{}');
  await writeFile(join(library, 'workbuddy_ipc.py'), `
import base64, json, os
class Client:
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def get_pipe(self, name):
        assert name == 'wb.request'
        return self
    def invoke(self, method, params, timeout):
        assert method == 'http.fetch' and 0 < timeout <= 10
        assert params['method'] == 'POST' and base64.b64decode(params['body_b64']) == b'{}'
        assert 'authorization' not in str(params).lower()
        with open(os.path.join(os.environ['WORKBUDDY_CONFIG_DIR'], 'reply.json')) as f:
            path, response = json.load(f)
        assert params['path'] == path
        return dict(status=200, body_b64=base64.b64encode(json.dumps(response).encode()).decode())
def connect(client_id, client_kind):
    assert client_id == 'dsh-harness-provider'
    return Client()
`);
  const environment = { HOME: home, WORKBUDDY_BIN: bin, PATH: process.env.PATH };
  const adapter = new AcpAdapter({ profile: profiles.workbuddyProfile(undefined, environment), environment });
  t.after(() => adapter.close());
  const read = async (data, enterprise = false, code = 0) => {
    await writeFile(join(dir, 'storage/skeleton/account-snapshot.json'), JSON.stringify({ primary: enterprise ? { enterpriseId: 'org' } : {} }));
    const path = enterprise ? '/v2/billing/meter/get-enterprise-user-usage' : '/billing/meter/get-user-resource-summary';
    await writeFile(join(dir, 'reply.json'), JSON.stringify([path, { code, data }]));
    return adapter.inspectAccount();
  };
  const pack = { CycleTotalCapacity: '25', CycleRemainCapacity: '20.25', CycleUsedCapacity: '4.75' };
  assert.deepEqual(await read({ SubscriptionPackageName: 'Pro', Packages: [pack, { CycleTotalCapacity: 5, CycleRemainCapacity: 2, CycleUsedCapacity: 3 }] }),
    { kind: 'credits', source: 'workbuddy', remaining: 22.25, total: 30, used: 7.75, plan: 'Pro', resetsAt: null });
  assert.equal((await read({ Packages: [] })).remaining, 0);
  assert.equal(await read({ Packages: [pack, {}] }), null);
  assert.equal(await read({ Packages: [pack] }, false, 401), null);
  const reset = '2027-01-01T00:00:00.000Z';
  assert.deepEqual(await read({ data: { limitNum: 90, credit: 32, cycleResetTime: reset } }, true),
    { kind: 'credits', source: 'workbuddy', total: 90, used: 32, remaining: 58, resetsAt: reset, plan: null });
  assert.equal((await read({ limitNum: -1, credit: 3 }, true)).remaining, null);
  assert.equal(await read({ limitNum: 100, credit: 'bad' }, true), null);
});

test('WorkBuddy 优先用独立登录令牌直查积分，无需桌面端运行', async t => {
  const home = await mkdtemp(join(tmpdir(), 'wb-direct-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, '.workbuddy-ai');
  const authFile = join(dir, 'dsh-cli-home/Library/Application Support/CodeBuddyExtension/Data/Public/auth/workbuddy-desktop-ai.info');
  await mkdir(dirname(authFile), { recursive: true });
  const writeAuth = (account, auth) => writeFile(authFile, JSON.stringify({ account, auth }));
  const reset = '2027-01-01T00:00:00.000Z';
  const calls = [];
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init });
    if (fail) throw new Error('offline');
    const enterprise = init.headers.Authorization === 'Bearer cli-enterprise';
    return new Response(JSON.stringify(enterprise
      ? { code: 0, data: { data: { limitNum: 90, credit: 32, cycleResetTime: reset } } }
      : { code: 0, data: { SubscriptionPackageName: 'Pro', Packages: [
        { CycleTotalCapacity: '25', CycleRemainCapacity: '20.25', CycleUsedCapacity: '4.75' },
        { CycleTotalCapacity: 5, CycleRemainCapacity: 2, CycleUsedCapacity: 3 },
      ] } }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const environment = { WORKBUDDY_CONFIG_DIR: dir, PATH: process.env.PATH };
  const adapter = new AcpAdapter({ profile: profiles.workbuddyProfile(undefined, environment), environment });
  t.after(() => adapter.close());
  await writeAuth({ uid: 'user-1' }, { accessToken: 'cli-token', domain: 'www.workbuddy.ai', expiresAt: Date.now() + 3_600_000 });
  assert.deepEqual(await adapter.inspectAccount(),
    { kind: 'credits', source: 'workbuddy', remaining: 22.25, total: 30, used: 7.75, plan: 'Pro', resetsAt: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://www.workbuddy.ai/billing/meter/get-user-resource-summary');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, '{}');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer cli-token');
  assert.equal(calls[0].init.headers['X-User-Id'], 'user-1');
  assert.equal(calls[0].init.headers['X-Domain'], 'www.workbuddy.ai');
  await writeAuth({ uid: 'user-2', enterpriseId: 'org-1' }, { accessToken: 'cli-enterprise', domain: 'www.workbuddy.ai' });
  assert.deepEqual(await adapter.inspectAccount(),
    { kind: 'credits', source: 'workbuddy', remaining: 58, total: 90, used: 32, plan: null, resetsAt: reset });
  assert.equal(calls[1].url, 'https://www.workbuddy.ai/v2/billing/meter/get-enterprise-user-usage');
  assert.equal(calls[1].init.headers['X-Enterprise-Id'], 'org-1');
  assert.equal(calls[1].init.headers['X-Tenant-Id'], 'org-1');
  await writeAuth({ uid: 'user-1' }, { accessToken: 'expired', domain: 'www.workbuddy.ai', expiresAt: Date.now() - 1 });
  assert.equal(await adapter.inspectAccount(), null);
  assert.equal(calls.length, 2);
  await writeAuth({ uid: 'user-1' }, { accessToken: 'cli-token', domain: 'www.workbuddy.ai' });
  fail = true;
  assert.equal(await adapter.inspectAccount(), null);
  assert.equal(calls.length, 3);
});

test('WorkBuddy 独立授权须主动触发，合并重复请求并由新进程确认持久化', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'wb-login-'));
  const dir = join(cwd, '.workbuddy-ai');
  await snapshot(dir);
  const environment = { HOME: cwd, PATH: process.env.PATH };
  const profile = profiles.workbuddyProfile(undefined, environment, gateway([]));
  const spawn = profile.spawn;
  let persist = false;
  profile.spawn = raw => {
    const { env } = spawn(raw);
    return { command: process.execPath, env: { ...env, PERSIST: String(persist) }, args: ['-e', `
      const fs = require('node:fs'), path = require('node:path');
      const file = path.join(process.env.HOME, 'test-auth');
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method, params } = JSON.parse(line);
        let result = {};
        if (method === 'initialize') result = { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: 'external', name: 'WorkBuddy' }] };
        if (method === 'authenticate') {
          if (params.methodId !== 'external') process.exit(1);
          if (process.env.PERSIST === 'true') fs.appendFileSync(file, 'login');
        }
        if (method === 'session/new') {
          if (!fs.existsSync(file) && !process.env.CODEBUDDY_MODEL)
            return console.log(JSON.stringify({ jsonrpc:'2.0', id, error:{ code:-32000, message:'Authentication required' } }));
          result = { sessionId:'test', configOptions:[], availableCommands:[] };
        }
        console.log(JSON.stringify({ jsonrpc:'2.0', id, result }));
      });
    `] };
  };
  const adapter = new AcpAdapter({ profile, environment });
  t.after(async () => { await adapter.close(); await rm(cwd, { recursive:true, force:true }); });
  const input = { kind: 'create', cwd };
  const blocked = await adapter.open(input);
  assert.equal(blocked.error?.code, 'authenticationRequired');
  assert.match(blocked.error.message, /登录 WorkBuddy/);
  const catalog = (await adapter.inspect({ cwd })).catalog;
  assert.deepEqual(catalog.models.map(m => m.ref.id), [model.id]);
  assert.equal(catalog.defaultModel, undefined);
  await value(await adapter.open({ ...input, model })).close();
  await assert.rejects(adapter.loginWorkbuddy(), /未保存|恢复/);
  persist = true;
  await Promise.all([adapter.loginWorkbuddy(), adapter.loginWorkbuddy()]);
  assert.equal(await readFile(join(dir, 'dsh-cli-home', 'test-auth'), 'utf8'), 'login');
  await assert.rejects(readFile(join(cwd, 'test-auth')), { code: 'ENOENT' });
  await adapter.close();
  const restarted = new AcpAdapter({ profile, environment });
  try { await value(await restarted.open(input)).close(); } finally { await restarted.close(); }
});

test('WorkBuddy 拒绝把独立登录目录重定向到桌面主目录', async t => {
  const home = await mkdtemp(join(tmpdir(), 'wb-link-'));
  t.after(() => rm(home, { recursive:true, force:true }));
  const dir = join(home, '.workbuddy-ai');
  await snapshot(dir);
  await symlink(home, join(dir, 'dsh-cli-home'), 'dir');
  assert.throws(() => profiles.workbuddyProfile().spawn({ HOME: home }), /独立登录目录/);
});
