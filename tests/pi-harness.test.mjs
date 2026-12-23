import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpAdapter } from '../dist/acp-adapter.js';
import { piProfile } from '../dist/acp-profiles.js';
import { BUILTIN_EXTERNAL_HARNESSES, CUSTOM_HARNESS_ID_PATTERN } from '../dist/contracts.js';
import { defaultSettings } from '../dist/settings.js';

// A stand-in for `pi --mode rpc`: JSON lines in, responses and agent events out; each launch's argv and prompt land in PI_FAKE_LOG.
const fakePi = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const log = entry => appendFileSync(process.env.PI_FAKE_LOG, JSON.stringify(entry) + '\\n');
const argv = process.argv.slice(2);
log({ argv });
const at = argv.indexOf('--session');
const sessionFile = at >= 0 ? argv[at + 1] : join(process.env.PI_FAKE_DIR, randomUUID() + '.jsonl');
const messages = existsSync(sessionFile) ? readFileSync(sessionFile, 'utf8').split('\\n').filter(Boolean).map(line => JSON.parse(line)) : [];
const state = { model: { provider: 'fake', id: 'm1' }, thinkingLevel: 'low' };
let waiting, settling;
const save = () => writeFileSync(sessionFile, messages.map(message => JSON.stringify(message)).join('\\n') + '\\n');
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
const ok = (command, id, data = {}) => send({ type: 'response', id, command: command.type, success: true, data });
createInterface({ input: process.stdin }).on('line', line => {
  const command = JSON.parse(line);
  if (command.type === 'extension_ui_response') { if (waiting) waiting(command); return; }
  switch (command.type) {
    case 'get_state': save(); return ok(command, command.id, { ...state, sessionFile });
    case 'get_available_models': return ok(command, command.id, { models: [{ provider: 'fake', id: 'm1', name: 'M1' }, { provider: 'fake', id: 'm2', name: 'M2' }] });
    case 'get_available_thinking_levels': return ok(command, command.id, { levels: ['off', 'low', 'high'] });
    case 'set_thinking_level': state.thinkingLevel = command.level; return ok(command, command.id);
    case 'set_model': state.model = { provider: command.provider, id: command.modelId }; return ok(command, command.id, state.model);
    case 'get_commands': return ok(command, command.id, { commands: [] });
    case 'get_messages': return ok(command, command.id, { messages });
    case 'steer':
      log({ steer: command.message });
      ok(command, command.id);
      send({ type: 'agent_end' });
      send({ type: 'agent_settled' });
      return;
    case 'get_session_stats':
      if (!settling) return ok(command, command.id);
      // Pi has settled, but pi-acp still awaits the last stats response.
      settling = false;
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'settling' } });
      return;
    case 'prompt': {
      log({ prompt: command.message });
      ok(command, command.id);
      messages.push({ role: 'user', content: [{ type: 'text', text: command.message }] });
      // pi keeps a call's arguments on the assistant message and its result in a toolResult message.
      if (command.message === 'run') messages.push({ role: 'assistant', content: [{ type: 'toolCall', id: 'bash-1', name: 'bash', arguments: { command: 'echo hi' } }, { type: 'toolCall', id: 'read-1', name: 'read', arguments: { path: 'a.txt', offset: 2 } }] },
        { role: 'toolResult', toolCallId: 'bash-1', toolName: 'bash', content: [{ type: 'text', text: 'hi\\n' }], details: { exitCode: 0 }, isError: false },
        { role: 'toolResult', toolCallId: 'read-1', toolName: 'read', content: [{ type: 'text', text: 'A' }], isError: false });
      const text = 'reply:' + command.message;
      messages.push({ role: 'assistant', content: [{ type: 'text', text }] });
      save();
      send({ type: 'agent_start' });
      if (command.message === 'wait') {
        send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'ready' } });
        return;
      }
      if (command.message === 'settle') {
        settling = true;
        send({ type: 'agent_end' });
        send({ type: 'agent_settled' });
        return;
      }
      if (command.message === 'confirm') {
        // Like the bundled gate extension: the call is announced, then the extension asks through ui.select before the tool runs.
        send({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_start', toolCall: { id: 'bash-1', name: 'bash', partialArgs: '{"comm' } } });
        send({ type: 'tool_execution_start', toolCallId: 'bash-1', toolName: 'bash', args: { command: 'rm -rf tmp' } });
        const asked = { id: 'ui-1', type: 'extension_ui_request', method: 'select', title: 'bash: rm -rf tmp', options: ['允许', '拒绝'] };
        log({ asked });
        send(asked);
        waiting = response => {
          log({ answered: response });
          if (response.cancelled || response.value !== '允许') {
            send({ type: 'tool_execution_end', toolCallId: 'bash-1', toolName: 'bash', result: { content: [{ type: 'text', text: 'Blocked by user' }] }, isError: true });
          } else {
            send({ type: 'tool_execution_end', toolCallId: 'bash-1', toolName: 'bash', result: { content: [{ type: 'text', text: 'removed' }], details: { exitCode: 0 } }, isError: false });
          }
          send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } });
          send({ type: 'agent_end' });
          send({ type: 'agent_settled' });
          waiting = undefined;
        };
        return;
      }
      if (command.message === 'run') {
        // Like pi, the call is announced while its arguments still stream, before the command is known.
        send({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_start', toolCall: { id: 'bash-1', name: 'bash', partialArgs: '{"comm' } } });
        send({ type: 'tool_execution_start', toolCallId: 'bash-1', toolName: 'bash', args: { command: 'echo hi' } });
        // Like pi, output streams as partial results and the end repeats it, so the end's delta is empty.
        send({ type: 'tool_execution_update', toolCallId: 'bash-1', toolName: 'bash', partialResult: { content: [{ type: 'text', text: 'hi\\n' }] } });
        send({ type: 'tool_execution_end', toolCallId: 'bash-1', toolName: 'bash', result: { content: [{ type: 'text', text: 'hi\\n' }], details: { exitCode: 0 } }, isError: false });
        send({ type: 'tool_execution_start', toolCallId: 'read-1', toolName: 'read', args: { path: 'a.txt', offset: 2 } });
        send({ type: 'tool_execution_end', toolCallId: 'read-1', toolName: 'read', result: { content: [{ type: 'text', text: 'A' }] }, isError: false });
      }
      // Like pi, each attempt ends its assistant message; a failed one carries the error, and a retry may follow.
      if (command.message === 'fail' || command.message === 'flaky') send({ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: '401 bad key' } });
      if (command.message === 'fail') {
        send({ type: 'agent_end' });
        send({ type: 'agent_settled' });
        return;
      }
      if (command.message === 'flaky') send({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' } });
      // Like pi, every assistant message ends with its own token usage; a tool loop makes several in one turn.
      if (command.message === 'usage') for (const usage of [{ input: 100, output: 20, cacheRead: 30, cacheWrite: 5 }, { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 }]) send({ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'stop', usage } });
      send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'think:' + command.message } });
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } });
      send({ type: 'agent_end' });
      send({ type: 'agent_settled' });
      return;
    }
    default: return ok(command, command.id);
  }
});
`;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pi-'));
  const pi = join(root, 'pi');
  await writeFile(pi, `#!${process.execPath}\n${fakePi}`);
  await chmod(pi, 0o755);
  const log = join(root, 'log.jsonl');
  // HOME isolates pi-acp's session map; PI_CODING_AGENT_DIR keeps the user's pi settings out.
  // The fake also stands as `pi` on PATH, where pi-acp's startup banner and update check would look for it.
  const environment = { PATH: root + ':' + process.env.PATH, HOME: root, PI_CODING_AGENT_DIR: join(root, 'agent'), PI_ACP_PI_COMMAND: pi, PI_FAKE_LOG: log, PI_FAKE_DIR: root };
  const entries = async () => (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const settings = () => ({ ...defaultSettings(), progressFeedbackText: 'FEEDBACK-MARK' });
  return { root, adapter: new AcpAdapter({ profile: piProfile(settings, environment), environment }), entries, close: () => rm(root, { recursive: true, force: true }) };
}
const value = result => { assert.equal(result.ok, true, JSON.stringify(result)); return result.value; };
async function until(iterator, type) {
  const seen = [];
  while (true) { const next = await iterator.next(); assert.equal(next.done, false); seen.push(next.value); if (next.value.kind === 'event' && next.value.event.type === type) return seen; }
}
const optionAfter = (argv, flag) => argv[argv.indexOf(flag) + 1];
/** The next interaction the agent asks for, with everything streamed before it.
 */
