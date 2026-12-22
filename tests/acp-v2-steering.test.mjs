import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { test } from 'node:test';
import { AcpAdapter } from '../dist/acp-adapter.js';

test('Claude ACP v2 协商版本 2 并通过标准 session/prompt 校验请求', { timeout: 15000 }, async t => {
  const child = spawn(process.execPath, ['dist/claude-agent-acp.mjs'], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, CLAUDE_AGENT_ACP_PROTOCOL: 'v2' } });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const request = async (id, method, params) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    while (true) { const next = await lines.next(); assert.equal(next.done, false); const message = JSON.parse(next.value); if (message.id === id) return message; }
  };
  const initialized = await request(1, 'initialize', { protocolVersion: 2, info: { name: 'test', version: '1.0.0' }, capabilities: {} });
  assert.equal(initialized.result?.protocolVersion, 2);
  const invalid = await request(2, 'session/prompt', { sessionId: 'missing', prompt: [] });
  assert.equal(invalid.error?.code, -32602);
  const missing = await request(3, 'session/prompt', { sessionId: 'missing', prompt: [{ type: 'text', text: 'hello' }] });
  assert.ok(typeof missing.error?.code === 'number' && missing.error.code < 0);
});

test('Codex ACP v2 协商版本 2 并校验缺失会话的 session/prompt 请求', { timeout: 15000 }, async t => {
  const child = spawn(process.execPath, ['dist/codex-acp.mjs'], { stdio: ['pipe', 'pipe', 'ignore'], env: process.env });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const request = async (id, method, params) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    while (true) { const next = await lines.next(); assert.equal(next.done, false); const message = JSON.parse(next.value); if (message.id === id) return message; }
  };
  const initialized = await request(1, 'initialize', { protocolVersion: 2, info: { name: 'test', version: '1.0.0' }, capabilities: {} });
  assert.equal(initialized.result?.protocolVersion, 2);
  const missing = await request(2, 'session/prompt', { sessionId: 'missing', prompt: [{ type: 'text', text: 'hello' }] });
  assert.equal(missing.error?.code, -32002);
  assert.equal(missing.error.data.sessionId, 'missing');
});

test('AcpAdapter 在 v2 模式下通过 session/prompt 插入运行中轮次，并等待插话答复后再收尾', { timeout: 10000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'acp-v2-steer-'));
  const peer = `
import { createInterface } from 'node:readline';
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const update = value => send({ method: 'session/update', params: { sessionId: 's-steer', update: value } });
let n = 0;
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') return send({ id, result: { protocolVersion: 2, info: { name: 'peer', version: '1' }, capabilities: {}, authMethods: [] } });
  if (method === 'session/new') return send({ id, result: { sessionId: 's-steer', configOptions: [], availableCommands: [] } });
  if (method === 'session/close') return send({ id, result: {} });
  if (method !== 'session/prompt') return;
  const messageId = 'u-' + ++n;
  update({ sessionUpdate: 'user_message', messageId, content: params.prompt });
  send({ id, result: { messageId } });
  if (n === 1) {
    update({ sessionUpdate: 'agent_message_chunk', messageId: 'a-1', content: { type: 'text', text: '处理中…' } });
    return;
  }
  update({ sessionUpdate: 'agent_message_chunk', messageId: 'a-2', content: { type: 'text', text: '收到插话：' + params.prompt[0].text } });
  update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
});`;
  const adapter = new AcpAdapter({ profile: { harnessId: 'claude-code', protocolVersion: 2, spawn: env => ({ command: process.execPath, args: ['--input-type=module', '-e', peer], env }) }, environment: process.env });
  t.after(async () => { await adapter.close(); await rm(cwd, { recursive: true, force: true }); });
  const opened = await adapter.open({ kind: 'create', cwd }); assert.equal(opened.ok, true);
  const session = opened.value, output = session.outputs[Symbol.asyncIterator]();
  assert.equal(typeof session.steer, 'function');
  assert.equal((await session.execute({ type: 'turn.start', turnId: 'host-1', input: [{ type: 'text', text: '初始任务' }] })).ok, true);
  while (true) {
    const next = await output.next(); assert.equal(next.done, false);
    if (next.value.event?.type === 'item.updated') break;
  }
  const steered = await session.steer([{ type: 'text', text: '补充要求' }]);
  assert.deepEqual(steered, { ok: true, value: { accepted: true } });
  const texts = [];
  while (true) {
    const next = await output.next(); assert.equal(next.done, false);
    const event = next.value.event;
    if (event?.type === 'item.completed' && event.snapshot.item.type === 'agentMessage') texts.push(event.snapshot.item.text);
    if (event?.type === 'turn.completed') { assert.equal(event.outcome.status, 'succeeded'); break; }
  }
  assert.ok(texts.some(line => line.includes('收到插话：补充要求')), JSON.stringify(texts));
});
