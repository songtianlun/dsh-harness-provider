import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { AcpAdapter } from '../dist/acp-adapter.js';

// The peer keeps the order claude-agent-acp 0.119.1 sends things in (dist/v2/session.js `prompt`, `reportState`;
// dist/v2/tasks.js `exitTerminal`, `lists`): a steered prompt is answered only once Claude reads it and is withdrawn when its request is cancelled, an idle that repeats for
// a new background list has no stop reason, and a background terminal exits without a code.
const PEER = `
import { createInterface } from 'node:readline';
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const update = (value, sessionId = 'root') => send({ method: 'session/update', params: { sessionId, update: value } });
const state = (value, rest = {}) => update({ sessionUpdate: 'state_update', state: value, ...rest });
const say = (messageId, text) => update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });
const chunk = (terminalId, text) => update({ sessionUpdate: 'terminal_output_chunk', terminalId, data: Buffer.from(text).toString('base64') });
const call = (toolCallId, rest) => update({ sessionUpdate: 'tool_call_update', toolCallId, ...rest });
const cycleEnd = () => { update({ sessionUpdate: 'usage_update', used: 1, size: 10, _meta: { '_claude/origin': { kind: 'task-notification' } } }); state('idle', { stopReason: 'end_turn', background: [] }); };
const child = value => update({ sessionUpdate: 'subagent_update', sessionId: 'child', title: 'sub', description: 'work', state: value });
const CHILD = { background: [{ type: 'subagent', sessionId: 'child' }] };
const ask = () => send({ id: 'ask', method: 'session/request_permission', params: { sessionId: 'child', title: 'mkdir x', subject: { type: 'tool_call', toolCall: { toolCallId: 'c1', title: 'mkdir x' } }, options: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }, { optionId: 'no', name: 'No', kind: 'reject_once' }] } });
let n = 0, queued = [];
const insert = ({ id, params }) => { const messageId = 'u' + ++n; update({ sessionUpdate: 'user_message', messageId, content: params.prompt }); send({ id, result: { messageId } }); state('running'); };
const terminal = (id, output) => {
  call(id, { name: 'Bash', title: 'run ' + id, kind: 'execute', status: 'pending', rawInput: { command: 'run ' + id, description: 'd' }, content: [{ type: 'terminal', terminalId: id }] });
  update({ sessionUpdate: 'terminal_update', terminalId: id, command: 'run ' + id });
  setTimeout(() => { for (const part of output) chunk(id, part); update({ sessionUpdate: 'terminal_update', terminalId: id, exitStatus: {} }); }, 50);
};
const scripts = {
  steer() { say('a1', 'working'); setTimeout(() => { const all = queued; queued = []; for (const item of all) { insert(item); say('r' + n, 'read:' + item.params.prompt[0].text); } if (all.length) state('idle', { stopReason: 'end_turn' }); }, 700); },
  stop() { say('a1', 'working'); },
  agent() { child({ state: 'running' }); state('idle', { stopReason: 'end_turn', ...CHILD }); setTimeout(ask, 50); },
  overlap() { child({ state: 'running' }); ask(); setTimeout(() => state('idle', { stopReason: 'end_turn', ...CHILD }), 50); },
  terminals() {
    terminal('t0', ['ok\\r\\n', '\\r\\n[exited with code 0]\\r\\n']); terminal('t3', ['x'.repeat(5000), '\\r\\n\\r\\n[exited with ', 'code 3]\\r\\n']); terminal('tk', ['\\r\\n[killed]\\r\\n']);
    call('wc', { name: 'Workflow', title: 'flow', status: 'in_progress', rawInput: {} }); call('wf', { name: 'Workflow', title: 'flow 2', status: 'in_progress', rawInput: {} });
    state('idle', { stopReason: 'end_turn', background: [...['t0', 't3', 'tk'].map(terminalId => ({ type: 'terminal', terminalId })), ...['wc', 'wf'].map(toolCallId => ({ type: 'tool_call', toolCallId }))] });
    setTimeout(() => { call('wc', { status: 'cancelled' }); call('wf', { status: 'failed' }); state('idle', { background: [] }); }, 150);
  },
  fast() { state('idle', { stopReason: 'end_turn' }); setTimeout(() => { state('running'); say('f1', 'follow-up'); cycleEnd(); }, 50); },
};
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line), { id, method, params } = message;
  if (id === 'ask') { say('p1', 'answer:' + JSON.stringify(message.result.outcome)); child({ state: 'idle', stopReason: 'end_turn' }); return cycleEnd(); }
  if (method === 'initialize') return send({ id, result: { protocolVersion: 2, info: { name: 'peer', version: '1' }, capabilities: {}, authMethods: [] } });
  if (method === 'session/new') return send({ id, result: { sessionId: 'root', configOptions: [], availableCommands: [] } });
  if (method === 'session/close') return send({ id, result: {} });
  if (method === '$/cancel_request') { queued = queued.filter(item => item.id !== params.requestId || void send({ id: item.id, error: { code: -32800, message: 'Request cancelled' } })); return; }
  if (method === 'session/cancel') { for (const item of queued) send({ id: item.id, error: { code: -32800, message: 'Request cancelled' } }); queued = []; if (globalThis.script === 'stop') state('idle', { stopReason: 'cancelled' }); return; }
  if (method !== 'session/prompt') return;
  const script = scripts[params.prompt[0].text];
  if (!script) return queued.push(message);
  globalThis.script = params.prompt[0].text; insert(message); script();
});`;