async function untilInteraction(iterator) {
  const seen = [];
  while (true) { const next = await iterator.next(); assert.equal(next.done, false); seen.push(next.value); if (next.value.kind === 'interaction') return seen; }
}

test('Pi 是保留的内置外部 Harness，发布包带上 pi-acp', async () => {
  assert.ok(BUILTIN_EXTERNAL_HARNESSES.includes('pi'));
  assert.equal(CUSTOM_HARNESS_ID_PATTERN.test('pi'), false);
  assert.ok(JSON.parse(await readFile('package.json', 'utf8')).files.includes('dist/pi-acp.mjs'));
});

test('Pi 经内置 pi-acp 运行：DSH 说明进系统提示，思考档位不当作权限，恢复后轮次一致，讨论只开放只读工具', { timeout: 30000 }, async () => {
  const f = await fixture();
  try {
    assert.match(String((await f.adapter.open({ kind: 'create', cwd: f.root, permissionModeId: 'blocked' })).error?.message), /Unknown permission mode|不支持/);

    const session = value(await f.adapter.open({ kind: 'create', cwd: f.root, permissionModeId: 'default', thinkingOptionId: 'high', instructions: 'HOST-MARK' }));
    const launch = (await f.entries()).filter(entry => entry.argv?.includes('--mode')).at(-1).argv;
    assert.deepEqual(launch.slice(0, 3), ['--mode', 'rpc', '--no-themes']);
    assert.match(optionAfter(launch, '--append-system-prompt'), /FEEDBACK-MARK[\s\S]*HOST-MARK/);
    assert.equal(launch.includes('--tools'), false);
    // No startup banner or update check: pi-acp would run `pi --version` (and `npm view`) before session/new returns.
    assert.equal((await f.entries()).some(entry => entry.argv?.includes('--version')), false);

    const inspection = session.inspect();
    // Read-only is not offered outside a read-only session: nothing would enforce it there.
    assert.deepEqual(inspection.permissionModes.modes.map(mode => mode.id), ['default', 'auto-read', 'ask']);
    assert.deepEqual(inspection.permissionModes.modes.filter(mode => mode.dangerous).map(mode => mode.id), ['default']);
    assert.deepEqual(inspection.catalog.thinkingOptions.map(option => option.id), ['off', 'low', 'high']);
    // The catalog keeps provider names; only the composer trigger shortens them.
    assert.deepEqual(inspection.catalog.models.map(model => model.label), ['fake/M1', 'fake/M2']);
    assert.equal(session.initialState.effectivePermissionModeId, 'default');
    assert.equal(session.initialState.effectiveThinkingOptionId, 'high');

    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-1', input: [{ type: 'text', text: 'hello' }] }));
    const seen = await until(output, 'turn.completed');
    const messages = seen.filter(entry => entry.kind === 'event' && entry.event.type === 'item.completed' && entry.event.snapshot.item.type === 'agentMessage');
    assert.deepEqual(messages.map(entry => entry.event.snapshot.item.text), ['reply:hello']);
    assert.deepEqual(seen.filter(entry => entry.kind === 'event' && entry.event.type === 'item.completed' && entry.event.snapshot.item.type === 'reasoning').map(entry => entry.event.snapshot.item.text), ['think:hello']);
    // Host instructions never enter the user's prompt.
    assert.deepEqual((await f.entries()).filter(entry => entry.prompt).map(entry => entry.prompt), ['hello']);
    const turnKey = seen.find(entry => entry.kind === 'event' && entry.event.type === 'turn.completed').event.nativeTurnRef.nativeTurnKey;

    // pi-acp shows bash only by kind and title, with output in Zed's terminal meta; other tools only by title.
    value(await session.execute({ type: 'turn.start', turnId: 'host-2', input: [{ type: 'text', text: 'run' }] }));
    const ran = await until(output, 'turn.completed');
    // The command row shows while it runs (no exit code yet), already titled by its command.
    assert.deepEqual(ran.filter(entry => entry.kind === 'event' && entry.event.type === 'item.started' && entry.event.item.itemId === 'bash-1').map(entry => entry.event.item),
      [{ type: 'commandExecution', itemId: 'bash-1', command: 'echo hi' }]);
    const tools = ran.filter(entry => entry.kind === 'event' && entry.event.type === 'item.completed').map(entry => entry.event.snapshot.item);
    const bash = tools.find(item => item.itemId === 'bash-1');
    assert.deepEqual([bash.type, bash.command, bash.output, bash.exitCode], ['commandExecution', 'echo hi', 'hi\n', 0]);
    const read = tools.find(item => item.itemId === 'read-1');
    assert.deepEqual([read.type, read.toolName, read.arguments], ['toolExecution', 'read', { file_path: 'a.txt', offset: 2 }]);

    value(await session.execute({ type: 'thinking.select', thinkingOptionId: 'off' }));
    assert.equal(value(await session.execute({ type: 'permissionMode.select', permissionModeId: 'default' })).completed, true);
    assert.equal((await session.execute({ type: 'permissionMode.select', permissionModeId: 'bogus' })).ok, false);
    // From full access no gate restarts Pi, so a read-only pick here would only relabel it.
    assert.equal((await session.execute({ type: 'permissionMode.select', permissionModeId: 'plan' })).ok, false);
    const nativeRef = session.initialState.nativeRef;
    await session.close();

    const resumed = value(await f.adapter.open({ kind: 'resume', cwd: f.root, nativeRef, permissionModeId: 'default', instructions: 'HOST-MARK' }));
    const turns = value(await resumed.readSnapshot()).turns;
    assert.equal(turns.length, 2);
    assert.equal(turns[0].nativeTurnRef.nativeTurnKey, turnKey);
    // Replay recovers each call's command and arguments from the assistant message.
    const replayed = turns[1].items.map(entry => entry.item ?? entry);
    assert.equal(replayed.find(item => item.itemId === 'bash-1').command, 'echo hi');
    assert.deepEqual(replayed.find(item => item.itemId === 'read-1').arguments, { file_path: 'a.txt', offset: 2 });
    await resumed.close();

    // Probing the harness leaves no entry in pi-acp's session map.
    const sessionMap = async () => Object.keys(JSON.parse(await readFile(join(f.root, '.pi', 'pi-acp', 'session-map.json'), 'utf8')).sessions);
    const mapped = await sessionMap();
    assert.equal((await f.adapter.inspect({ cwd: f.root })).status, 'ready');
    assert.deepEqual(await sessionMap(), mapped);

    const discussion = value(await f.adapter.open({ kind: 'create', cwd: f.root, permissionModeId: 'plan', discussion: true }));
    const readOnly = (await f.entries()).filter(entry => entry.argv?.includes('--mode')).at(-1).argv;
    assert.equal(optionAfter(readOnly, '--tools'), 'read,grep,find,ls');
    assert.equal(discussion.initialState.effectivePermissionModeId, 'plan');
    const discussionRef = discussion.initialState.nativeRef;
    await discussion.close();
    // Pi has no permission system: a resumed discussion must come back with the same read-only tools.
    const rejoined = value(await f.adapter.open({ kind: 'resume', cwd: f.root, nativeRef: discussionRef, permissionModeId: 'plan', discussion: true }));
    const resumedArgv = (await f.entries()).filter(entry => entry.argv?.includes('--mode')).at(-1).argv;
    assert.ok(resumedArgv.includes('--session'));
    assert.equal(optionAfter(resumedArgv, '--tools'), 'read,grep,find,ls');
    await rejoined.close();
  } finally { await f.adapter.close(); await f.close(); }
});

