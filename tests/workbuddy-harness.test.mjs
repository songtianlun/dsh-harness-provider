import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('WorkBuddy 内置检测、系统说明及只读启动', () => {
  assert.ok(BUILTIN_EXTERNAL_HARNESSES.includes('workbuddy'));
  assert.equal(CUSTOM_HARNESS_ID_PATTERN.test('workbuddy'), false);
  assert.equal(profiles.workbuddyProfile(undefined, { WORKBUDDY_BIN: '/missing/workbuddy' }).isInstalled(), false);
  const profile = profiles.workbuddyProfile(undefined, { WORKBUDDY_BIN: process.execPath });
  assert.equal(profile.isInstalled(), true);
  const { args } = profile.spawn({ WORKBUDDY_BIN: process.execPath, DSH_DISCUSSION_READ_ONLY: '1' }, '仅系统说明');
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
  const reply = await fetch(url, { method: 'POST', body, headers: { authorization: 'Bearer ' + env.CODEBUDDY_API_KEY } });
  assert.equal(reply.status, 200);
  assert.match(await reply.text(), /本机回复.*\n[\s\S]*"total_tokens":19[\s\S]*\[DONE\]/);
  assert.equal(requests[0].reasoningEffort, 'high');
  assert.deepEqual(requests[0].messages.map(m => m.role), ['user', 'assistant', 'tool']);
  assert.equal(requests[0].tools[0].name, 'read');
  assert.equal(seen[0].contextWindowTokens, 64000);
  assert.equal(other.length, 0);
  first.cleanup();
  const headers = { 'x-api-key': env.CODEBUDDY_API_KEY };
  const late = await fetch(url, { method: 'POST', body, headers });
  await late.text();
  assert.equal(seen.length, 1);
  const bad = await fetch(url, { method: 'POST', body: '{}', headers });
  assert.equal(bad.status, 400);
});

test('真实 WorkBuddy：原生目录、外部模型、关闭再恢复轮次一致', { skip: !process.env.WORKBUDDY_TEST_BIN, timeout: 60000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-workbuddy-'));
  await mkdir(join(cwd, '.workbuddy'));
  await writeFile(join(cwd, '.workbuddy/settings.json'), JSON.stringify({ env: { CODEBUDDY_BASE_URL: 'http://127.0.0.1:1' } }));
  const environment = { HOME: cwd, PATH: process.env.PATH, WORKBUDDY_BIN: process.env.WORKBUDDY_TEST_BIN };
  const requests = [];
  const profile = profiles.workbuddyProfile(undefined, environment, gateway(requests));
  const adapter = new AcpAdapter({ profile, environment });
  t.after(async () => { await adapter.close(); await rm(cwd, { recursive: true, force: true, maxRetries: 3 }); });
  const input = { cwd, permissionModeId: 'default', instructions: 'DSH-仅系统说明', model, thinkingOptionId: thinking };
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