async function open(t, limits = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'claude-v2-turns-'));
  const adapter = new AcpAdapter({ profile: { harnessId: 'claude-code', protocolVersion: 2, limits: () => limits,
    continuationEnd: update => update._meta?.['_claude/origin']?.kind === 'task-notification',
    spawn: env => ({ command: process.execPath, args: ['--input-type=module', '-e', PEER], env }) }, environment: process.env });
  t.after(async () => { await adapter.close(); await rm(cwd, { recursive: true, force: true }); });
  const opened = await adapter.open({ kind: 'create', cwd }); assert.equal(opened.ok, true, JSON.stringify(opened));
  const session = opened.value, seen = [], waiters = new Set();
  void (async () => { for await (const output of session.outputs) { seen.push(output.kind === 'interaction' ? { type: 'interaction', ...output } : output.event); for (const wake of waiters) wake(); } })();
  /** The first event that matches, whether it came already or not. */
  const until = async match => {
    while (true) {
      const found = seen.find(match); if (found) return found;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiters.delete(done); reject(new Error('没有等到事件：' + match + '\n' + seen.map(event => event.type + (event.error ? JSON.stringify(event.error) : '')).join(','))); }, 4000);
        const done = () => { clearTimeout(timer); waiters.delete(done); resolve(); }; waiters.add(done);
      });
    }
  };
  const start = async (text, turnId = 'h1', rest = {}) => assert.equal((await session.execute({ type: 'turn.start', turnId, input: text ? [{ type: 'text', text }] : [], ...rest })).ok, true);
  const ended = async (turnId = 'h1') => (await until(event => event.type === 'turn.completed' && event.turnId === turnId)).outcome.status;
  const texts = () => seen.flatMap(event => event.type === 'item.completed' && event.snapshot.item.type === 'agentMessage' ? [event.snapshot.item.text] : []);
  const approve = ({ interaction }) => session.execute({ type: 'interaction.respond', interactionId: interaction.interactionId, turnId: interaction.turnId, response: { type: 'approval', actionId: 'yes' } });
  return { session, seen, until, start, ended, texts, approve };
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const steer = (session, text) => session.steer([{ type: 'text', text }]);
const ACCEPTED = { ok: true, value: { accepted: true } };

test('Claude 迟迟没读到插话时，超过请求超时也不中断轮次，多条插话按顺序送达', { timeout: 15000 }, async t => {
  const { session, until, start, ended, texts } = await open(t, { requestTimeoutMs: 200 });
  await start('steer'); await until(event => event.type === 'item.updated');
  assert.deepEqual(await Promise.all([steer(session, '一'), steer(session, '二')]), [ACCEPTED, ACCEPTED]);
  assert.equal(await ended(), 'succeeded');
  assert.deepEqual(texts(), ['working', 'read:一', 'read:二']);
});