test('Pi 运行中插话只注入一次，收尾时交回宿主排队，不另开轮次', { timeout: 30000 }, async () => {
  const f = await fixture();
  try {
    const session = value(await f.adapter.open({ kind: 'create', cwd: f.root, permissionModeId: 'default' }));
    assert.equal(typeof session.steer, 'function');
    const output = session.outputs[Symbol.asyncIterator]();
    const start = text => session.execute({ type: 'turn.start', turnId: text, input: [{ type: 'text', text }] });
    value(await start('wait'));
    await until(output, 'item.started');
    value(await session.steer([{ type: 'text', text: 'now' }]));
    assert.equal((await until(output, 'turn.completed')).at(-1).event.outcome.status, 'succeeded');
    value(await start('settle'));
    await until(output, 'item.started');
    assert.equal((await session.steer([{ type: 'text', text: 'later' }])).error?.code, 'invalidState');
    await until(output, 'turn.completed');
    value(await start('later'));
    await until(output, 'turn.completed');
    assert.deepEqual((await f.entries()).filter(entry => entry.prompt || entry.steer),
      [{ prompt: 'wait' }, { steer: 'now' }, { prompt: 'settle' }, { prompt: 'later' }]);
    await session.close();
  } finally { await f.adapter.close(); await f.close(); }
});

