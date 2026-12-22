import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { AcpAdapter } from '../dist/acp-adapter.js';

// Exercise the v2 update converter shipped to users in claude-agent-acp 0.119+.
const bundle = await readFile(new URL('../dist/claude-agent-acp.mjs', import.meta.url), 'utf8');
const start = bundle.indexOf('function v2SessionUpdate(update) {');
const end = bundle.indexOf('function v2SubagentState(state) {', start);
const subEnd = bundle.indexOf('return state;\n}', end);
assert.ok(start >= 0 && end > start && subEnd > end, 'Claude v2 conversion seam must exist');
const source = bundle.slice(start, subEnd + 'return state;\n}'.length);
const translate = runInNewContext(`(function () { ${source}\nreturn v2SessionUpdate; })()`);

for (const [stopReason, expected] of [['end_turn', 'completed'], ['cancelled', 'cancelled'], ['error', 'failed'], ['refusal', 'failed']]) {
  test('Claude v2 打包产物原生转换子代理状态：' + stopReason, () => {
    const input = { sessionUpdate: 'subagent_update', sessionId: 'child-1', title: '检查', description: '检查布局', state: { state: 'idle', stopReason } };
    assert.equal(JSON.stringify(translate(input)), JSON.stringify(input));
  });

  test('Claude v2 子代理实时、恢复及继续对话：' + stopReason, { timeout: 10000 }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'claude-v2-subagent-'));
    const peer = `
import { createInterface } from 'node:readline';
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const update = (value, sessionId = 'native-sub') => send({ method: 'session/update', params: { sessionId, update: value } });
const children = () => {
  update({ sessionUpdate: 'subagent_update', sessionId: 'child-1', title: '检查', description: '检查布局', state: { state: 'running' } });
  update({ sessionUpdate: 'agent_message_chunk', messageId: 'child-msg', content: { type: 'text', text: '检查完成' } }, 'child-1');
  update({ sessionUpdate: 'subagent_update', sessionId: 'child-1', state: { state: 'idle', stopReason: ${JSON.stringify(stopReason)} } });
};
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') return send({ id, result: { protocolVersion: 2, info: { name: 'peer', version: '1' }, capabilities: {}, authMethods: [] } });
  if (method === 'session/new') return send({ id, result: { sessionId: 'native-sub', configOptions: [], availableCommands: [] } });
  if (method === 'session/resume') { children(); return send({ id, result: { configOptions: [], availableCommands: [] } }); }
  if (method === 'session/close') return send({ id, result: {} });
  if (method !== 'session/prompt') return;
  update({ sessionUpdate: 'user_message', messageId: 'u-1', content: params.prompt });
  send({ id, result: { messageId: 'u-1' } });
  if (params.prompt[0].text === '检查') children();
  update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
});`;
    const adapter = new AcpAdapter({ profile: { harnessId: 'claude-code', protocolVersion: 2, spawn: env => ({ command: process.execPath, args: ['--input-type=module', '-e', peer], env }) }, environment: process.env });
    t.after(async () => { await adapter.close(); await rm(cwd, { recursive: true, force: true }); });
    const opened = await adapter.open({ kind: 'create', cwd }); assert.equal(opened.ok, true);
    let session = opened.value;
    for (let pass = 0; pass < 2; pass++) {
      const output = session.outputs[Symbol.asyncIterator]();
      assert.equal((await session.execute({ type: 'turn.start', turnId: 'host-' + pass, input: [{ type: 'text', text: pass === 0 ? '检查' : '继续' }] })).ok, true);
      while (true) {
        const next = await output.next(); assert.equal(next.done, false);
        if (next.value.event?.type === 'turn.completed') { assert.equal(next.value.event.outcome.status, 'succeeded', JSON.stringify(next.value.event)); break; }
      }
      const [child] = session.subagents();
      assert.equal(child.id, 'child-1'); assert.equal(child.name, '检查'); assert.equal(child.task, '检查布局'); assert.equal(child.status, expected);
      assert.ok(child.entries.some(entry => entry.text === '检查完成'));
      if (pass === 0) {
        const nativeRef = session.initialState.nativeRef;
        await session.close();
        const resumed = await adapter.open({ kind: 'resume', cwd, nativeRef }); assert.equal(resumed.ok, true, JSON.stringify(resumed));
        session = resumed.value;
        assert.equal(session.subagents()[0].status, expected);
        assert.ok(session.subagents()[0].entries.some(entry => entry.text === '检查完成'));
      }
    }
  });
}