test('停止时尚未送达的插话不算会话故障，并在对话中提示重新发送', { timeout: 15000 }, async t => {
  const { session, seen, until, start, ended } = await open(t);
  await start('stop'); await until(event => event.type === 'item.updated');
  assert.deepEqual(await steer(session, '一'), ACCEPTED);
  assert.equal((await session.execute({ type: 'turn.cancel', turnId: 'h1' })).ok, true);
  assert.equal(await ended(), 'cancelled');
  assert.ok(seen.some(event => event.type === 'item.completed' && JSON.stringify(event.snapshot.item).includes('插话未送达')), JSON.stringify(seen));
  assert.equal(seen.some(event => event.type === 'session.faulted'), false);
});

test('后台子代理算作后台任务；轮次结束后它的权限请求另开一轮询问用户', { timeout: 15000 }, async t => {
  const { session, seen, until, start, ended, texts, approve } = await open(t);
  await start('agent'); assert.equal(await ended(), 'succeeded');
  assert.equal(session.hasBackgroundTasks(), true);
  assert.equal(session.hasRunningBackgroundTasks(), true);
  assert.equal((await until(event => event.type === 'session.continued')).reason, 'request');
  await start('', 'h2', { continuation: true });
  const asked = await until(event => event.type === 'interaction');
  assert.equal(asked.interaction.turnId, 'h2');
  await wait(50); assert.equal(seen.some(event => event.type === 'turn.completed' && event.turnId === 'h2'), false);
  assert.equal((await approve(asked)).ok, true);
  assert.equal(await ended('h2'), 'succeeded');
  assert.equal((await session.readSnapshot()).value.turns.length, 1, '只用于确认的轮次不进入原生历史');
  while (session.subagents()[0].status === 'running') await wait(10);
  assert.equal(session.subagents()[0].status, 'completed');
  while (!seen.some(event => event.type === 'session.continued' && !event.reason)) await wait(10); // the peer echoes the answer
  await start('', 'h3', { continuation: true }); assert.equal(await ended('h3'), 'succeeded');
  assert.equal(session.hasRunningBackgroundTasks(), false);
  assert.deepEqual(texts(), ['answer:{"outcome":"selected","optionId":"yes"}']);
});

test('主会话先结束时，等用户答完子代理的权限请求再收尾', { timeout: 15000 }, async t => {
  const { seen, until, start, ended, texts, approve } = await open(t);
  await start('overlap'); const asked = await until(event => event.type === 'interaction');
  await wait(200); assert.equal(seen.some(event => event.type === 'turn.completed'), false);
  assert.equal((await approve(asked)).ok, true);
  assert.equal(await ended(), 'succeeded');
  await until(event => event.type === 'session.continued' || event.type === 'item.updated');
  assert.equal(texts().some(text => text.includes('cancelled')), false);
});

test('只剩子代理等待回答时停止轮次会立即结束，且不把仍在后台的子代理标为已取消', { timeout: 15000 }, async t => {
  const { session, seen, until, start, ended } = await open(t, { cancelTimeoutMs: 3500 });
  await start('overlap'); await until(event => event.type === 'interaction'); await wait(200);
  const at = Date.now();
  assert.equal((await session.execute({ type: 'turn.cancel', turnId: 'h1' })).ok, true);
  assert.equal(session.subagents()[0].status, 'running');
  assert.equal(await ended(), 'cancelled');
  assert.ok(Date.now() - at < 2000);
  assert.equal(seen.some(event => event.type === 'session.faulted'), false);
});