test('Pi 回复失败时上报轮次错误，重试成功的回合不显示错误', { timeout: 30000 }, async () => {
  const f = await fixture();
  try {
    const session = value(await f.adapter.open({ kind: 'create', cwd: f.root, permissionModeId: 'default' }));
    const output = session.outputs[Symbol.asyncIterator]();
    const run = async (turnId, text) => {
      value(await session.execute({ type: 'turn.start', turnId, input: [{ type: 'text', text }] }));
      return until(output, 'turn.completed');
    };
    const failed = (await run('host-1', 'fail')).at(-1).event.outcome;
    assert.equal(failed.status, 'failed');
    assert.match(failed.error.message, /401 bad key/);
    const retried = await run('host-2', 'flaky');
    assert.equal(retried.at(-1).event.outcome.status, 'succeeded');
    assert.deepEqual(retried.filter(entry => entry.event?.type === 'item.completed' && entry.event.snapshot.item.type === 'agentMessage').map(entry => entry.event.snapshot.item.text), ['reply:flaky']);
    await session.close();
  } finally { await f.adapter.close(); await f.close(); }
});

test('Pi 每轮的 token 用量按助手消息累加后上报，跨轮累计', { timeout: 30000 }, async () => {
  const f = await fixture();
  try {
    const session = value(await f.adapter.open({ kind: 'create', cwd: f.root, permissionModeId: 'default' }));
    const output = session.outputs[Symbol.asyncIterator]();
    const usageAfter = async (turnId) => {
      value(await session.execute({ type: 'turn.start', turnId, input: [{ type: 'text', text: 'usage' }] }));
      return (await until(output, 'turn.completed')).filter(entry => entry.kind === 'event' && entry.event.type === 'session.usage.changed' && entry.event.usage.totalTokens !== undefined).at(-1)?.event.usage;
    };
    // HostUsage counts cached input inside inputTokens: 110 fresh + 30 read + 5 written.
    assert.deepEqual((({ inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens, totalTokens }) => ({ inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens, totalTokens }))(await usageAfter('host-1')),
      { inputTokens: 145, cachedInputTokens: 30, cacheWriteInputTokens: 5, outputTokens: 22, totalTokens: 167 });
    assert.equal((await usageAfter('host-2')).totalTokens, 334);
    await session.close();
  } finally { await f.adapter.close(); await f.close(); }
});

