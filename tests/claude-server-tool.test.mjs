import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { AcpAdapter } from '../dist/acp-adapter.js';

// Exercise the adapter shipped to users, including the build-time patch.
const bundle = await readFile(new URL('../dist/claude-agent-acp.mjs', import.meta.url), 'utf8');
const slice = (from, to) => {
 const start = bundle.indexOf(from), end = bundle.indexOf(to, start);
 assert.ok(start >= 0 && end > start, '构建产物中必须存在：' + from);
 return bundle.slice(start, end);
};
const dispatched = slice('var MAX_DISPATCHED_TOOL_CALLS', 'var MAX_REACHED_TOOL_USES');
const settle = slice('const settleActive = async', 'const failActive = ');

async function endTurn(blocks) {
 const reports = [], failures = [], resolved = [];
 const ids = blocks.map(block => block.id);
 const turn = { foregroundToolCallIds: new Set(ids), resolve: result => resolved.push(result.stopReason) };
 const session = { activeTurn: turn, turnQueue: [turn], liveBackgroundTasks: new Map(), emittedToolCalls: new Set(ids) };
 const run = runInNewContext(`(function () { ${dispatched}\n${settle}\nrecordDispatchedToolUses(session, blocks); return settleActive({ stopReason: 'end_turn' }); })`, {
  session, blocks, params: { sessionId: 's1' },
  AcpToolCallRenderer: class { unfinished(call) { return call; } },
  closeToolCall: async (id, report) => { session.emittedToolCalls.delete(id); reports.push([id, report.ran]); },
  failActiveWithSessionFailure: async (_kind, _error, message) => { failures.push(message); },
  RequestError: { internalError: () => ({}) }, errorKindData: () => ({}),
  isHeldOpen: () => false, disarmForceCancel: () => {}, sweepStreamedToolInputs: () => {},
 });
 await run.call({ logger: { error: () => {} } });
 return { reports, failures, resolved };
}

test('Claude 服务端工具（advisor）没有结果时，正常结束的轮次不报失败', async () => {
 assert.deepEqual(await endTurn([{ type: 'server_tool_use', id: 'srvtoolu_1', name: 'advisor' }]),
  { reports: [['srvtoolu_1', false]], failures: [], resolved: ['end_turn'] });
});

for (const type of ['tool_use', 'mcp_tool_use']) test('Claude 本机执行的工具没有结果时，轮次仍报失败：' + type, async () => {
 const { reports, failures, resolved } = await endTurn([{ type: 'server_tool_use', id: 'srvtoolu_1', name: 'advisor' }, { type, id: 'toolu_1', name: 'Bash' }]);
 assert.deepEqual(reports, [['srvtoolu_1', false], ['toolu_1', true]]);
 assert.deepEqual(failures, ['Claude ended the turn without returning results for tool calls: toolu_1']);
 assert.deepEqual(resolved, []);
});

test('Claude 被放弃的 advisor 调用不留下失败的工具行，重试成功的调用照常显示', { timeout: 10000 }, async t => {
 const cwd = await mkdtemp(join(tmpdir(), 'claude-server-tool-'));
 const peer = `
import { createInterface } from 'node:readline';
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const update = value => send({ method: 'session/update', params: { sessionId: 'native-srv', update: value } });
const call = (toolCallId, extra) => update({ sessionUpdate: 'tool_call_update', toolCallId, ...extra });
createInterface({ input: process.stdin }).on('line', line => {
 const { id, method, params } = JSON.parse(line);
 if (method === 'initialize') return send({ id, result: { protocolVersion: 2, info: { name: 'peer', version: '1' }, capabilities: {}, authMethods: [] } });
 if (method === 'session/new') return send({ id, result: { sessionId: 'native-srv', configOptions: [], availableCommands: [] } });
 if (method === 'session/close') return send({ id, result: {} });
 if (method !== 'session/prompt') return;
 update({ sessionUpdate: 'user_message', messageId: 'u-1', content: params.prompt });
 send({ id, result: { messageId: 'u-1' } });
 for (const toolCallId of ['srvtoolu_1', 'srvtoolu_2']) call(toolCallId, { name: 'advisor', title: 'advisor', kind: 'other', status: 'pending', rawInput: {} });
 call('srvtoolu_2', { status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] });
 call('srvtoolu_1', { status: 'cancelled', content: [{ type: 'content', content: { type: 'text', text: 'Claude stopped this tool call before it ran.' } }] });
 update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
});`;
 const adapter = new AcpAdapter({ profile: { harnessId: 'claude-code', protocolVersion: 2, spawn: env => ({ command: process.execPath, args: ['--input-type=module', '-e', peer], env }) }, environment: process.env });
 t.after(async () => { await adapter.close(); await rm(cwd, { recursive: true, force: true }); });
 const opened = await adapter.open({ kind: 'create', cwd }); assert.equal(opened.ok, true);
 const session = opened.value, output = session.outputs[Symbol.asyncIterator](), items = [];
 assert.equal((await session.execute({ type: 'turn.start', turnId: 'host-1', input: [{ type: 'text', text: '评审' }] })).ok, true);
 while (true) {
  const next = await output.next(); assert.equal(next.done, false);
  const event = next.value.event;
  if (event?.type === 'item.completed') items.push([event.snapshot.item.itemId, event.snapshot.outcome.status]);
  if (event?.type === 'turn.completed') { assert.equal(event.outcome.status, 'succeeded', JSON.stringify(event)); break; }
 }
 assert.deepEqual(items, [['srvtoolu_2', 'succeeded']]);
});