test('后台命令与任务按真实结果收尾，期间的输出不会被当成新一轮回复', { timeout: 15000 }, async t => {
  const { session, seen, until, start, ended } = await open(t, { toolOutputChars: 1000 });
  await start('terminals'); assert.equal(await ended(), 'succeeded');
  const done = async id => { const { task } = await until(event => event.type === 'session.task.changed' && event.task.id === id && event.task.status !== 'running'); return [task.status, task.exitCode]; };
  assert.deepEqual(await done('t0'), ['completed', 0]);
  assert.deepEqual(await done('t3'), ['failed', 3]);
  assert.deepEqual(await done('tk'), ['stopped', undefined]);
  assert.equal((await done('wc'))[0], 'stopped');
  assert.equal((await done('wf'))[0], 'failed');
  assert.equal(session.hasRunningBackgroundTasks(), false);
  assert.equal(seen.some(event => event.type === 'session.continued'), false);
});

test('后续回复在新一轮打开前就已写完时，该轮仍会正常结束', { timeout: 15000 }, async t => {
  const { until, start, ended, texts } = await open(t);
  await start('fast'); assert.equal(await ended(), 'succeeded');
  await until(event => event.type === 'session.continued'); await wait(150);
  await start('', 'h2', { continuation: true });
  assert.equal(await ended('h2'), 'succeeded');
  assert.deepEqual(texts(), ['follow-up']);
});

test('打包的 claude-agent-acp v2 在 advisor 没有结果时正常结束轮次', { timeout: 20000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'claude-v2-advisor-')), cli = join(dir, 'claude');
  await writeFile(cli, `#!${process.execPath}
const send = message => process.stdout.write(JSON.stringify(message) + '\\n');
const base = { session_id: 's', uuid: '00000000-0000-4000-8000-000000000001', parent_tool_use_id: null };
const assistant = (id, content) => send({ ...base, type: 'assistant', uuid: '00000000-0000-4000-8000-00000000000' + id, message: { id: 'm' + id, type: 'message', role: 'assistant', model: 'x', content, stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.type === 'control_request') return send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { commands: [], agents: [], models: [{ value: 'default', displayName: 'Default', description: '' }], account: {}, output_style: 'default', available_output_styles: [] } } });
  if (message.type !== 'user') return;
  send({ ...base, type: 'system', subtype: 'init', cwd: process.cwd(), tools: [], mcp_servers: [], model: 'x', permissionMode: 'default', slash_commands: [], apiKeySource: 'none', claude_code_version: '2.1.355', output_style: 'default', agents: [], skills: [], plugins: [] });
  send({ ...message, session_id: 's', isReplay: true });
  assistant(2, [{ type: 'server_tool_use', id: 'srvtoolu_1', name: 'advisor', input: {} }]);
  assistant(3, [{ type: 'text', text: 'done' }]);
  send({ ...base, type: 'result', subtype: 'success', is_error: false, result: 'done', duration_ms: 1, duration_api_ms: 1, num_turns: 1, stop_reason: 'end_turn', total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, modelUsage: {}, permission_denials: [] });
  send({ ...base, type: 'system', subtype: 'session_state_changed', state: 'idle' });
});
`);
  await chmod(cli, 0o755);
  const child = spawn(process.execPath, ['dist/claude-agent-acp.mjs'], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_EXECUTABLE: cli, CLAUDE_AGENT_ACP_PROTOCOL: 'v2' } });
  t.after(async () => { child.kill(); await rm(dir, { recursive: true, force: true }); });
  const post = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  post(1, 'initialize', { protocolVersion: 2, info: { name: 'test', version: '1' }, capabilities: {} });
  const calls = []; let idle;
  for await (const line of createInterface({ input: child.stdout })) {
    const message = JSON.parse(line), update = message.params?.update;
    assert.equal(message.error, undefined, line);
    if (message.id === 1) post(2, 'session/new', { cwd: dir, mcpServers: [] });
    if (message.id === 2) post(3, 'session/prompt', { sessionId: message.result.sessionId, prompt: [{ type: 'text', text: 'go' }] });
    if (update?.toolCallId === 'srvtoolu_1' && update.status) calls.push(update.status);
    if (update?.sessionUpdate === 'state_update' && update.state === 'idle') { idle = update; break; }
  }
  assert.equal(idle?.stopReason, 'end_turn', JSON.stringify(idle));
  assert.equal(calls.at(-1), 'cancelled', JSON.stringify(calls));
});