test('Pi 逐条确认：启动加载门禁扩展，工具调用先经宿主批准，拒绝即阻断', { timeout: 30000 }, async () => {
  const f = await fixture();
  try {
    const session = value(await f.adapter.open({ kind: 'create', cwd: f.root, permissionModeId: 'ask' }));
    const launch = (await f.entries()).filter(entry => entry.argv?.includes('--mode')).at(-1).argv;
    assert.equal(launch.includes('--extension'), true);
    assert.ok(launch.some((arg, index) => arg === '--extension' && launch[index + 1].endsWith('pi-permission-gate.mjs')), 'the gate extension is loaded');
    assert.equal(session.initialState.effectivePermissionModeId, 'ask');
    const output = session.outputs[Symbol.asyncIterator]();

    // Allowed: the approval reaches the host as an interaction; "允许" runs the call.
    value(await session.execute({ type: 'turn.start', turnId: 'host-1', input: [{ type: 'text', text: 'confirm' }] }));
    let seen = await untilInteraction(output);
    const approval = seen.at(-1).interaction;
    assert.equal(approval.type, 'approval');
    // pi-acp titles the request with the extension's select title; the adapter keeps it as the approval title.
    assert.match(approval.title, /bash: rm -rf tmp/);
    assert.deepEqual(approval.actions.map(action => action.effect), ['allowOnce', 'denyOnce']);
    value(await session.execute({ type: 'interaction.respond', interactionId: approval.interactionId, response: { type: 'approval', actionId: approval.actions[0].id } }));
    seen = await until(output, 'turn.completed');
    const done = seen.filter(entry => entry.kind === 'event' && entry.event.type === 'item.completed').map(entry => entry.event.snapshot.item);
    assert.deepEqual([done[0].command, done[0].output, done[0].exitCode], ['rm -rf tmp', 'removed', 0]);
    assert.equal((await f.entries()).filter(entry => entry.answered).at(-1).answered.value, '允许');

    // Denied: the call ends as an error and the model is told so.
    value(await session.execute({ type: 'turn.start', turnId: 'host-2', input: [{ type: 'text', text: 'confirm' }] }));
    seen = await untilInteraction(output);
    const second = seen.at(-1).interaction;
    value(await session.execute({ type: 'interaction.respond', interactionId: second.interactionId, response: { type: 'approval', actionId: second.actions[1].id } }));
    seen = await until(output, 'turn.completed');
    const deniedSnapshot = seen.filter(entry => entry.kind === 'event' && entry.event.type === 'item.completed').map(entry => entry.event.snapshot).find(snapshot => snapshot.item.itemId === 'bash-1');
    // A refused call ends failed with the gate's reason as its output, so the model and the transcript both see the refusal.
    assert.deepEqual([deniedSnapshot.item.command, deniedSnapshot.outcome.status, deniedSnapshot.item.output], ['rm -rf tmp', 'failed', 'Blocked by user']);
    assert.equal((await f.entries()).filter(entry => entry.answered).at(-1).answered.value, '拒绝');
    await session.close();
  } finally { await f.adapter.close(); await f.close(); }
});