test('Claude v2 后台终端通过 state_update.background、terminal_update 和 terminal/cancel 驱动完整生命周期', { timeout: 10000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'claude-v2-background-'));
  const peer = `
import { createInterface } from 'node:readline';
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const update = value => send({ method: 'session/update', params: { sessionId: 'native-bg', update: value } });
const b64 = text => Buffer.from(text, 'utf8').toString('base64');
let turn = 0;
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') return send({ id, result: { protocolVersion: 2, info: { name: 'peer', version: '1' }, capabilities: {}, authMethods: [] } });
  if (method === 'session/new') return send({ id, result: { sessionId: 'native-bg', configOptions: [], availableCommands: [] } });
  if (method === 'session/close') return send({ id, result: {} });
  if (method === 'terminal/cancel') {
    update({ sessionUpdate: 'terminal_update', terminalId: params.terminalId, exitStatus: { exitCode: 143 } });
    update({ sessionUpdate: 'state_update', state: 'idle', background: [] });
    return send({ id, result: {} });
  }
  if (method !== 'session/prompt') return;
  const messageId = 'u-' + ++turn;
  update({ sessionUpdate: 'user_message', messageId, content: params.prompt });
  send({ id, result: { messageId } });
  if (turn === 1) {
    update({ sessionUpdate: 'terminal_update', terminalId: 'term-1', command: 'npm run dev', capabilities: { cancel: {} } });
    update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn', background: [{ type: 'terminal', terminalId: 'term-1' }] });
    update({ sessionUpdate: 'terminal_output_chunk', terminalId: 'term-1', data: b64('listening...\\n') });
    return;
  }
  update({ sessionUpdate: 'terminal_update', terminalId: 'term-2', command: 'npm test', capabilities: { cancel: {} } });
  update({ sessionUpdate: 'state_update', state: 'running', background: [{ type: 'terminal', terminalId: 'term-2' }] });
  update({ sessionUpdate: 'terminal_update', terminalId: 'term-2', output: { data: b64('all ok\\n') }, exitStatus: { exitCode: 0 } });
  update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn', background: [] });
});`;
  const adapter = new AcpAdapter({ profile: { harnessId: 'claude-code', protocolVersion: 2, spawn: env => ({ command: process.execPath, args: ['--input-type=module', '-e', peer], env }) }, environment: process.env });
  t.after(async () => { await adapter.close(); await rm(cwd, { recursive: true, force: true }); });
  const opened = await adapter.open({ kind: 'create', cwd }); assert.equal(opened.ok, true);
  const session = opened.value, output = session.outputs[Symbol.asyncIterator](), tasks = [];

  // 第一轮：后台终端启动、持续推流，随后由用户通过 stopBackgroundTask 调用 terminal/cancel 停止
  assert.equal((await session.execute({ type: 'turn.start', turnId: 'host-1', input: [{ type: 'text', text: '启动服务' }] })).ok, true);
  while (true) {
    const next = await output.next(); assert.equal(next.done, false);
    const event = next.value.event;
    if (event?.type === 'session.task.changed') tasks.push(event.task);
    if (event?.type === 'turn.completed') { assert.equal(event.outcome.status, 'succeeded'); break; }
  }
  assert.equal(session.hasBackgroundTasks(), true);
  while (!tasks.some(task => task.id === 'term-1' && task.output?.includes('listening'))) {
    const next = await output.next(); assert.equal(next.done, false);
    if (next.value.event?.type === 'session.task.changed') tasks.push(next.value.event.task);
  }
  assert.deepEqual(await session.stopBackgroundTask('term-1'), { ok: true, value: { stopped: true } });
  while (!tasks.some(task => task.id === 'term-1' && task.status === 'stopped')) {
    const next = await output.next(); assert.equal(next.done, false);
    if (next.value.event?.type === 'session.task.changed') tasks.push(next.value.event.task);
  }
  assert.equal(session.hasBackgroundTasks(), false);

  // 第二轮：后台终端自行完成退出码 0，收尾为 completed 且保留输出
  assert.equal((await session.execute({ type: 'turn.start', turnId: 'host-2', input: [{ type: 'text', text: '跑测试' }] })).ok, true);
  while (true) {
    const next = await output.next(); assert.equal(next.done, false);
    const event = next.value.event;
    if (event?.type === 'session.task.changed') tasks.push(event.task);
    if (event?.type === 'turn.completed') { assert.equal(event.outcome.status, 'succeeded'); break; }
  }
  const finished = tasks.findLast(task => task.id === 'term-2');
  assert.equal(finished?.status, 'completed');
  assert.equal(finished?.exitCode, 0);
  assert.match(finished?.output ?? '', /all ok/);
  assert.equal(session.hasBackgroundTasks(), false);
});