test('Pi 只读免问不问只读工具；切换到逐条确认会重启进程并沿用新模式', { timeout: 30000 }, async () => {
  const f = await fixture();
  try {
    const session = value(await f.adapter.open({ kind: 'create', cwd: f.root, permissionModeId: 'auto-read' }));
    const gate = argv => argv.some((arg, index) => arg === '--extension' && argv[index + 1].endsWith('pi-permission-gate.mjs'));
    assert.equal(gate((await f.entries()).filter(entry => entry.argv?.includes('--mode')).at(-1).argv), true);
    assert.equal(session.initialState.effectivePermissionModeId, 'auto-read');
    const output = session.outputs[Symbol.asyncIterator]();
    // `run` performs read and bash; the fake has no gate, so the adapter itself must not ask here (the gate is pi-side).
    value(await session.execute({ type: 'turn.start', turnId: 'host-1', input: [{ type: 'text', text: 'run' }] }));
    const seen = await until(output, 'turn.completed');
    assert.equal(seen.some(entry => entry.kind === 'interaction'), false);

    // Switching policy closes the process: the next turn resumes on a new one launched with the ask policy.
    const before = (await f.entries()).filter(entry => entry.argv?.includes('--mode')).length;
    assert.equal(value(await session.execute({ type: 'permissionMode.select', permissionModeId: 'ask' })).completed, true);
    const states = [];
    let closed = false;
    for (;;) { const next = await output.next(); if (next.done) { closed = true; break; } if (next.value.kind === 'event' && next.value.event.type === 'session.state.changed') states.push(next.value.event.state.effectivePermissionModeId); }
    assert.equal(closed, true, 'the live process ends so the next turn relaunches with the new policy');
    assert.equal(states.at(-1), 'ask');
    const launches = await f.entries();
    assert.equal(launches.filter(entry => entry.argv?.includes('--mode')).length, before, 'no relaunch until the next turn');
  } finally { await f.adapter.close(); await f.close(); }
});
