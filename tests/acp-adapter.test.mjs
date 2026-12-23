import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { AcpAdapter, modelRef, formOf, formContent } from '../dist/acp-adapter.js';
import { validateHostInteractionResponse } from '../dist/contracts.js';
import { devinProfile, claudeProfile, codexProfile, codexPlugins, codexTurnOutcomes } from '../dist/acp-profiles.js';
import { Context } from '@deepseek-ai/cordis';
import Agents from '@deepseek-ai/dsh-agent';
import Loop from '@deepseek-ai/dsh-agent-loop';
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm';
import Sessions from './sessions.mjs';
import Projections from '@deepseek-ai/dsh-session-projection';
import Prompt from '@deepseek-ai/dsh-system-prompt';
import Tools from './tools.mjs';
import { Bindings } from '../dist/bindings.js';
import { DshRunner } from '../dist/dsh-runner.js';

// A stateful ACP agent written with the official SDK: its history survives across processes through a JSON file so
// session/load can replay it, and every host answer it receives is checked before the turn ends.
// The peer runs from the session's cwd, so the SDK is addressed by absolute URL.
const peer = `
import { agent, ndJsonStream, RequestError } from '${import.meta.resolve('@agentclientprotocol/sdk/unstable')}';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
const history = process.env.PEER_HISTORY;
const load = () => { try { return JSON.parse(readFileSync(history, 'utf8')); } catch { return []; } };
const save = entries => writeFileSync(history, JSON.stringify(entries));
const note = value => appendFileSync(process.env.PEER_LOG, JSON.stringify(value) + '\\n');
let ctx, sessionId = 'native-session', current = { mode: 'agent', model: 'gpt-5.5', effort: 'high', collaboration: 'default', fast: false }, cancelled = false, steered;
const options = () => [
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: current.mode, options: [{ value: 'read-only', name: 'Ask' }, { value: 'agent', name: 'Approve for me' }, { value: 'agent-full-access', name: 'Full access', _meta: { kind: 'full_access' } }] },
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: current.model, options: [{ value: 'gpt-5.5', name: 'GPT-5.5' }, { value: 'gpt-5.5-mini', name: 'Mini' }, { value: 'opus[1m]', name: 'Opus' }], _meta: { jetbrains: { air: { version: 1, recommendedValue: 'gpt-5.5-mini' } } } },
  { id: 'reasoning_effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: current.effort, options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
  { id: 'collaboration_mode', name: 'Collaboration mode', category: 'collaboration_mode', type: 'select', currentValue: current.collaboration, options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] },
  { id: 'fast-mode', name: 'Fast', category: 'model_config', type: 'boolean', currentValue: current.fast },
];
const opened = () => ({ modes: { currentModeId: current.mode, availableModes: [{ id: 'read-only', name: 'Ask', _meta: { kind: 'standard' } }, { id: 'agent', name: 'Approve for me' }, { id: 'agent-full-access', name: 'Full access', _meta: { kind: 'full_access' } }] },
  configOptions: options(), models: { availableModels: [{ modelId: 'gpt-5.5[low]', name: '' }, { modelId: 'gpt-5.5[high]', name: '' }, { modelId: 'gpt-5.5-mini[low]', name: '' }], currentModelId: 'gpt-5.5[high]' } });
const update = (update) => ctx.notify('session/update', { sessionId, update });
const commands = () => update({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: '$probe-skill', description: 'probe', input: null }, { name: 'status', description: 'Show status', input: { hint: 'none' } }] });
let counter = 0;
const app = agent({ name: 'peer' })
  .onRequest('initialize', ({ params, client }) => { ctx = client; note({ initialize: params.clientCapabilities, instructions: process.env.PEER_INSTRUCTIONS ?? null }); return { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { fork: {}, resume: {}, close: {} } }, authMethods: [], ...(process.env.NO_STEERING ? {} : { _meta: { steering: { supported: true } } }) }; })
  .onRequest('session/new', async ({ params, client }) => { ctx = client; note({ new: params }); setTimeout(commands, 10);
    if (process.env.DELAY_MODELS) {
      setTimeout(() => update({sessionUpdate: 'config_option_update', configOptions: options()}), 80);
      return {sessionId, configOptions: []};
    }
    return { sessionId, ...opened() }; })
  .onRequest('session/load', async ({ params, client }) => {
    ctx = client;
    if (params.sessionId !== sessionId) process.exit(22);
    note({ load: { additionalDirectories: params.additionalDirectories ?? null, mcpServers: params.mcpServers } });
    for (const entry of load()) {
      await update({ sessionUpdate: 'user_message_chunk', messageId: entry.userId, content: { type: 'text', text: entry.input } });
      for (const replayed of entry.updates ?? []) await update(replayed);
      if (entry.reply) await update({ sessionUpdate: 'agent_message_chunk', messageId: entry.replyId, content: { type: 'text', text: entry.reply } });
    }
    setTimeout(commands, 10);
    return opened();
  })
  .onRequest('session/fork', async ({ params }) => { note({ fork: params._meta ?? null, forkDirectories: params.additionalDirectories ?? null }); return { sessionId: 'forked-' + (params._meta?.jetbrains?.air?.fork?.messageId ?? 'all') }; })
  .onRequest('session/close', async () => ({}))
  .onRequest('session/set_config_option', async ({ params }) => { if (params.configId === 'model') current.model = params.value; else if (params.configId === 'reasoning_effort') current.effort = params.value; else if (params.configId === 'mode') current.mode = params.value; else if (params.configId === 'collaboration_mode') current.collaboration = params.value; else if (params.configId === 'fast-mode') current.fast = params.value; else process.exit(23); return { configOptions: options() }; })
  .onRequest('session/set_mode', async ({ params }) => { current.mode = params.modeId; await update({ sessionUpdate: 'current_mode_update', currentModeId: params.modeId }); return {}; })
  .onRequest('_session/steering', value => value, async ({ params }) => { steered = params.prompt[0].text; return { outcome: 'injected' }; })
  .onRequest('_session/async_task/stop', value => value, async ({ params }) => {
    note({ stopTask: params });
    await update({ sessionUpdate: 'async_task_state_update', asyncTaskId: params.asyncTaskId, state: 'stopped' });
    return { stopped: true };
  })
  .onNotification('session/cancel', () => { cancelled = true; })
  .onRequest('session/prompt', async ({ params, client }) => {
    ctx = client; cancelled = false;
    const raw = params.prompt.filter(b => b.type === 'text').map(b => b.text).join('');
    note({ prompt: raw });
    const text = raw.replace('[HOST]', '');
    if (text === 'checkpoint-edit') writeFileSync('tracked.txt', 'after');
    const image = params.prompt.find(b => b.type === 'image');
    // Claude Code answers the local command with a line of its own, before any turn of the user's exists.
    if (text.startsWith('/rename ')) { await update({ sessionUpdate: 'agent_message_chunk', messageId: 'rename', content: { type: 'text', text: 'Session renamed to: ' + text.slice(8) } }); return { stopReason: 'end_turn' }; }
    const turn = ++counter, userId = 'u' + turn, replyId = 'm' + turn;
    const entries = load();
    const reply = async body => { await update({ sessionUpdate: 'agent_message_chunk', messageId: replyId, content: { type: 'text', text: body } }); entries.push({ input: raw, userId, reply: body, replyId }); save(entries); };
    // Both bundled adapters report inputTokens without cached tokens (codex-acp toTokenCount, claude-agent-acp sessionUsage);
    // the fixture mirrors that wire shape, so cached input travels only in its own buckets.
    const end = usage => ({ stopReason: 'end_turn', usage: usage ?? { inputTokens: 100 * turn, outputTokens: 10 * turn, cachedReadTokens: 5 * turn, cachedWriteTokens: 2 * turn, totalTokens: 117 * turn } });
    if (text === 'frame-boundary') {
      const frame = { jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'frame', title: 'MCP', status: 'completed', rawInput: {}, content: [{ type: 'content', content: { type: 'text', text: '' } }] } } };
      frame.params.update.content[0].content.text = 'x'.repeat(32 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(frame)));
      process.stdout.write(JSON.stringify(frame) + '\\n');
      await reply('frame accepted'); return end();
    }
    if (text === 'oversized') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x'.repeat(32 * 1024 * 1024) } } } }) + '\\n');
      return new Promise(() => {});
    }
    if (text === 'cancel') { entries.push({ input: raw, userId }); save(entries); while (!cancelled) await new Promise(r => setTimeout(r, 10)); return { stopReason: 'cancelled' }; }
    // A wedged native turn: it ignores the cancel and never answers (Codex after an interrupted cua_repl call).
    if (text === 'stuck') {
      await update({ sessionUpdate: 'tool_call', toolCallId: 'cua', title: 'mcp.cua_repl.js', kind: 'execute', status: 'in_progress',
        rawInput: { server: 'cua_repl', tool: 'js', arguments: { code: "await cua.getApp('Simulator')" } } });
      return new Promise(() => {});
    }
    if (text === 'wait') { while (!steered) await new Promise(r => setTimeout(r, 10)); await reply('steered:' + steered); return end(); }
    if (text === 'auth-required') throw new RequestError(-32000, 'Please sign in');
    if (text === 'auth') {
      await ctx.notify('_auth/status_update', { authStatus: { kind: 'none', label: 'Not logged in' } });
      await reply('auth updated'); return end();
    }
    if (text === 'approve' || text === 'approve-air') {
      // AIR names no kind on the request; the tool call it gates was announced with one.
      if (text === 'approve-air') await update({ sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'Read notes', kind: 'read', status: 'pending', rawInput: {} });
      const answer = await client.request('session/request_permission', { sessionId, toolCall: { toolCallId: 'call-1', title: 'Run npm test', ...(text === 'approve' ? { kind: 'execute' } : {}), status: 'pending', rawInput: { command: 'npm test' } },
        options: [{ optionId: 'allow-once', name: 'Yes', kind: 'allow_once' }, { optionId: 'allow-session', name: 'Yes, this session', kind: 'allow_always' }, { optionId: 'reject', name: 'No', kind: 'reject_once' }], _meta: text === 'approve-air' ? { jetbrains: { air: { version: 1, permission: { version: 1, title: 'x'.repeat(500), description: 'AIR reason' } } } } : { permission: { version: 1, title: 'Run command?', description: 'Reason: tests' } } });
      note({ permission: answer });
      await reply('approved:' + answer.outcome.optionId); return end();
    }
    if (text === 'form') {
      const answer = await client.request('elicitation/create', { sessionId, mode: 'form', message: 'Choose region', requestedSchema: { type: 'object', required: ['region', 'token'], properties: {
        region: { type: 'string', title: 'Region', oneOf: [{ const: 'us', title: 'US' }, { const: 'eu', title: 'EU', description: 'Europe' }] },
        features: { type: 'array', title: 'Features', items: { anyOf: [{ const: 'logs', title: 'Logs' }, { const: 'metrics', title: 'Metrics' }] } },
        token: { type: 'string', title: 'Token', _meta: { codex: { isSecret: true } } },
        question_0: { type: 'string', title: 'Pick', oneOf: [{ const: 'A', title: 'A' }, { const: 'B', title: 'B' }] },
        question_0_custom: { type: 'string', title: 'Other', description: 'Type your own answer, or add a note to the option you chose above (optional).' },
      } } });
      note({ form: answer });
      await reply('form:' + answer.action); return end();
    }
    if (text === 'url') { const answer = await client.request('elicitation/create', { sessionId, mode: 'url', elicitationId: 'e1', message: 'Sign in', url: 'https://example.com/auth' }); note({ url: answer }); await reply('url:' + answer.action); return end(); }
    if (text === 'phases') {
      await update({ sessionUpdate: 'agent_message_chunk', messageId: replyId + '-commentary', content: { type: 'text', text: 'working' }, _meta: { codex: { phase: 'commentary' } } });
      await update({ sessionUpdate: 'agent_message_chunk', messageId: replyId, content: { type: 'text', text: 'done' }, _meta: { codex: { phase: 'final_answer' } } });
      return end();
    }
    if (text === 'codex-command') {
      await update({ sessionUpdate: 'agent_message_chunk', messageId: replyId + '-commentary', content: { type: 'text', text: '先检查当前改动。' }, _meta: { codex: { phase: 'commentary' } } });
      await update({ sessionUpdate: 'tool_call', toolCallId: 'codex-cmd', title: 'git status --short', kind: 'execute', status: 'in_progress', rawInput: { command: 'git status --short', cwd: '/tmp' } });
      await update({ sessionUpdate: 'tool_call_update', toolCallId: 'codex-cmd', status: 'completed', rawOutput: { output: '', exitCode: 0 } });
      await update({ sessionUpdate: 'agent_message_chunk', messageId: replyId, content: { type: 'text', text: '检查完成。' }, _meta: { codex: { phase: 'final_answer' } } });
      return end();
    }
    if (text === 'skill-warning') {
      await update({ sessionUpdate: 'session_info_update', _meta: { jetbrains: { air: { version: 1, sessionFailure: {
        id: sessionId + ':notice:1', revision: 1, category: 'unknown', severity: 'warning',
        title: 'Skill descriptions were shortened to fit the skills context budget. Disable unused skills or plugins to leave more room for the rest.', actions: [],
      } } } } });
      await reply('reply:' + text); return end();
    }
    if (text === 'wire' || text === 'notice-only') {
      const updates = JSON.parse(readFileSync(process.env.PEER_UPDATES, 'utf8'));
      for (const entry of updates) await update(entry);
      if (text === 'wire') await update({ sessionUpdate: 'agent_message_chunk', messageId: replyId, content: { type: 'text', text: 'done' } });
      entries.push({ input: raw, userId, ...(text === 'wire' ? { reply: 'done', replyId } : {}), updates }); save(entries);
      return end();
    }
    if (text === 'codex-v2') {
      const updates = JSON.parse(readFileSync(process.env.PEER_UPDATES, 'utf8'));
      for (const entry of updates) await update(entry);
      await update({ sessionUpdate: 'subagent_spawned', subagentSessionId: 'child-v2', name: 'worker', task: 'Run command', capabilities: {} });
      for (const entry of updates) await ctx.notify('session/update', { sessionId: 'child-v2', update: entry });
      await update({ sessionUpdate: 'subagent_state_update', subagentSessionId: 'child-v2', state: 'completed' });
      await update({ sessionUpdate: 'agent_message_chunk', messageId: replyId, content: { type: 'text', text: 'done' } });
      entries.push({ input: raw, userId, reply: 'done', replyId, updates }); save(entries);
      return end();
    }
    if (text === 'tool') {
      await update({ sessionUpdate: 'agent_thought_chunk', messageId: 'th1', content: { type: 'text', text: 'thinking' } });
      // Claude streams command before the required description; the client must not freeze the incomplete input.
      await update({ sessionUpdate: 'tool_call', toolCallId: 'cmd', title: 'echo hi', name: 'Bash', kind: 'execute', status: 'pending', rawInput: { command: 'echo hi', cwd: '/tmp' } });
      await update({ sessionUpdate: 'tool_call_update', toolCallId: 'cmd', title: 'echo hi', status: 'in_progress', rawInput: { command: 'echo hi', cwd: '/tmp', description: 'Say hi' }, content: [{ type: 'content', content: { type: 'text', text: 'Say hi' } }] });
      await update({ sessionUpdate: 'tool_call_update', toolCallId: 'cmd', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'formatted hi' } }], rawOutput: { output: 'hi\\n', exitCode: 0 } });
      await update({ sessionUpdate: 'tool_call', toolCallId: 'edit', title: 'Edit a.txt', name: 'Edit', kind: 'edit', status: 'in_progress', rawInput: { file_path: '/tmp/a.txt', old_string: 'old', new_string: 'new' } });
      await update({ sessionUpdate: 'tool_call_update', toolCallId: 'edit', status: 'completed', content: [{ type: 'diff', path: '/tmp/a.txt', oldText: 'old', newText: 'new' }] });
      await update({ sessionUpdate: 'tool_call', toolCallId: 'grep', title: 'grep x', name: 'Grep', kind: 'search', status: 'completed', rawInput: { pattern: 'x', path: 'src', glob: '*.ts', output_mode: 'content' } });
      await update({ sessionUpdate: 'tool_call', toolCallId: 'ask', title: 'Pick?', name: 'AskUserQuestion', kind: 'other', status: 'in_progress', rawInput: { questions: [{ question: 'Pick?' }] } });
      await update({ sessionUpdate: 'tool_call_update', toolCallId: 'ask', status: 'completed' });
      await update({ sessionUpdate: 'tool_call', toolCallId: 'read', title: "Read file 'b.txt'", kind: 'read', status: 'completed', locations: [{ path: '/tmp/b.txt' }] });
      await update({ sessionUpdate: 'tool_call', toolCallId: 'search', title: "Search for 'foo' in src", kind: 'search', status: 'completed' });
      await update({ sessionUpdate: 'tool_call', toolCallId: 'web', title: 'Web search: acp', kind: 'search', status: 'completed', rawInput: { type: 'webSearch', id: 'web', query: 'acp', action: { type: 'search', query: 'acp' } } });
      await update({ sessionUpdate: 'tool_call', toolCallId: 'patch', title: 'Editing files', kind: 'edit', status: 'completed', content: [{ type: 'diff', path: '/tmp/c.txt', oldText: null, newText: 'c' }, { type: 'diff', path: '/tmp/d.txt', oldText: 'd0', newText: 'd1' }] });
      await update({ sessionUpdate: 'plan', entries: [{ content: 'step one', priority: 'high', status: 'in_progress' }] });
      await update({ sessionUpdate: 'compaction_update', compactionId: 'c1', status: 'in_progress' });
      await update({ sessionUpdate: 'compaction_update', compactionId: 'c1', status: 'completed' });
      await update({ sessionUpdate: 'usage_update', used: 4200, size: 200000, _meta: { account: { credits: { usedPercent: 7, periodType: 'five_hour' } } } });
      await reply('tools done'); return end();
    }
    if (text === 'claude-subagent') {
      // Claude Code (no native subagent sessions): the Agent call stays in the main session, the subagent's own events carry its id.
      const tag = { claudeCode: { parentToolUseId: 'agent-1' } };
      const updates = [
        { sessionUpdate: 'tool_call', toolCallId: 'agent-1', name: 'Agent', title: 'Find auth', kind: 'think', status: 'pending', rawInput: { description: 'Find auth', prompt: 'Search auth code', subagent_type: 'Explore' }, _meta: { claudeCode: { toolName: 'Agent', subagent: true } } },
        { sessionUpdate: 'agent_thought_chunk', messageId: 'sub-th', content: { type: 'text', text: 'looking' }, _meta: tag },
        { sessionUpdate: 'agent_message_chunk', messageId: 'sub-m', content: { type: 'text', text: 'Searching ' }, _meta: tag },
        { sessionUpdate: 'agent_message_chunk', messageId: 'sub-m', content: { type: 'text', text: 'now' }, _meta: tag },
        { sessionUpdate: 'tool_call', toolCallId: 'sub-grep', name: 'Grep', title: 'grep auth', kind: 'search', status: 'pending', rawInput: { pattern: 'auth' }, _meta: { claudeCode: { toolName: 'Grep', parentToolUseId: 'agent-1' } } },
        { sessionUpdate: 'tool_call_update', toolCallId: 'sub-grep', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'src/auth.ts' } }], _meta: tag },
        { sessionUpdate: 'tool_call_update', toolCallId: 'agent-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'auth lives in src/auth.ts' } }], _meta: { claudeCode: { toolName: 'Agent' } } },
      ];
      for (const entry of updates) await update(entry);
      await update({ sessionUpdate: 'agent_message_chunk', messageId: replyId, content: { type: 'text', text: 'found it' } });
      entries.push({ input: raw, userId, reply: 'found it', replyId, updates }); save(entries);
      return end();
    }
    if (text === 'claude-background-agent') {
      // claude-agent-acp 0.84 replays a background-launched Agent call's result as a bare update: the call id, no tool name.
      const updates = [
        { sessionUpdate: 'tool_call', toolCallId: 'agent-bg', name: 'Agent', title: 'Map pages', kind: 'think', status: 'pending', rawInput: { description: 'Map pages', prompt: 'List the pages' }, _meta: { claudeCode: { toolName: 'Agent' } } },
        { sessionUpdate: 'tool_call_update', toolCallId: 'agent-bg', status: 'completed' },
      ];
      for (const entry of updates) await update(entry);
      await update({ sessionUpdate: 'agent_message_chunk', messageId: replyId, content: { type: 'text', text: 'launched' } });
      entries.push({ input: raw, userId, reply: 'launched', replyId, updates }); save(entries);
      return end();
    }
    if (text === 'claude-background-task') {
      // Claude Code: the prompt ends while a backgrounded shell runs; its completion wakes the agent, which then writes with no
      // prompt in flight and closes the cycle with a usage_update naming what it answered. History replays the cycle as a turn
      // opened by the notification text, which is never forwarded live.
      const follow = [
        { sessionUpdate: 'agent_message_chunk', messageId: 'f1', content: { type: 'text', text: 'task finished' } },
        { sessionUpdate: 'tool_call', toolCallId: 'follow-read', name: 'Read', title: 'read result', kind: 'read', status: 'pending', rawInput: { file_path: '/tmp/out' } },
        { sessionUpdate: 'tool_call_update', toolCallId: 'follow-read', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] },
        { sessionUpdate: 'agent_message_chunk', messageId: 'f2', content: { type: 'text', text: 'all six screens are ready' } },
      ];
      await update({ sessionUpdate: 'agent_message_chunk', messageId: replyId, content: { type: 'text', text: 'started' } });
      entries.push({ input: raw, userId, reply: 'started', replyId }, { input: '<task-notification>done</task-notification>', userId: 'n' + turn, updates: follow });
      save(entries);
      setTimeout(async () => {
        await update(follow[0]);
        // The approval is asked at once, before the Host can have opened a turn for this cycle.
        const answer = await ctx.request('session/request_permission', { sessionId, toolCall: { toolCallId: 'follow-read', title: 'read result', kind: 'read', status: 'pending', rawInput: { file_path: '/tmp/out' } },
          options: [{ optionId: 'allow-once', name: 'Yes', kind: 'allow_once' }, { optionId: 'reject', name: 'No', kind: 'reject_once' }] });
        if (answer.outcome.optionId !== 'allow-once') return;
        for (const entry of follow.slice(1)) await update(entry);
        await update({ sessionUpdate: 'usage_update', used: 5000, size: 200000, _meta: { '_claude/origin': { kind: 'task-notification' } } });
      }, 30);
      return end();
    }
    if (text === 'codex-subagent') {
      // Codex with native subagent sessions: lifecycle on the root session, the child's own events and approvals under its id.
      const child = entry => ctx.notify('session/update', { sessionId: 'child-1', update: entry });
      await update({ sessionUpdate: 'subagent_spawned', subagentSessionId: 'child-1', name: 'explorer', task: 'Map the repo', capabilities: {} });
      await child({ sessionUpdate: 'agent_message_chunk', messageId: 'c-m', content: { type: 'text', text: 'mapping' } });
      const answer = await client.request('session/request_permission', { sessionId: 'child-1', toolCall: { toolCallId: 'c-cmd', title: 'ls', kind: 'execute', status: 'pending', rawInput: { command: 'ls' } },
        options: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }, { optionId: 'no', name: 'No', kind: 'reject_once' }] });
      await child({ sessionUpdate: 'tool_call', toolCallId: 'c-cmd', title: 'ls', kind: 'execute', status: 'completed', rawInput: { command: 'ls' }, rawOutput: { output: 'src\\n' } });
      await update({ sessionUpdate: 'subagent_state_update', subagentSessionId: 'child-1', state: 'completed' });
      // Work reported after the child was called done: the record takes it, but its clock stays at the settle.
      await new Promise(resolve => setTimeout(resolve, 25));
      await child({ sessionUpdate: 'agent_message_chunk', messageId: 'c-late', content: { type: 'text', text: 'late' } });
      await reply('child-permission:' + (answer.outcome.optionId ?? answer.outcome.outcome)); return end();
    }
    if (text === 'background') {
      // An AIR async task: a backgrounded shell that keeps running after the turn ends.
      await update({ sessionUpdate: 'async_task_spawned', asyncTaskId: 'task-1', name: 'npm run dev', taskType: 'shell', canStop: true });
      await update({ sessionUpdate: 'async_task_progress', asyncTaskId: 'task-1', outputFilePath: '/tmp/out' });
      await reply('started'); return end();
    }
    if (text === 'claude-background-done') {
      // Claude Code: the task's end wakes the agent, which shows nothing until the model's first output arrives.
      await update({ sessionUpdate: 'async_task_state_update', asyncTaskId: 'task-1', state: 'completed' });
      setTimeout(async () => {
        await update({ sessionUpdate: 'agent_message_chunk', messageId: 'wake', content: { type: 'text', text: 'tests passed' } });
        await update({ sessionUpdate: 'usage_update', used: 5000, size: 200000, _meta: { '_claude/origin': { kind: 'task-notification' } } });
      }, 300);
      await reply('done'); return end();
    }
    if (text === 'background-done') {
      await update({ sessionUpdate: 'async_task_state_update', asyncTaskId: 'task-1', state: 'completed' });
      await reply('done'); return end();
    }
    if (text === 'background-panel') {
      await update({ sessionUpdate: 'tool_call', toolCallId: 'bg-shell', name: 'Bash', title: '运行测试', kind: 'execute', status: 'in_progress', rawInput: { command: 'npm test', description: '运行测试' }, rawOutput: { aggregatedOutput: '启动\\n' } });
      await update({ sessionUpdate: 'async_task_spawned', asyncTaskId: 'panel-task', name: 'npm test', taskType: 'shell', toolCallId: 'bg-shell', canStop: true });
      await reply('started');
      setTimeout(async () => {
        // A long-lived task keeps its command/output correlation while other calls fill the recent-shell cache.
        for (let i = 0; i < 130; i++) await update({ sessionUpdate: 'tool_call', toolCallId: 'other-' + i, title: 'pwd', kind: 'execute', status: 'completed', rawInput: { command: 'pwd' } });
        await update({ sessionUpdate: 'tool_call_update', toolCallId: 'bg-shell', _meta: { terminal_output_delta: { data: '测试通过\\n' } } });
        // codex-acp announces the task end before it renders the completed command's exit metadata.
        await update({ sessionUpdate: 'async_task_state_update', asyncTaskId: 'panel-task', state: 'completed', toolCallId: 'bg-shell' });
        await update({ sessionUpdate: 'tool_call_update', toolCallId: 'bg-shell', status: 'completed', _meta: { terminal_exit: { exit_code: 0 } } });
      }, 50);
      return end();
    }
    if (text === 'background-child') {
      await update({ sessionUpdate: 'subagent_spawned', subagentSessionId: 'child-bg', name: 'explorer', capabilities: {} });
      await ctx.notify('session/update', { sessionId: 'child-bg', update: { sessionUpdate: 'async_task_spawned', asyncTaskId: 'child-task', name: 'sleep 10', taskType: 'shell', canStop: true } });
      await reply('started'); return end();
    }
    if (text === 'fail') {
      await update({ sessionUpdate: 'session_info_update', _meta: { codex: { error: { message: 'Reconnecting... 1/5', willRetry: true } } } });
      return { stopReason: 'end_turn', _meta: { jetbrains: { air: { version: 1, sessionFailure: { id: 'x', revision: 1, category: 'limit', severity: 'error', title: 'Usage limit reached', actions: [] } } } } };
    }
    if (image) { await reply('image:' + image.mimeType); return end(); }
    await reply('reply:' + text);
    return end();
  });
app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
`;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'acp-adapter-'));
  const env = { PATH: process.env.PATH, PEER_HISTORY: join(root, 'history.json'), PEER_LOG: join(root, 'log.jsonl') };
  const profile = {
    harnessId: 'codex',
    // A profile without a session instruction channel takes the Host instructions at launch (Codex's developer instructions).
    spawn: (environment, instructions) => ({ command: process.execPath, args: ['--input-type=module', '-e', peer],
      env: { ...env, ...environment, ...(instructions === undefined ? {} : { PEER_INSTRUCTIONS: 'PREFIX' + instructions }) } }),
    sessionMeta: (_kind, instructions) => ({ systemPrompt: { append: 'PREFIX' + (instructions ?? '') } }),
    titleCommand: title => `/rename ${title}`,
    skillInvocation: command => command.name.startsWith('$') ? command.name : `/${command.name}`,
    legacyPermissionModes: { workspaceWrite: 'agent', dangerFullAccess: 'agent-full-access' },
    legacyThinkingOptions: { auto: 'high' },
    skillName: command => command.name.startsWith('$') ? command.name.slice(1) : command.name,
    inspectAccount: async () => ({ plan: 'pro', credits: { usedPercent: 40, periodType: 'five_hour' } }),
    accountUpdate: meta => meta.account ?? null,
  };
  const notes = async () => (await readFile(env.PEER_LOG, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { root, profile, notes, close: () => rm(root, { recursive: true, force: true }) };
}
const value = result => { assert.equal(result.ok, true, JSON.stringify(result)); return result.value; };
async function until(iterator, type) {
  const seen = [];
  while (true) { const next = await iterator.next(); assert.equal(next.done, false); seen.push(next.value); if (next.value.kind === 'event' && next.value.event.type === type) return seen; }
}
const events = (seen, type) => seen.filter(entry => entry.kind === 'event' && entry.event.type === type).map(entry => entry.event);

test('bundled Claude hides marker-only rename history and preserves literal prompts, mixed prose and custom skills', async () => {
  const source = await readFile('dist/claude-agent-acp.mjs', 'utf8');
  const start = source.indexOf('var LOCAL_ONLY_COMMANDS ='), end = source.indexOf('function isSyntheticLoginMessage', start);
  assert.ok(start >= 0 && end > start, 'Claude replay parser seam must exist in the shipped bundle');
  const marker = source.slice(source.indexOf('var TASK_NOTIFICATION_TAG ='), source.indexOf('function taskNotificationsOf'));
  const strip = runInNewContext(marker + source.slice(start, end) + '\nstripLocalCommandMetadata');
  const rename = '<command-name>/rename</command-name><command-message>rename</command-message><command-args>first</command-args>';
  assert.equal(strip(rename), null);
  assert.equal(strip('/rename first'), '/rename first');
  assert.equal(strip(rename + '用户正文'), '用户正文');
  assert.equal(strip('<command-name>/my-skill</command-name><command-args>task</command-args>'), '/my-skill task');
  assert.equal(strip('<local-command-stdout>Renamed</local-command-stdout>'), null);
  assert.equal(strip([{ type: 'text', text: rename }]), null);
});

test('Codex 2 tool contract preserves terminal deltas, exit codes, search results and turn keys on replay', { timeout: 20000 }, async () => {
  const source = await readFile('node_modules/@agentclientprotocol/codex-acp/dist/index.js', 'utf8');
  const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const upstream = runInNewContext([
    section('// src/CommandUtils.ts', '// src/AcpV2SessionUpdate.ts'),
    section('// src/AirExtension.ts', '// src/ContentChunks.ts'),
    section('// src/tool-calls/AcpToolCallRenderer.ts', '// src/ToolCallName.ts'),
    section('// src/ToolCallName.ts', '// src/tool-calls/reporters/SandboxPermissionReporter.ts'),
    section('// src/tool-calls/reporters/ToolStatus.ts', '// src/ContextCompactionMeta.ts'),
    section('// src/tool-calls/ClientCapabilities.ts', '// src/tool-calls/reporters/CollabAgentReporter.ts'),
    '({ CommandReporter, AcpToolCallRenderer, ClientCapabilities })',
  ].join('\n'));
  const f = await fixture();
  const path = join(f.root, 'updates.json');
  let limit = 64000;
  const adapter = new AcpAdapter({ profile: { ...f.profile, limits: () => ({ toolOutputChars: limit }) }, environment: { PEER_UPDATES: path } });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const capabilities = (await f.notes()).find(note => note.initialize).initialize;
    const renderer = new upstream.AcpToolCallRenderer(upstream.ClientCapabilities.from(capabilities));
    const reporter = new upstream.CommandReporter();
    const item = { id: 'cmd-v2', command: 'echo hello', cwd: '/tmp', source: 'unifiedExecStartup', commandActions: [], status: 'inProgress' };
    const updates = [reporter.started(item), reporter.outputDelta(item.id, 'hello'), reporter.outputDelta(item.id, '\n'),
      reporter.completed({ ...item, status: 'completed', aggregatedOutput: 'hello\n', exitCode: 0 })].map(facts => renderer.render(facts));
    const search = { ...item, id: 'search-v2', commandActions: [{ type: 'search', query: 'hello', path: 'src' }] };
    updates.push(renderer.render(reporter.started(search)), renderer.render(reporter.completed({ ...search, status: 'completed', aggregatedOutput: 'src/a.ts\n', exitCode: 0 })));
    const failed = { ...item, id: 'failed-v2' };
    updates.push(renderer.render(reporter.started(failed)), renderer.render(reporter.completed({ ...failed, status: 'failed', aggregatedOutput: 'error\n', exitCode: 1 })));
    await writeFile(path, JSON.stringify(updates));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-v2', input: [{ type: 'text', text: 'codex-v2' }] }));
    const seen = await until(output, 'turn.completed');
    const items = events(seen, 'item.completed').map(event => event.snapshot.item);
    const command = items.find(item => item.itemId === 'cmd-v2');
    assert.deepEqual([command.output, command.exitCode], ['hello\n', 0]);
    assert.equal(items.find(item => item.itemId === 'search-v2').output.content[0].text, 'src/a.ts\n');
    assert.deepEqual(session.subagents()[0].entries.map(entry => entry.output), ['hello', 'src/a.ts', 'error']);
    assert.deepEqual([items.find(item => item.itemId === 'failed-v2').output, items.find(item => item.itemId === 'failed-v2').exitCode], ['error\n', 1]);
    assert.equal(events(seen, 'item.completed').find(event => event.snapshot.item.itemId === 'failed-v2').snapshot.outcome.status, 'failed');
    const turnKey = events(seen, 'turn.completed')[0].nativeTurnRef.nativeTurnKey;
    limit = 3;
    value(await session.execute({ type: 'turn.start', turnId: 'host-v2-limit', input: [{ type: 'text', text: 'codex-v2' }] }));
    const truncated = events(await until(output, 'turn.completed'), 'item.completed').find(event => event.snapshot.item.itemId === 'cmd-v2').snapshot.item;
    assert.deepEqual([truncated.output, truncated.outputTruncated, truncated.exitCode], ['hel', true, 0]);
    await session.close();
    limit = 64000;
    const resumed = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: session.initialState.nativeRef }));
    const turn = value(await resumed.readSnapshot()).turns[0];
    assert.equal(turn.nativeTurnRef.nativeTurnKey, turnKey);
    assert.deepEqual([turn.items[0].item.output, turn.items[0].item.exitCode], ['hello\n', 0]);
    await resumed.close();
  } finally { await adapter.close(); await f.close(); }
});
const interaction = async iterator => { while (true) { const next = await iterator.next(); if (next.value.kind === 'interaction') return next.value.interaction; } };
/** Subagent timestamps come from the clock; the rest of the projection is what these cases pin down. */
const untimed = list => list.map(({ startedAt, updatedAt, finishedAt, ...agent }) => agent);
/** Reads until one `item.started` event satisfies `matches`, leaving the rest of the turn unread. */
async function startedItem(iterator, matches) {
  while (true) {
    const next = await iterator.next(); assert.equal(next.done, false);
    if (next.value.kind === 'event' && next.value.event.type === 'item.started' && matches(next.value.event.item)) return next.value.event.item;
  }
}

test('AIR custom answers associate arbitrary question ids, preserve selections and protect secret notes', () => {
  for (const customAnswer of [true, { questionId: 'region', isCustomAnswer: true }]) {
    const form = formOf({ type: 'object', required: ['region'], properties: {
      region: { type: 'string', oneOf: [{ const: 'A', title: 'A' }, { const: 'B', title: 'B' }], _meta: { codex: { isOther: true } } },
      region_note: { type: 'string', _meta: { codex: { questionId: 'region', isSecret: true }, jetbrains: { air: { version: 1, customAnswer } } } },
    } });
    assert.equal(form.questions.length, 1);
    assert.equal(form.questions[0].allowOther, true);
    assert.equal(form.questions[0].secret, true);
    const interaction = { type: 'question', interactionId: 'q', turnId: 't', questions: form.questions };
    assert.equal(validateHostInteractionResponse(interaction, { type: 'question', answers: { region: ['A', '说明'] } }), null);
    assert.deepEqual(formContent(form, { region: ['A', '说明'] }), { region: 'A', region_note: '说明' });
    assert.deepEqual(formContent(form, { region: ['自定义'] }), customAnswer === true ? { region: '自定义' } : { region_note: '自定义' });
    assert.ok(validateHostInteractionResponse(interaction, { type: 'question', answers: { region: ['A', 'B'] } }));
  }
  const form = formOf({ type: 'object', properties: {
    question_0: { type: 'string', enum: ['A'] }, question_0_custom: { type: 'string' },
  } });
  assert.deepEqual(formContent(form, { question_0: ['自定义'] }), { question_0_custom: '自定义' });

  // Native Antigravity ACP pairs each `q<n>` choice with a `q<n>_other` free-text companion without AIR metadata.
  const agy = formOf({ type: 'object', properties: {
    q1: { type: 'string', title: 'Color?', oneOf: [{ const: '1', title: 'Red' }, { const: '2', title: 'Blue' }] },
    q1_other: { type: 'string', title: 'Other', description: 'Optional free-form answer to: Color?' },
    q2: { type: 'array', title: 'Tags?', items: { anyOf: [{ const: '1', title: 'A' }, { const: '2', title: 'B' }] } },
    q2_other: { type: 'string', title: 'Other', description: 'Optional free-form answer to: Tags?' },
  } });
  assert.deepEqual(agy.questions.map(question => [question.id, question.type, question.multiple, question.allowOther]), [
    ['q1', 'choice', false, true],
    ['q2', 'choice', true, true],
  ]);
  const agyInteraction = { type: 'question', interactionId: 'agy-q', turnId: 't', questions: agy.questions };
  assert.equal(validateHostInteractionResponse(agyInteraction, { type: 'question', answers: { q1: ['Green'], q2: ['1', 'CustomTag'] } }), null);
  assert.deepEqual(formContent(agy, { q1: ['Green'], q2: ['1', 'CustomTag'] }), { q1_other: 'Green', q2: ['1'], q2_other: 'CustomTag' });
  assert.deepEqual(formContent(agy, { q1: ['2', 'Navy'], q2: ['OnlyCustom'] }), { q1: '2', q1_other: 'Navy', q2_other: 'OnlyCustom' });
});

for (const harness of ['codex', 'claude-code']) test('轮次保存 Git 前后检查点：' + harness, { timeout: 20000 }, async () => {
  const f = await fixture(), ctx = new Context();
  const git = (...args) => execFileSync('git', ['-C', f.root, ...args], { stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' } });
  git('init'); await writeFile(join(f.root, 'tracked.txt'), 'before'); git('add', 'tracked.txt'); git('commit', '-m', 'initial');
  const adapter = new AcpAdapter({ profile: { ...f.profile, harnessId: harness }, environment: {} });
  const bindings = new Bindings(join(f.root, 'bindings'));
  try {
    for (const plugin of [Llm, Sessions, Projections, Prompt, Tools, Agents]) await ctx.plugin(plugin);
    const runner = new DshRunner(ctx, bindings, { [harness]: adapter });
    ctx.on('agent/pre-step', async payload => { await runner.run(payload, await bindings.read(payload.agent.id)); return { kind: 'enter', messages: [] }; });
    await ctx.plugin(Loop, { agents: [] });
    const { agent } = await ctx.agents.create({ agentOptions: { provider: 'fixture', model: 'fixture' }, sessionId: 'checkpoint-' + harness, meta: { cwd: f.root } });
    await bindings.write({ version: 1, sessionId: agent.id, harness, cwd: f.root, locked: true });
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'checkpoint-edit' }], source: { kind: 'user' } }));
    await agent.whenIdle();
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1).data.reason.kind, 'completed');
    const saved = (await bindings.read(agent.id)).turns[0].checkpoint;
    assert.ok(saved?.before && saved?.after);
    git('gc', '--prune=now');
    const store = join(f.root, '.git', 'dsh-checkpoints.git');
    assert.equal(execFileSync('git', ['--git-dir', store, 'show', `${saved.before.commit}:tracked.txt`], { encoding: 'utf8' }), 'before');
    assert.equal(execFileSync('git', ['--git-dir', store, 'show', `${saved.after.commit}:tracked.txt`], { encoding: 'utf8' }), 'after');
    assert.equal(execFileSync('git', ['-C', f.root, 'for-each-ref', 'refs/dsh/checkpoints/'], { encoding: 'utf8' }), '');
  } finally { await ctx.fiber.dispose(); await adapter.close(); await f.close(); }
});

test('discussion create and resume do not replay pre-open permission states after applying model and thinking hints', { timeout: 20000 }, async () => {
  const f = await fixture(), ctx = new Context();
  const adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  const bindings = new Bindings(join(f.root, 'bindings'));
  try {
    for (const plugin of [Llm, Sessions, Projections, Prompt, Tools, Agents]) await ctx.plugin(plugin);
    const runner = new DshRunner(ctx, bindings, { codex: adapter });
    ctx.on('agent/pre-step', async payload => {
      await runner.run(payload, await bindings.read(payload.agent.id));
      return { kind: 'enter', messages: [] };
    });
    await ctx.plugin(Loop, { agents: [] });
    const { agent } = await ctx.agents.create({ agentOptions: { provider: 'fixture', model: 'fixture' }, sessionId: 'discussion-hints', meta: { cwd: f.root } });
    await bindings.write({ version: 1, sessionId: agent.id, harness: 'codex', cwd: f.root, locked: true,
      model: modelRef('opus[1m]'), thinking: 'low', permission: 'read-only',
      delegation: { parentSessionId: 'parent', requestHash: 'hash', discussion: true } });
    for (const text of ['first', 'resumed']) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }));
      await agent.whenIdle();
      const reason = agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1).data.reason;
      assert.equal(reason.kind, 'completed', JSON.stringify(reason));
      const binding = await bindings.read(agent.id);
      assert.equal(binding.permission, 'read-only');
      assert.equal(binding.model.id, modelRef('opus[1m]').id);
      assert.equal(binding.thinking, 'low');
      assert.equal(binding.pending, undefined);
      await runner.live.get(agent.id).session.close();
      runner.live.delete(agent.id);
    }
    assert.deepEqual((await f.notes()).filter(note => note.prompt && !note.prompt.startsWith('/rename ')).map(note => note.prompt), ['first', 'resumed']);
  } finally { await ctx.fiber.dispose(); await adapter.close(); await f.close(); }
});

test('Codex 纯额度更新经 ACP 连接上报账户，保留既有上下文占用', { timeout: 10000 }, async () => {
  const f = await fixture(), updatesFile = join(f.root, 'quota-updates.json');
  const limits = { planType: 'plus', primary: { usedPercent: 13, windowDurationMins: 300, resetsAt: null }, secondary: null };
  await writeFile(updatesFile, JSON.stringify([
    { sessionUpdate: 'usage_update', used: 4200, size: 200000 },
    { sessionUpdate: 'usage_update', used: 0, size: 0, _meta: { dshCodexRateLimits: { rateLimits: limits } } },
  ]));
  const adapter = new AcpAdapter({ profile: { ...f.profile, accountUpdate: codexProfile({ environment: {} }).accountUpdate }, environment: { PEER_UPDATES: updatesFile } });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'quota-turn', input: [{ type: 'text', text: 'wire' }] }));
    const seen = await until(output, 'turn.completed');
    assert.deepEqual(events(seen, 'session.account.changed').map(event => event.account), [{ plan: 'plus', credits: { usedPercent: 13, periodType: 'five_hour' } }]);
    const usage = events(seen, 'session.usage.changed').at(-1).usage;
    assert.equal(usage.contextUsedTokens, 4200); assert.equal(usage.contextWindowTokens, 200000);
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('Claude 早到的额度事件经 ACP 连接抵达插件，后续额度更新不改写上下文', { timeout: 10000 }, async () => {
  const f = await fixture(), updatesFile = join(f.root, 'claude-quota-updates.json');
  const source = await readFile('dist/claude-agent-acp.mjs', 'utf8');
  const start = source.indexOf('      case "rate_limit_event":\n'), end = source.indexOf('      case "system":', start);
  assert.ok(start >= 0 && end > start);
  const updates = [], info = percent => ({ unifiedWindows: { five_hour: { utilization: percent / 100, resetsAt: 1900000000 } } });
  const handler = runInNewContext(`(function(message) { switch(message.type) { ${source.slice(start, end)} } })`);
  const reports = lastTotal => ({ lastTotal, contextWindow: 200000, idleCompaction: { noteRateLimit() {} }, sendUsage: update => updates.push(update) });
  handler.call(reports(null), { type: 'rate_limit_event', rate_limit_info: info(21) });
  updates.push({ sessionUpdate: 'usage_update', used: 4200, size: 200000 });
  handler.call(reports(4200), { type: 'rate_limit_event', rate_limit_info: info(22) });
  await writeFile(updatesFile, JSON.stringify(updates));
  const adapter = new AcpAdapter({ profile: { ...f.profile, harnessId: 'claude-code', kind: 'claude-code', accountUpdate: claudeProfile({ environment: {} }).accountUpdate }, environment: { PEER_UPDATES: updatesFile } });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'claude-quota-turn', input: [{ type: 'text', text: 'wire' }] }));
    const seen = await until(output, 'turn.completed');
    assert.deepEqual(events(seen, 'session.account.changed').map(event => event.account.credits.usedPercent), [21, 22]);
    const usage = events(seen, 'session.usage.changed').at(-1).usage;
    assert.equal(usage.contextUsedTokens, 4200); assert.equal(usage.contextWindowTokens, 200000);
    assert.equal(events(seen, 'session.usage.changed').filter(event => event.usage.contextUsedTokens === 0).length, 0);
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('inspection reads catalogs, modes and skills from a throwaway session; quota comes from the profile', { timeout: 20000 }, async () => {
  const f = await fixture();
  const adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const inspection = await adapter.inspect({ cwd: f.root });
    assert.equal(inspection.status, 'ready');
    assert.equal((await f.notes()).find(note => note.new).new._meta.systemPrompt.append, 'PREFIX');
    assert.deepEqual(inspection.catalog.models.map(model => model.ref.id), ['gpt-5.5', 'gpt-5.5-mini', 'b64.b3B1c1sxbV0']);
    assert.deepEqual(inspection.catalog.models[0].supportedThinkingOptionIds, ['low', 'high']);
    assert.deepEqual(inspection.catalog.models[1].supportedThinkingOptionIds, ['low']);
    assert.equal(inspection.catalog.models[2].supportedThinkingOptionIds, undefined);
    assert.equal(inspection.catalog.defaultModel.id, 'gpt-5.5-mini'); // AIR recommended value beats the current value
    assert.equal(inspection.catalog.defaultThinkingOptionId, 'high');
    assert.deepEqual(inspection.catalog.configOptions.map(option => [option.id, option.currentValue, option.choices?.map(choice => choice.value) ?? null]), [
      ['collaboration_mode', 'default', ['default', 'plan']], ['fast-mode', false, null],
    ]);
    assert.deepEqual(inspection.permissionModes.modes.map(mode => [mode.id, mode.dangerous === true]), [['read-only', false], ['agent', false], ['agent-full-access', true]]);
    assert.equal(inspection.permissionModes.defaultModeId, 'agent');
    assert.deepEqual(inspection.capabilities, { configuration: { selectModel: true, selectThinkingOption: true, selectPermissionMode: true, permissionModeScope: 'live' }, history: { fork: true, forkAcrossCwd: false, rollbackLastTurn: true } });
    assert.deepEqual(await adapter.listSkills({ cwd: f.root }), [{ name: 'probe-skill', description: 'probe', modelInvocable: true }, { name: 'status', description: 'Show status <none>', modelInvocable: true }]);
    assert.equal((await adapter.inspectAccount()).plan, 'pro');
    assert.equal((await f.notes()).find(note => note.initialize).initialize.elicitation.form !== undefined, true);
  } finally { await adapter.close(); await f.close(); }
});

test('external Claude ignores saved fast and ultracode on create and resume but keeps native configuration support', async () => {
  const f = await fixture();
  f.profile.harnessId = 'claude-code';
  const spawn = f.profile.spawn;
  f.profile.spawn = (...args) => {
    const spec = spawn(...args);
    return { ...spec, args: spec.args.map(value => value === peer ? peer.replaceAll("'fast-mode'", "'fast'").replaceAll("'collaboration_mode'", "'ultracode'") : value) };
  };
  const model = modelRef('dsh~fixture');
  f.profile.modelCatalog = async () => ({ models: [{ ref: model, label: '外部模型', supportedThinkingOptionIds: [] }], thinkingOptions: [] });
  const adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    let nativeRef;
    for (const kind of ['create', 'resume']) {
      const session = value(await adapter.open({ kind, ...(nativeRef ? { nativeRef } : {}), cwd: f.root, model, configValues: { fast: true, ultracode: 'plan' } }));
      nativeRef = session.initialState.nativeRef;
      assert.equal(session.initialState.configValues.fast, false);
      assert.equal(session.initialState.configValues.ultracode, 'default');
      assert.equal((await session.execute({ type: 'config.select', configId: 'fast', value: true })).error.code, 'unsupported');
      assert.equal((await session.execute({ type: 'config.select', configId: 'ultracode', value: 'plan' })).error.code, 'unsupported');
      await session.close();
    }
    const native = value(await adapter.open({ kind: 'create', cwd: f.root, model: modelRef('gpt-5.5'), configValues: { fast: true, ultracode: 'plan' } }));
    assert.equal(native.initialState.configValues.fast, true);
    assert.equal(native.initialState.configValues.ultracode, 'plan');
  } finally { await adapter.close(); await f.close(); }
});

test('routed reasoning keeps the requested choice while initial model and later native settings change', async () => {
  const f = await fixture();
  const selected = modelRef('gpt-5.5-mini');
  let received;
  f.profile.modelCatalog = async () => ({ models: [{ ref: selected, label: '外部模型', supportedThinkingOptionIds: ['dsh~off', 'dsh~high'], defaultThinkingOptionId: 'dsh~high' }],
    thinkingOptions: [{ id: 'dsh~off', label: '关闭' }, { id: 'dsh~high', label: '高' }] });
  f.profile.modelEnvironment = async (model, thinking) => { received = { model, thinking }; return {}; };
  const adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root, model: selected, thinkingOptionId: 'dsh~off', permissionModeId: 'read-only' }));
    assert.deepEqual(received, { model: selected, thinking: 'dsh~off' });
    assert.equal(session.initialState.effectiveThinkingOptionId, 'dsh~off');
    value(await session.execute({ type: 'config.select', configId: 'fast-mode', value: true }));
    assert.equal(session.initialState.effectiveThinkingOptionId, 'dsh~off');
  } finally { await adapter.close(); await f.close(); }
});

test('turns stream text, apply hints, steer, cancel, and carry cumulative usage and context', { timeout: 20000 }, async () => {
  const f = await fixture();
  const adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root, model: modelRef('opus[1m]'), thinkingOptionId: 'auto', permissionModeId: 'dangerFullAccess',
      configValues: { collaboration_mode: 'plan', 'fast-mode': true }, usage: { inputTokens: 1000, outputTokens: 100, cachedInputTokens: 0, cacheWriteInputTokens: 0 } }));
    assert.equal(session.initialState.nativeRef.nativeSessionId, 'native-session');
    assert.equal(session.initialState.effectiveModel.id, 'b64.b3B1c1sxbV0');
    assert.equal(session.initialState.effectivePermissionModeId, 'agent-full-access');
    assert.equal(session.initialState.effectiveThinkingOptionId, 'high');
    assert.deepEqual(session.initialState.configValues, { collaboration_mode: 'plan', 'fast-mode': true });
    assert.deepEqual(await session.listSkills(), [{ name: 'probe-skill', description: 'probe', modelInvocable: true }, { name: 'status', description: 'Show status <none>', modelInvocable: true }]);
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-1', input: [{ type: 'text', text: 'first' }, { type: 'text', text: '[HOST]' }] }));
    let seen = await until(output, 'turn.completed');
    assert.equal(events(seen, 'item.updated')[0].update.text, 'reply:first');
    const streamedText = events(seen, 'item.started')[0].item.text + events(seen, 'item.updated').map(event => event.update.text).join('');
    assert.equal(streamedText, events(seen, 'item.completed')[0].snapshot.item.text);
    assert.deepEqual((await f.notes()).filter(note => note.prompt).map(note => note.prompt), ['/rename first', 'first[HOST]']); // the session is named from the user's own block only; the prompt carries the blocks verbatim
    const started = events(seen, 'turn.started')[0];
    assert.match(started.nativeTurnRef.nativeTurnKey, /^[0-9a-f]{16}\.1$/);
    assert.equal(events(seen, 'turn.completed')[0].nativeTurnRef.nativeTurnKey, started.nativeTurnRef.nativeTurnKey);
    const usage = events(seen, 'session.usage.changed').at(-1).usage;
    // HostUsage counts cached input inside inputTokens (usageDelta subtracts the buckets), so the turn's 100 uncached
    // plus 5 read plus 2 written fold into the baseline's 1000.
    assert.deepEqual(usage, { inputTokens: 1107, cachedInputTokens: 5, cacheWriteInputTokens: 2, outputTokens: 110, totalTokens: 1217 });
    value(await session.execute({ type: 'turn.start', turnId: 'host-2', input: [{ type: 'text', text: 'second' }] }));
    seen = await until(output, 'turn.completed');
    assert.equal(events(seen, 'item.completed')[0].snapshot.item.text, 'reply:second');
    value(await session.execute({ type: 'turn.start', turnId: 'host-2s', input: [{ type: 'text', text: '/probe-skill go\nmore' }] }));
    assert.equal(events(await until(output, 'turn.completed'), 'item.completed')[0].snapshot.item.text, 'reply:$probe-skill go\nmore');
    value(await session.execute({ type: 'turn.start', turnId: 'host-2t', input: [{ type: 'text', text: '/status now' }] }));
    assert.equal(events(await until(output, 'turn.completed'), 'item.completed')[0].snapshot.item.text, 'reply:/status now');
    value(await session.execute({ type: 'turn.start', turnId: 'host-3', input: [{ type: 'image', mimeType: 'image/png', base64Data: 'aGk=' }] }));
    assert.equal(events(await until(output, 'turn.completed'), 'item.completed')[0].snapshot.item.text, 'image:image/png');
    value(await session.execute({ type: 'turn.start', turnId: 'host-4', input: [{ type: 'text', text: 'wait' }] }));
    value(await session.steer([{ type: 'text', text: 'steer-now' }]));
    assert.equal(events(await until(output, 'turn.completed'), 'item.completed')[0].snapshot.item.text, 'steered:steer-now');
    value(await session.execute({ type: 'turn.start', turnId: 'host-5', input: [{ type: 'text', text: 'cancel' }] }));
    value(await session.execute({ type: 'turn.cancel', turnId: 'host-5' }));
    assert.equal(events(await until(output, 'turn.completed'), 'turn.completed')[0].outcome.status, 'cancelled');
    value(await session.execute({ type: 'model.select', model: modelRef('gpt-5.5-mini') }));
    value(await session.execute({ type: 'thinking.select', thinkingOptionId: 'low' }));
    value(await session.execute({ type: 'permissionMode.select', permissionModeId: 'read-only' }));
    value(await session.execute({ type: 'config.select', configId: 'collaboration_mode', value: 'default' }));
    value(await session.execute({ type: 'config.select', configId: 'fast-mode', value: false }));
    assert.equal((await session.execute({ type: 'permissionMode.select', permissionModeId: 'bogus' })).ok, false);
    let state;
    while (state?.effectiveModel?.id !== 'gpt-5.5-mini' || state.effectiveThinkingOptionId !== 'low' || state.effectivePermissionModeId !== 'read-only'
      || state.configValues?.collaboration_mode !== 'default' || state.configValues?.['fast-mode'] !== false) {
      const next = await output.next(); if (next.value.event?.type === 'session.state.changed') state = next.value.event.state;
    }
    assert.equal(state.resolvedModelLabel, 'Mini');
    const snapshot = value(await session.readSnapshot());
    assert.deepEqual(snapshot.turns.map(turn => [turn.input[0].text, turn.outcome.status]), [['first[HOST]', 'succeeded'], ['second', 'succeeded'], ['$probe-skill go\nmore', 'succeeded'], ['/status now', 'succeeded'], ['', 'succeeded'], ['wait', 'succeeded'], ['cancel', 'unknown']]);
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('a cancel the native agent never honours still ends the turn and closes the wedged session', { timeout: 10000 }, async () => {
  const f = await fixture();
  const adapter = new AcpAdapter({ profile: { ...f.profile, limits: () => ({ cancelTimeoutMs: 200 }) }, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-stuck', input: [{ type: 'text', text: 'stuck' }] }));
    value(await session.execute({ type: 'turn.cancel', turnId: 'host-stuck' }));
    const seen = await until(output, 'turn.completed');
    assert.equal(events(seen, 'item.started')[0].item.toolName, 'mcp.cua_repl.js');
    assert.equal(events(seen, 'item.completed')[0].snapshot.outcome.status, 'cancelled');
    assert.equal(events(seen, 'turn.completed')[0].outcome.status, 'cancelled');
    // The native process is closed with it, so the next turn reopens the session instead of queueing behind the wedged one.
    while (!(await output.next()).done);
    assert.equal((await session.execute({ type: 'turn.start', turnId: 'host-next', input: [{ type: 'text', text: 'next' }] })).ok, false);
  } finally { await adapter.close(); await f.close(); }
});

test('DSH Stop clears a wedged Codex tool and the next message resumes the session', { timeout: 10000 }, async () => {
  const f = await fixture(), ctx = new Context();
  const adapter = new AcpAdapter({ profile: { ...f.profile, limits: () => ({ cancelTimeoutMs: 200 }) }, environment: {} });
  const bindings = new Bindings(join(f.root, 'bindings'));
  try {
    for (const plugin of [Llm, Sessions, Projections, Prompt, Tools, Agents]) await ctx.plugin(plugin);
    const runner = new DshRunner(ctx, bindings, { codex: adapter });
    ctx.on('agent/pre-step', async payload => {
      await runner.run(payload, await bindings.read(payload.agent.id));
      return { kind: 'enter', messages: [] };
    });
    await ctx.plugin(Loop, { agents: [] });
    const { agent } = await ctx.agents.create({ agentOptions: { provider: 'fixture', model: 'fixture' }, sessionId: 'wedged-tool', meta: { cwd: f.root } });
    await bindings.write({ version: 1, sessionId: agent.id, harness: 'codex', cwd: f.root, locked: true });
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'stuck' }], source: { kind: 'user' } }));
    for (let i = 0; i < 100 && !agent.session.snapshotEvents().some(event => event.type === 'tool/call'); i++)
      await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(agent.session.snapshotEvents().some(event => event.type === 'tool/call'), 'the tool reached DSH before Stop');
    agent.cancel({ kind: 'user' });
    await agent.whenIdle();
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1).data.reason.kind, 'aborted');
    assert.equal((await bindings.read(agent.id)).pending, undefined);
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'next' }], source: { kind: 'user' } }));
    await agent.whenIdle();
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1).data.reason.kind, 'completed');
  } finally { await ctx.fiber.dispose(); await adapter.close(); await f.close(); }
});

test('Codex message phases split messages without leaking internal labels to the host', { timeout: 20000 }, async () => {
  const f = await fixture();
  const adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-phases', input: [{ type: 'text', text: 'phases' }] }));
    const completed = events(await until(output, 'turn.completed'), 'item.completed').map(event => event.snapshot.item);
    assert.deepEqual(completed.map(item => ({ type: item.type, text: item.text, phase: item.phase })), [
      { type: 'agentMessage', text: 'working', phase: undefined },
      { type: 'agentMessage', text: 'done', phase: undefined },
    ]);
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('Codex reasoning summaries are hidden without hiding tools or the final reply', { timeout: 20000 }, async () => {
  const f = await fixture();
  const adapter = new AcpAdapter({ profile: { ...f.profile, showThoughts: false }, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-no-thoughts', input: [{ type: 'text', text: 'tool' }] }));
    const completed = events(await until(output, 'turn.completed'), 'item.completed').map(event => event.snapshot.item);
    assert.equal(completed.some(item => item.type === 'reasoning'), false);
    assert.equal(completed.some(item => item.type === 'commandExecution'), true);
    assert.equal(completed.at(-1).text, 'tools done');
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('Codex command does not duplicate the preceding progress message as its description', { timeout: 20000 }, async () => {
  const f = await fixture();
  const adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-codex-command', input: [{ type: 'text', text: 'codex-command' }] }));
    const completed = events(await until(output, 'turn.completed'), 'item.completed').map(event => event.snapshot.item);
    assert.deepEqual(completed.map(item => item.type), ['agentMessage', 'commandExecution', 'agentMessage']);
    assert.equal(completed[1].description, undefined);
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('Codex skill context budget warning is hidden without hiding the reply', { timeout: 20000 }, async () => {
  const f = await fixture();
  const adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-skill-warning', input: [{ type: 'text', text: 'skill-warning' }] }));
    assert.deepEqual(events(await until(output, 'turn.completed'), 'item.completed').map(event => event.snapshot.item.text), ['reply:skill-warning']);
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('permissions, forms (secret + custom answers), URL steps, failures and tool activity project onto the host contract', { timeout: 20000 }, async () => {
  const f = await fixture();
  // An agent without a session instruction channel (Codex) gets the Host instructions at launch, never in the prompt.
  const adapter = new AcpAdapter({ profile: { ...f.profile, sessionMeta: undefined }, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root, instructions: '[HOST]' }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-a', input: [{ type: 'text', text: 'approve' }] }));
    assert.equal((await f.notes()).find(note => note.new).new._meta, undefined);
    let pending = await interaction(output);
    assert.equal(pending.type, 'approval'); assert.equal(pending.title, 'Run command?'); assert.equal(pending.description, 'Reason: tests\nnpm test'); assert.equal(pending.action, 'execute');
    assert.deepEqual(pending.actions.map(action => [action.id, action.effect]), [['allow-once', 'allowOnce'], ['allow-session', 'allowAlways'], ['reject', 'denyOnce']]);
    assert.equal((await session.execute({ type: 'interaction.respond', interactionId: pending.interactionId, response: { type: 'approval', actionId: 'bogus' } })).ok, false);
    value(await session.execute({ type: 'interaction.respond', interactionId: pending.interactionId, response: { type: 'approval', actionId: 'allow-session' } }));
    let seen = await until(output, 'turn.completed');
    assert.equal(events(seen, 'interaction.closed')[0].reason, 'responded');
    assert.equal(events(seen, 'item.completed')[0].snapshot.item.text, 'approved:allow-session');
    assert.deepEqual((await f.notes()).filter(note => note.prompt).map(note => note.prompt), ['/rename approve', 'approve']);
    assert.equal((await f.notes()).find(note => note.initialize).instructions, 'PREFIX[HOST]');
    value(await session.execute({ type: 'turn.start', turnId: 'host-b', input: [{ type: 'text', text: 'form' }] }));
    pending = await interaction(output);
    assert.equal(pending.type, 'question'); assert.equal(pending.title, 'Choose region');
    assert.deepEqual(pending.questions.map(question => [question.id, question.type, question.optional, question.secret ?? null, question.multiple ?? null, question.allowOther ?? null]),
      [['region', 'choice', false, null, false, false], ['features', 'choice', true, null, true, false], ['token', 'text', false, true, null, null], ['question_0', 'choice', true, null, false, true]]);
    assert.equal(pending.questions[0].options[1].description, 'Europe');
    value(await session.execute({ type: 'interaction.respond', interactionId: pending.interactionId, response: { type: 'question', answers: { region: ['eu'], features: ['logs', 'metrics'], token: ['s3cret'], question_0: ['my own answer'] } } }));
    seen = await until(output, 'turn.completed');
    assert.equal(events(seen, 'item.completed')[0].snapshot.item.text, 'form:accept');
    assert.deepEqual((await f.notes()).find(note => note.form).form, { action: 'accept', content: { region: 'eu', features: ['logs', 'metrics'], token: 's3cret', question_0_custom: 'my own answer' } });
    value(await session.execute({ type: 'turn.start', turnId: 'host-c', input: [{ type: 'text', text: 'url' }] }));
    pending = await interaction(output);
    assert.equal(pending.type, 'approval'); assert.equal(pending.description, 'https://example.com/auth');
    value(await session.execute({ type: 'interaction.respond', interactionId: pending.interactionId, response: { type: 'approval', actionId: 'decline' } }));
    assert.equal(events(await until(output, 'turn.completed'), 'item.completed')[0].snapshot.item.text, 'url:decline');
    value(await session.execute({ type: 'turn.start', turnId: 'host-d', input: [{ type: 'text', text: 'tool' }] }));
    seen = await until(output, 'turn.completed');
    const completed = events(seen, 'item.completed').map(event => event.snapshot);
    assert.deepEqual(completed.map(snapshot => snapshot.item.type), ['reasoning', 'commandExecution', ...Array(8).fill('toolExecution'), 'contextCompaction', 'agentMessage']);
    assert.deepEqual(completed[1].item, { type: 'commandExecution', itemId: 'cmd', command: 'echo hi', description: 'Say hi', cwd: '/tmp', output: 'hi\n', outputTruncated: false, exitCode: 0 });
    // Claude Code tools, Codex's described commands and bare diffs all land on DSH's own rows; AskUserQuestion is left to the question row.
    assert.deepEqual(completed.slice(2, 10).map(snapshot => [snapshot.item.toolName, snapshot.item.arguments]), [
      ['edit', { file_path: '/tmp/a.txt', old_string: 'old', new_string: 'new' }],
      ['grep', { pattern: 'x', path: 'src', include: '*.ts' }],
      ['read', { file_path: '/tmp/b.txt' }],
      ['grep', { pattern: 'foo', path: 'src' }],
      ['web_search', { queries: ['acp'] }],
      ['write', { file_path: '/tmp/c.txt', content: 'c' }],
      ['edit', { file_path: '/tmp/d.txt', old_string: 'd0', new_string: 'd1' }],
      ['todo_write', { todos: [{ content: 'step one', priority: 'high', status: 'in_progress' }] }],
    ]);
    assert.deepEqual(events(seen, 'session.usage.changed').find(event => event.usage.contextUsedTokens).usage.contextUsedTokens, 4200);
    // Account windows riding the same update's `_meta` reach the Host as their own event, not as context usage.
    assert.deepEqual(events(seen, 'session.account.changed').map(event => event.account), [{ credits: { usedPercent: 7, periodType: 'five_hour' } }]);
    value(await session.execute({ type: 'turn.start', turnId: 'host-e', input: [{ type: 'text', text: 'fail' }] }));
    seen = await until(output, 'turn.completed');
    assert.equal(events(seen, 'item.completed')[0].snapshot.item.type, 'notice');
    assert.equal(events(seen, 'item.completed')[0].snapshot.item.title, 'Reconnecting... 1/5');
    assert.deepEqual(events(seen, 'turn.completed')[0].outcome, { status: 'failed', error: { code: 'nativeFailure', message: 'Usage limit reached', retryable: true } });
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('Harness subagents leave the main transcript for the sidebar: Claude Code tagged events (live and replayed) and Codex child sessions with their approvals', { timeout: 20000 }, async () => {
  const f = await fixture();
  const expected = [{ id: 'agent-1', parentId: null, name: 'Find auth', task: 'Search auth code', status: 'completed', entries: [
    { kind: 'thought', text: 'looking' }, { kind: 'message', text: 'Searching now' }, { kind: 'tool', title: 'grep auth', status: 'completed', output: 'src/auth.ts' },
  ] }];
  let adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  let ref;
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    ref = session.initialState.nativeRef;
    const initialize = (await f.notes()).find(note => note.initialize).initialize;
    assert.equal(initialize._meta['subagent-transcript'], true);
    assert.deepEqual(initialize._meta.jetbrains.air.capabilities, ['sessionFailure', 'recommendedValue', 'asyncTasks']);
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-sub', input: [{ type: 'text', text: 'claude-subagent' }] }));
    // The Agent call opens the subagent: running, timed from that sighting, with no finish time until the call completes.
    await startedItem(output, item => item.type === 'toolExecution' && item.toolName === 'Agent');
    const [live] = session.subagents();
    assert.equal(live.status, 'running');
    assert.equal(live.finishedAt, null);
    assert.ok(Date.parse(live.updatedAt) >= Date.parse(live.startedAt), 'activity never predates the first sighting');
    const completed = events(await until(output, 'turn.completed'), 'item.completed').map(event => event.snapshot.item);
    assert.deepEqual(completed.map(item => [item.type, item.toolName ?? item.text]), [['toolExecution', 'Agent'], ['agentMessage', 'found it']]);
    assert.deepEqual(untimed(session.subagents()), expected);
    const [done] = session.subagents();
    assert.equal(done.status, 'completed');
    assert.ok(done.finishedAt !== null && Date.parse(done.finishedAt) >= Date.parse(done.startedAt), 'a finished subagent carries the moment it ended');
    assert.equal(done.finishedAt, done.updatedAt, 'and one clock reading: a late event cannot outdate a settled record');
    await session.close();
  } finally { await adapter.close(); }
  const resumedAt = Date.now();
  adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: ref }));
    assert.deepEqual(untimed(session.subagents()), expected);
    const [replayed] = session.subagents();
    assert.equal(replayed.finishedAt, replayed.updatedAt, 'a replayed subagent stays settled');
    assert.ok(Date.parse(replayed.startedAt) >= resumedAt, 'ACP carries no times, so a replay is stamped with the moment it was reloaded');
    assert.deepEqual(value(await session.readSnapshot()).turns[0].items.map(snapshot => snapshot.item.type), ['toolExecution', 'agentMessage']);
    await session.close();
  } finally { await adapter.close(); await f.close(); }

  const g = await fixture();
  adapter = new AcpAdapter({ profile: { ...g.profile, nativeSubagents: true }, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: g.root }));
    assert.deepEqual((await g.notes()).find(note => note.initialize).initialize._meta.jetbrains.air.capabilities, ['sessionFailure', 'recommendedValue', 'asyncTasks', 'nativeSubagentSessions']);
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-codex-sub', input: [{ type: 'text', text: 'codex-subagent' }] }));
    const pending = await interaction(output);
    assert.equal(pending.title, 'ls');
    value(await session.execute({ type: 'interaction.respond', interactionId: pending.interactionId, response: { type: 'approval', actionId: 'yes' } }));
    const completed = events(await until(output, 'turn.completed'), 'item.completed').map(event => event.snapshot.item);
    assert.deepEqual(completed.map(item => item.text), ['child-permission:yes']);
    assert.deepEqual(untimed(session.subagents()), [{ id: 'child-1', parentId: null, name: 'explorer', task: 'Map the repo', status: 'completed', entries: [
      { kind: 'message', text: 'mapping' }, { kind: 'tool', title: 'ls', status: 'completed', output: 'src' }, { kind: 'message', text: 'late' },
    ] }]);
    const [child] = session.subagents();
    assert.ok(child.finishedAt !== null, 'a Codex child session reports its own end');
    assert.equal(child.finishedAt, child.updatedAt, 'work that arrives after the settle does not reopen its clock');
    await session.close();
  } finally { await adapter.close(); await g.close(); }
});

test('an Agent call whose result arrives without its tool name still settles its subagent, live and after a resume', { timeout: 20000 }, async () => {
  const f = await fixture();
  let adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  let ref;
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    ref = session.initialState.nativeRef;
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-bg', input: [{ type: 'text', text: 'claude-background-agent' }] }));
    await until(output, 'turn.completed');
    assert.deepEqual(session.subagents().map(agent => [agent.id, agent.name, agent.status]), [['agent-bg', 'Map pages', 'completed']]);
    await session.close();
  } finally { await adapter.close(); }
  adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: ref }));
    const [replayed] = session.subagents();
    assert.deepEqual([replayed.id, replayed.status], ['agent-bg', 'completed'], 'a resumed session must not show a finished subagent as running');
    assert.notEqual(replayed.finishedAt, null);
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('what Claude Code writes after its turn, woken by a finished background task, is shown in a turn of its own; prompt turns keep their keys across a resume', { timeout: 20000 }, async () => {
  const f = await fixture();
  const { continuationEnd } = claudeProfile({ environment: {} });
  const usage = meta => ({ sessionUpdate: 'usage_update', used: 1, size: 2, ...(meta ? { _meta: meta } : {}) });
  assert.deepEqual([usage(), usage({ '_claude/origin': { kind: 'human' } }), usage({ '_claude/origin': { kind: 'task-notification' } })].map(continuationEnd), [false, false, true]);
  const profile = { ...f.profile, continuationEnd };
  const prompt = async (session, output, turnId, text, reply) => {
    value(await session.execute({ type: 'turn.start', turnId, input: [{ type: 'text', text }] }));
    const seen = await until(output, 'turn.completed');
    // The title command's own line, written before the turn exists, is neither a follow-up nor part of the reply.
    assert.deepEqual(events(seen, 'session.continued'), []);
    assert.deepEqual(events(seen, 'item.completed').map(event => event.snapshot.item.text), [reply]);
    return events(seen, 'turn.completed')[0].nativeTurnRef.nativeTurnKey;
  };
  let adapter = new AcpAdapter({ profile, environment: {} });
  let ref, keys;
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    ref = session.initialState.nativeRef;
    const output = session.outputs[Symbol.asyncIterator]();
    const first = await prompt(session, output, 'host-bg', 'claude-background-task', 'started');
    await until(output, 'session.continued');
    assert.equal(session.hasBackgroundTasks(), true, 'the process must not be reclaimed while the agent works on its own');
    // The Host needs a moment to open the turn; the agent's approval request is already here by then.
    await new Promise(resolve => setTimeout(resolve, 150));
    value(await session.execute({ type: 'turn.start', turnId: 'host-follow', input: [], continuation: true }));
    const seen = [];
    // An approval refused unseen would leave the cycle, and this turn, open for good.
    const overdue = new Promise((_, reject) => setTimeout(() => reject(new Error('the follow-up turn never completed')), 5000).unref());
    while (events(seen, 'turn.completed').length === 0) {
      const next = (await Promise.race([output.next(), overdue])).value;
      seen.push(next);
      // Asked before the turn existed: it must reach the user once the turn does, not be refused unseen.
      if (next.kind === 'interaction') value(await session.execute({ type: 'interaction.respond', interactionId: next.interaction.interactionId, response: { type: 'approval', actionId: 'allow-once' } }));
    }
    assert.equal(seen.filter(entry => entry.kind === 'interaction').length, 1);
    const [started] = events(seen, 'turn.started'), [done] = events(seen, 'turn.completed');
    assert.deepEqual([started.turnId, done.turnId, done.outcome.status], ['host-follow', 'host-follow', 'succeeded']);
    assert.equal(started.nativeTurnRef ?? done.nativeTurnRef, undefined, 'a turn no prompt opened binds no native turn');
    assert.deepEqual(events(seen, 'item.completed').map(event => [event.snapshot.item.type, event.snapshot.item.text ?? event.snapshot.outcome.status]),
      [['agentMessage', 'task finished'], ['toolExecution', 'succeeded'], ['agentMessage', 'all six screens are ready']], 'what arrived before and after the turn opened, in order');
    assert.equal(session.hasBackgroundTasks(), false);
    keys = [first, await prompt(session, output, 'host-next', 'after', 'reply:after')];
    await session.close();
  } finally { await adapter.close(); }
  adapter = new AcpAdapter({ profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: ref }));
    const turns = value(await session.readSnapshot()).turns;
    assert.deepEqual(turns.map(turn => turn.input[0].text), ['claude-background-task', '<task-notification>done</task-notification>', 'after']);
    assert.deepEqual([turns[0], turns[2]].map(turn => turn.nativeTurnRef.nativeTurnKey), keys, 'replayed prompt turns carry the keys their live turns were bound to');
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('Devin 继承原有配置，隔离每次启动的宿主说明，恢复后轮次标识不变', { timeout: 20000 }, async t => {
  const f = await fixture();
  t.after(f.close);
  const env = { PATH: process.env.PATH, DEVIN_BIN: process.execPath, XDG_CONFIG_HOME: f.root, APPDATA: f.root };
  const profile = devinProfile(undefined, env);
  assert.equal(profile.isInstalled(), true);
  assert.equal(devinProfile(undefined, { DEVIN_BIN: join(f.root, 'missing') }).isInstalled(), false);
  const rules = dir => join(dir, 'devin', 'AGENTS.local.md');
  await mkdir(join(f.root, 'devin'));
  await writeFile(rules(f.root), '原有规则');
  await writeFile(join(f.root, 'devin', 'config.json'), '{}');
  const launches = [];
  const adapter = new AcpAdapter({ profile: { ...profile, spawn(environment, instructions) {
    const launch = profile.spawn(environment, instructions);
    const dir = launch.env[process.platform === 'win32' ? 'APPDATA' : 'XDG_CONFIG_HOME'];
    launches.push(dir);
    assert.equal(launch.command, process.execPath);
    assert.deepEqual(launch.args, ['acp', '--process-model', 'in-process']);
    return { ...launch, ...f.profile.spawn(launch.env) };
  } }, environment: env });
  t.after(() => adapter.close());
  const session = value(await adapter.open({ kind: 'create', cwd: f.root, instructions: '仅首轮' }));
  assert.match(await readFile(rules(launches[0]), 'utf8'), /原有规则[\s\S]*仅首轮/);
  assert.equal(await readFile(join(launches[0], 'devin', 'config.json'), 'utf8'), '{}');
  const output = session.outputs[Symbol.asyncIterator]();
  value(await session.execute({ type: 'turn.start', turnId: 'one', input: [{ type: 'text', text: '第' }, { type: 'text', text: '一轮' }] }));
  const key = events(await until(output, 'turn.completed'), 'turn.completed')[0].nativeTurnRef.nativeTurnKey;
  await session.close();
  const resumed = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: session.initialState.nativeRef, instructions: '恢复说明' }));
  assert.equal(value(await resumed.readSnapshot()).turns[0].nativeTurnRef.nativeTurnKey, key);
  assert.equal((await f.notes()).find(n => n.prompt).prompt, '第一轮');
  const restored = await readFile(rules(launches[1]), 'utf8');
  assert.match(restored, /恢复说明/);
  assert.doesNotMatch(restored, /仅首轮/);
  await resumed.close();
  assert.equal(await readFile(rules(f.root), 'utf8'), '原有规则');
  for (const dir of launches) await assert.rejects(readFile(rules(dir)), { code: 'ENOENT' });
});

test('a new process resumes through session/load, rebuilds the same turn keys, and forks at a message boundary', { timeout: 20000 }, async () => {
  const f = await fixture();
  let adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  let ref, keys;
  try {
    // An agent with an instruction channel (Claude Code's system prompt) keeps the Host instructions out of every prompt.
    const session = value(await adapter.open({ kind: 'create', cwd: f.root, instructions: '[HOST]' }));
    ref = session.initialState.nativeRef;
    const output = session.outputs[Symbol.asyncIterator]();
    keys = [];
    for (const text of ['first', 'first', 'second']) {
      value(await session.execute({ type: 'turn.start', turnId: 'host-' + keys.length, input: [{ type: 'text', text }] }));
      keys.push(events(await until(output, 'turn.completed'), 'turn.completed')[0].nativeTurnRef.nativeTurnKey);
    }
    assert.notEqual(keys[0], keys[1]);
    const notes = await f.notes();
    assert.equal(notes.find(note => note.new).new._meta.systemPrompt.append, 'PREFIX[HOST]');
    assert.ok(notes.filter(note => note.prompt).every(note => !note.prompt.includes('[HOST]')));
    await session.close();
  } finally { await adapter.close(); }
  adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    assert.equal((await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: { ...ref, harnessId: 'claude-code' } })).ok, false);
    const session = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: ref }));
    const snapshot = value(await session.readSnapshot());
    assert.deepEqual(snapshot.turns.map(turn => turn.nativeTurnRef.nativeTurnKey), keys);
    assert.deepEqual(snapshot.turns.map(turn => turn.items[0].item.text), ['reply:first', 'reply:first', 'reply:second']);
    assert.equal(value(await session.fork(keys[1])).nativeSessionId, 'forked-m2');
    assert.equal(value(await session.fork()).nativeSessionId, 'forked-all');
    assert.equal(await session.fork(null).then(result => result.value), undefined);
    assert.equal((await session.fork('missing')).ok, false);
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-3', input: [{ type: 'text', text: 'third' }] }));
    const seen = await until(output, 'turn.completed');
    assert.equal(events(seen, 'item.completed')[0].snapshot.item.text, 'reply:third');
    assert.equal(value(await session.readSnapshot()).turns.length, 4);
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('linked project directories reach the agent on session/new, session/load and session/fork, and stay out of requests without them', { timeout: 20000 }, async () => {
  const f = await fixture();
  const linked = [join(f.root, 'other-a'), join(f.root, 'other-b')];
  let adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  let ref;
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root, additionalDirectories: linked }));
    ref = session.initialState.nativeRef;
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-0', input: [{ type: 'text', text: 'first' }] }));
    await until(output, 'turn.completed');
    assert.deepEqual((await f.notes()).find(note => note.new).new.additionalDirectories, linked);
    await session.close();
  } finally { await adapter.close(); }
  adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: ref, additionalDirectories: linked }));
    value(await session.fork());
    await session.close();
    // Unlinked again: the next open says nothing about directories, as before this feature.
    const plain = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: ref }));
    value(await plain.fork());
    await plain.close();
    const notes = await f.notes();
    assert.deepEqual(notes.filter(note => note.load).map(note => note.load.additionalDirectories), [linked, null]);
    assert.deepEqual(notes.filter(note => 'forkDirectories' in note).map(note => note.forkDirectories), [linked, null]);
  } finally { await adapter.close(); await f.close(); }
});

test('launch-time instructions keep every prompt and its replay the user\'s own, and a resumed process receives them again', { timeout: 20000 }, async () => {
  const f = await fixture();
  // Codex: the Host instructions ride on the process launch, so history replays only what the user wrote.
  const profile = { ...f.profile, sessionMeta: undefined };
  const live = async (session, output, text, turnId) => {
    value(await session.execute({ type: 'turn.start', turnId, input: [{ type: 'text', text }] }));
    return events(await until(output, 'turn.completed'), 'turn.completed')[0].nativeTurnRef.nativeTurnKey;
  };
  let adapter = new AcpAdapter({ profile, environment: {} });
  let ref;
  const keys = [];
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root, instructions: '[HOST]' }));
    ref = session.initialState.nativeRef;
    const output = session.outputs[Symbol.asyncIterator]();
    for (const text of ['first', 'first', 'second']) keys.push(await live(session, output, text, 'host-' + keys.length));
    assert.notEqual(keys[0], keys[1]);
    await session.close();
  } finally { await adapter.close(); }
  adapter = new AcpAdapter({ profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: ref, instructions: '[HOST]' }));
    const snapshot = value(await session.readSnapshot());
    assert.deepEqual(snapshot.turns.map(turn => turn.input[0].text), ['first', 'first', 'second']);
    assert.deepEqual(snapshot.turns.map(turn => turn.nativeTurnRef.nativeTurnKey), keys);
    keys.push(await live(session, session.outputs[Symbol.asyncIterator](), 'first', 'host-3'));
    await session.close();
    assert.deepEqual((await f.notes()).filter(note => note.initialize).map(note => note.instructions), ['PREFIX[HOST]', 'PREFIX[HOST]']);
    assert.deepEqual((await f.notes()).filter(note => note.prompt && !note.prompt.startsWith('/rename')).map(note => note.prompt), ['first', 'first', 'second', 'first']);
  } finally { await adapter.close(); await f.close(); }
});

test('an agent that exits mid-turn faults the session without leaking the turn', { timeout: 20000 }, async () => {
  const f = await fixture();
  const profile = { ...f.profile, spawn: environment => ({ command: process.execPath, args: ['--input-type=module', '-e', peer.replace("if (text === 'cancel')", "if (text === 'crash') process.exit(3);\n    if (text === 'cancel')")], env: { PATH: process.env.PATH, PEER_HISTORY: join(f.root, 'h.json'), PEER_LOG: join(f.root, 'l.jsonl'), ...environment } }) };
  const adapter = new AcpAdapter({ profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-x', input: [{ type: 'text', text: 'crash' }] }));
    const seen = await until(output, 'session.faulted');
    assert.equal(events(seen, 'turn.completed')[0].outcome.status, 'failed');
    assert.equal(events(seen, 'session.faulted')[0].error.code, 'processExited');
    assert.equal((await output.next()).done, true);
    assert.equal((await session.execute({ type: 'turn.start', turnId: 'host-y', input: [{ type: 'text', text: 'again' }] })).ok, false);
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('replayed history keeps tool states and output, and only a turn that ends on the agent\'s message after its tools counts as done', { timeout: 20000 }, async () => {
  const f = await fixture();
  const bash = (id, status, extra = {}) => ({ sessionUpdate: 'tool_call', toolCallId: id, title: 'npm test', name: 'Bash', kind: 'execute', status, rawInput: { command: 'npm test', description: 'Run tests' }, ...extra });
  await writeFile(join(f.root, 'history.json'), JSON.stringify([
    { input: 'done', userId: 'h1', replyId: 'r1', reply: 'all green', updates: [bash('t1', 'pending'), { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: [{ type: 'text', text: 'ok 12' }] }] },
    { input: 'half', userId: 'h2', updates: [{ sessionUpdate: 'agent_message_chunk', messageId: 'r2', content: { type: 'text', text: 'running tests' } }, bash('t2', 'in_progress')] },
    { input: 'tail', userId: 'h3', updates: [bash('t3', 'completed', { rawOutput: { formatted_output: 'exit 1', exitCode: 1 } })] },
    { input: 'failed tool', userId: 'h4', replyId: 'r4', reply: 'the command failed', updates: [bash('t4', 'failed')] },
    { input: 'limit', userId: 'h5', replyId: 'r5', reply: 'partial', updates: [{ sessionUpdate: 'session_info_update', _meta: { jetbrains: { air: { version: 1, sessionFailure: { id: 'l', revision: 1, category: 'limit', severity: 'error', title: 'Usage limit reached', actions: [] } } } } }] },
    { input: 'silent', userId: 'h6' },
    // Claude Code records a stop as a user message of its own after the partial reply.
    { input: 'stopped', userId: 'h7', replyId: 'r7', reply: 'half an answer' },
    { input: '[Request interrupted by user]', userId: 'h8' },
    // Claude's advisor, called beside a client tool, is dropped without a result and called again.
    { input: 'dropped advisor', userId: 'h9', replyId: 'r9', reply: 'reviewed', updates: [{ sessionUpdate: 'tool_call', toolCallId: 'srvtoolu_1', title: 'advisor', name: 'advisor', kind: 'other', status: 'pending', rawInput: {} }] },
  ]));
  const ref = { harnessId: 'codex', nativeSessionId: 'native-session', formatVersion: 1 };
  const snapshotWith = async turnOutcomes => {
    const adapter = new AcpAdapter({ profile: { ...f.profile, ...(turnOutcomes ? { turnOutcomes } : {}) }, environment: {} });
    try { const session = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: ref })); try { return value(await session.readSnapshot()).turns; } finally { await session.close(); } }
    finally { await adapter.close(); }
  };
  try {
    const turns = await snapshotWith();
    assert.deepEqual(turns.map(turn => [turn.input[0].text, turn.outcome.status, turn.outcome.reason ?? turn.outcome.error?.message ?? null]), [
      ['done', 'succeeded', null],
      ['half', 'unknown', '原生记录中该轮有未完成的工具调用'],
      ['tail', 'unknown', '原生记录中该轮停在工具调用，没有收尾回复'],
      ['failed tool', 'succeeded', null],
      ['limit', 'failed', 'Usage limit reached'],
      ['silent', 'unknown', '原生记录没有该轮的回复'],
      ['stopped', 'cancelled', '原生记录显示该轮已被用户中断'],
      ['dropped advisor', 'succeeded', null],
    ]);
    assert.deepEqual(turns[0].items[0], { item: { type: 'commandExecution', itemId: 't1', command: 'npm test', description: 'Run tests', output: 'ok 12', outputTruncated: false }, outcome: { status: 'succeeded' } });
    assert.equal(turns[2].items[0].item.output, 'exit 1');
    assert.equal(turns[3].items[0].outcome.status, 'failed');
    // The agent program's own record decides; a record that cannot be read changes nothing.
    const native = await snapshotWith(async id => { assert.equal(id, 'native-session'); return new Map([['h2', { status: 'cancelled', reason: 'interrupted' }], ['h3', { status: 'succeeded' }]]); });
    assert.deepEqual(native.slice(1, 3).map(turn => turn.outcome), [{ status: 'cancelled', reason: 'interrupted' }, { status: 'succeeded' }]);
    assert.equal(native[5].outcome.status, 'unknown');
    assert.equal((await snapshotWith(async () => { throw new Error('app-server unavailable'); }))[1].outcome.status, 'unknown');
  } finally { await f.close(); }
});

test('Codex turn outcomes page through app-server thread/turns/list and key each status by its user message', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-turns-'));
  const command = join(root, 'codex');
  await writeFile(command, `#!${process.execPath}
import { createInterface } from 'node:readline';
const turn = (status, id, error = null) => ({ id: 'turn-' + id, status, error, items: [{ type: 'userMessage', id }, { type: 'agentMessage', id: 'a' + id }], itemsView: 'summary' });
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  let result = {};
  if (request.method === 'thread/turns/list') {
    if (process.argv[2] !== 'app-server' || request.params.threadId !== 'thread-1' || request.params.itemsView !== 'summary') process.exit(3);
    result = request.params.cursor === null
      ? { data: [turn('completed', 'u1'), turn('interrupted', 'u2')], nextCursor: 'page-2', backwardsCursor: null }
      : { data: [turn('failed', 'u3', { message: 'model error' }), turn('inProgress', 'u4')], nextCursor: null, backwardsCursor: null };
  }
  process.stdout.write(JSON.stringify({ id: request.id, result }) + '\\n');
}
`);
  await chmod(command, 0o755);
  try {
    const outcomes = await codexTurnOutcomes(command, { PATH: process.env.PATH }, 'thread-1');
    assert.deepEqual([...outcomes], [
      ['u1', { status: 'succeeded' }],
      ['u2', { status: 'cancelled', reason: 'Codex 原生记录：该轮已中断' }],
      ['u3', { status: 'failed', error: { code: 'nativeFailure', message: 'model error', retryable: true } }],
      ['u4', { status: 'unknown', reason: 'Codex 原生记录显示该轮仍在执行' }],
    ]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Codex plugins come from app-server plugin/installed as the linked mentions Codex injects', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-plugins-'));
  const command = join(root, 'codex');
  await writeFile(command, `#!${process.execPath}
import { createInterface } from 'node:readline';
const plugin = (id, name, extra = {}) => ({ id, name, installed: true, enabled: true, availability: 'AVAILABLE',
  interface: { displayName: name === 'notion' ? 'Notion' : null, shortDescription: name === 'notion' ? 'Notion docs and workflows' : null }, ...extra });
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  let result = {};
  if (request.method === 'plugin/installed') {
    if (process.argv[2] !== 'app-server' || request.params.cwds[0] !== '/work') process.exit(3);
    result = { marketplaceLoadErrors: [], marketplaces: [
      { name: 'openai-curated', path: null, interface: null, plugins: [plugin('notion@openai-curated', 'notion'), plugin('sentry@openai-curated', 'sentry', { interface: null }),
        plugin('off@openai-curated', 'off', { enabled: false }), plugin('gone@openai-curated', 'gone', { installed: false }), plugin('admin@openai-curated', 'admin', { availability: 'DISABLED_BY_ADMIN' })] },
      { name: 'repo', path: '/work', interface: null, plugins: [plugin('notion@openai-curated', 'notion'), plugin('bad name@repo', 'bad name')] },
    ] };
  }
  process.stdout.write(JSON.stringify({ id: request.id, result }) + '\\n');
}
`);
  await chmod(command, 0o755);
  try {
    assert.deepEqual(await codexPlugins(command, { PATH: process.env.PATH }, '/work'), [
      { name: 'notion', displayName: 'Notion', description: 'Notion docs and workflows', mention: '[@notion](plugin://notion@openai-curated)' },
      { name: 'sentry', displayName: 'sentry', description: null, mention: '[@sentry](plugin://sentry@openai-curated)' },
    ]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('background tasks the agent announces keep the session busy until they end, and stay out of the transcript', { timeout: 20000 }, async () => {
  const f = await fixture();
  const adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    assert.equal(session.hasBackgroundTasks(), false);
    value(await session.execute({ type: 'turn.start', turnId: 'host-bg', input: [{ type: 'text', text: 'background' }] }));
    const seen = await until(output, 'turn.completed');
    assert.equal(events(seen, 'session.task.changed')[0]?.task.name, 'npm run dev');
    assert.deepEqual(events(seen, 'item.completed').map(event => [event.snapshot.item.type, event.snapshot.item.text]), [['agentMessage', 'started']]);
    assert.equal(session.hasBackgroundTasks(), true);
    value(await session.execute({ type: 'turn.start', turnId: 'host-bg-done', input: [{ type: 'text', text: 'background-done' }] }));
    await until(output, 'turn.completed');
    assert.equal(session.hasBackgroundTasks(), false);
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('background task details and terminal output survive the prompt boundary, and stop targets one native task', { timeout: 20000 }, async () => {
  const f = await fixture(), adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'panel', input: [{ type: 'text', text: 'background-panel' }] }));
    const started = events(await until(output, 'turn.completed'), 'session.task.changed');
    assert.equal(started[0]?.task.command, 'npm test');
    assert.equal(started[0]?.task.output, '启动\n');
    let task;
    do { task = (await until(output, 'session.task.changed')).at(-1).event.task; } while (task.status === 'running');
    assert.equal(task.status, 'completed');
    assert.equal(task.output, '启动\n测试通过\n');
    assert.equal(task.exitCode, 0);
    value(await session.execute({ type: 'turn.start', turnId: 'stop', input: [{ type: 'text', text: 'background' }] }));
    await until(output, 'turn.completed');
    value(await session.stopBackgroundTask('task-1'));
    assert.equal((await until(output, 'session.task.changed')).at(-1).event.task.status, 'stopped');
    assert.deepEqual((await f.notes()).find(note => note.stopTask).stopTask, { sessionId: 'native-session', asyncTaskId: 'task-1' });
    assert.equal(session.hasBackgroundTasks(), false);
    value(await session.execute({ type: 'turn.start', turnId: 'child', input: [{ type: 'text', text: 'background-child' }] }));
    await until(output, 'turn.completed');
    value(await session.stopBackgroundTask('child-task'));
    await until(output, 'session.task.changed');
    assert.deepEqual((await f.notes()).filter(note => note.stopTask).at(-1).stopTask, { sessionId: 'native-session', asyncTaskId: 'child-task' });
  } finally { await adapter.close(); await f.close(); }
});

test('a finished background task keeps the Claude Code process until the follow-up it wakes reports its result', { timeout: 20000 }, async () => {
  const f = await fixture();
  const adapter = new AcpAdapter({ profile: { ...f.profile, continuationEnd: claudeProfile({ environment: {} }).continuationEnd }, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-bg', input: [{ type: 'text', text: 'background' }] }));
    await until(output, 'turn.completed');
    assert.equal(session.hasRunningBackgroundTasks(), true, 'a live background task counts as actively running');
    value(await session.execute({ type: 'turn.start', turnId: 'host-bg-done', input: [{ type: 'text', text: 'claude-background-done' }] }));
    await until(output, 'turn.completed');
    assert.equal(session.hasBackgroundTasks(), true, 'the agent is about to answer the notification; closing now would cut that cycle off');
    assert.equal(session.hasRunningBackgroundTasks(), false, 'wake-grace alone is not an actively running background task');
    await until(output, 'session.continued');
    assert.equal(session.hasRunningBackgroundTasks(), true, 'a detached continuation stream counts as active until adopted');
    value(await session.execute({ type: 'turn.start', turnId: 'host-wake', input: [], continuation: true }));
    await until(output, 'turn.completed');
    assert.equal(session.hasBackgroundTasks(), false);
    assert.equal(session.hasRunningBackgroundTasks(), false);
    await session.close();
  } finally { await adapter.close(); await f.close(); }
});

test('tool output is truncated at the profile\'s live limit, both in a live turn and in replayed history', { timeout: 20000 }, async () => {
  const f = await fixture();
  let limit = 2;
  const profile = { ...f.profile, sessionMeta: undefined, limits: () => ({ toolOutputChars: limit }) };
  await writeFile(join(f.root, 'history.json'), JSON.stringify([{ input: 'done', userId: 'h1', replyId: 'r1', reply: 'all green', updates: [
    { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'npm test', name: 'Bash', kind: 'execute', status: 'completed', rawInput: { command: 'npm test' }, rawOutput: [{ type: 'text', text: 'ok 12' }] },
  ] }]));
  const adapter = new AcpAdapter({ profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-tool', input: [{ type: 'text', text: 'tool' }] }));
    const command = events(await until(output, 'turn.completed'), 'item.completed').map(event => event.snapshot.item).find(item => item.type === 'commandExecution');
    assert.deepEqual([command.output, command.outputTruncated], ['hi', true]);
    await session.close();
    limit = 3;
    const resumed = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: { harnessId: 'codex', nativeSessionId: 'native-session', formatVersion: 1 } }));
    try {
      const replayed = value(await resumed.readSnapshot()).turns[0].items[0].item;
      assert.deepEqual([replayed.output, replayed.outputTruncated], ['ok ', true]);
    } finally { await resumed.close(); }
  } finally { await adapter.close(); await f.close(); }
});


test('AIR file diffs, web actions and local image links survive live updates and replay', { timeout: 20000 }, async () => {
  const { AcpToolCallRenderer } = await import('../node_modules/@agentclientprotocol/claude-agent-acp/dist/tool-calls/renderer.js');
  const f = await fixture(), path = join(f.root, 'updates.json');
  const adapter = new AcpAdapter({ profile: f.profile, environment: { PEER_UPDATES: path } });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const caps = (await f.notes()).find(note => note.initialize).initialize;
    const renderer = AcpToolCallRenderer.for(caps);
    const updates = [];
    for (const tool of [
      { id: 'air-edit', name: 'Edit', input: { file_path: '/tmp/a.txt', old_string: 'old', new_string: 'new' } },
      { id: 'air-write', name: 'Write', input: { file_path: '/tmp/b.txt', content: 'new file' } },
    ]) {
      updates.push(renderer.toolCall(tool, { cwd: f.root }), { sessionUpdate: 'tool_call_update', toolCallId: tool.id, status: 'completed' });
    }
    updates.push(
      { sessionUpdate: 'tool_call', toolCallId: 'sparse-patch', title: 'Editing files', kind: 'edit', status: 'pending', content: [{ type: 'diff', path: '/tmp/empty.txt', oldText: '', newText: 'changed' }] },
      { sessionUpdate: 'tool_call_update', toolCallId: 'sparse-patch', status: 'completed' },
      { sessionUpdate: 'tool_call', toolCallId: 'alias', name: 'Write', title: 'write', kind: 'edit', status: 'completed', rawInput: { path: '/tmp/c.txt', file_text: '' } },
      { sessionUpdate: 'tool_call', toolCallId: 'web-air', title: 'Web search: acp', kind: 'search', status: 'completed', rawInput: { query: 'acp', action: { type: 'search', queries: ['acp', 'sdk'] } } },
      { sessionUpdate: 'tool_call', toolCallId: 'web-open', title: 'Open page', kind: 'search', status: 'completed', rawInput: { action: { type: 'openPage', url: 'https://example.org' } } },
      { sessionUpdate: 'tool_call', toolCallId: 'image-air', title: 'view_image', kind: 'read', status: 'pending', rawInput: { path: '/tmp/image.png' } },
      { sessionUpdate: 'tool_call_update', toolCallId: 'image-air', content: [
        { type: 'content', content: { type: 'resource_link', name: 'image', uri: 'file:///tmp/image.png' } },
        { type: 'content', content: { type: 'resource_link', name: 'remote', uri: 'https://example.org/image.png' } },
        { type: 'content', content: { type: 'resource_link', name: 'text', uri: '/tmp/notes.txt' } },
      ] },
      { sessionUpdate: 'tool_call_update', toolCallId: 'image-air', status: 'completed' },
    );
    await writeFile(path, JSON.stringify(updates));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'air', input: [{ type: 'text', text: 'wire' }] }));
    const seen = await until(output, 'turn.completed');
    const items = events(seen, 'item.completed').map(event => event.snapshot.item);
    const check = items => {
      const edit = items.find(item => item.itemId === 'air-edit');
      assert.equal(edit.toolName, 'edit');
      assert.deepEqual(items.find(item => item.itemId === 'sparse-patch#0').arguments, { file_path: '/tmp/empty.txt', old_string: '', new_string: 'changed' });
      assert.deepEqual(edit.arguments, { file_path: '/tmp/a.txt', old_string: 'old', new_string: 'new' });
      assert.equal(items.find(item => item.itemId === 'air-write').arguments.content, 'new file');
      assert.deepEqual(items.find(item => item.itemId === 'alias').arguments, { file_path: '/tmp/c.txt', content: '' });
      assert.deepEqual(items.find(item => item.itemId === 'web-air').arguments, { queries: ['acp', 'sdk'] });
      assert.deepEqual(items.find(item => item.itemId === 'web-open').arguments, { url: 'https://example.org' });
      assert.deepEqual(items.find(item => item.itemId === 'image-air').output.content, [{ type: 'imageFile', path: '/tmp/image.png' }]);
      assert.equal(items.filter(item => item.itemId.startsWith('air-edit')).length, 1);
    };
    check(items);
    await session.close();
    const resumed = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: session.initialState.nativeRef }));
    check(value(await resumed.readSnapshot()).turns[0].items.map(entry => entry.item));
  } finally { await adapter.close(); await f.close(); }
});


test('live configuration directories replace removed choices and notices never complete replayed turns', { timeout: 20000 }, async () => {
  const f = await fixture(), path = join(f.root, 'updates.json');
  const adapter = new AcpAdapter({ profile: f.profile, environment: { PEER_UPDATES: path } });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    await writeFile(path, JSON.stringify([
      { sessionUpdate: 'config_option_update', configOptions: [
        { id: 'new-model', name: 'Model', category: 'model', type: 'select', currentValue: 'new', options: [{ value: 'new', name: 'New' }] },
        { id: 'new-effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'medium', options: [{ value: 'medium', name: 'Medium' }] },
        { id: 'new-flag', name: 'Flag', type: 'boolean', currentValue: true },
      ] },
      { sessionUpdate: 'notice', severity: 'warning', title: 'Hook blocked', description: 'Check hook' },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Legacy information' }, _meta: { claudeCode: { kind: 'informational', level: 'notice' } } },
    ]));
    value(await session.execute({ type: 'turn.start', turnId: 'notice', input: [{ type: 'text', text: 'notice-only' }] }));
    const seen = await until(output, 'turn.completed');
    assert.equal(events(seen, 'item.completed').filter(event => event.snapshot.item.type === 'agentMessage').length, 0);
    assert.deepEqual(events(seen, 'item.completed').filter(event => event.snapshot.item.type === 'notice').map(event => event.snapshot.item.text), ['Check hook', 'Legacy information']);
    const inspection = session.inspect();
    assert.equal(inspection.catalog.models[0].label, 'New');
    assert.deepEqual(session.initialState.availableThinkingOptions, [{ id: 'medium', label: 'Medium' }]);
    assert.deepEqual(session.initialState.configValues, { 'new-flag': true });
    assert.equal((await session.execute({ type: 'config.select', configId: 'fast-mode', value: false })).ok, false);
    assert.equal((await session.execute({ type: 'thinking.select', thinkingOptionId: 'high' })).ok, false);
    assert.equal((await session.execute({ type: 'model.select', model: modelRef('gpt-5.5') })).ok, false);
    await session.close();
    const resumed = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: session.initialState.nativeRef }));
    const turn = value(await resumed.readSnapshot()).turns[0];
    assert.equal(turn.outcome.status, 'unknown');
    assert.equal(turn.items.some(entry => entry.item.type === 'agentMessage'), false);
  } finally { await adapter.close(); await f.close(); }
});

test('AIR permissions preserve full presentation titles and auth pushes reach the session', { timeout: 20000 }, async () => {
  const f = await fixture(), adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'permission-air', input: [{ type: 'text', text: 'approve-air' }] }));
    const pending = await interaction(output);
    assert.equal(pending.title, 'x'.repeat(500));
    assert.ok(pending.description.startsWith('AIR reason')); assert.equal(pending.action, 'read');
    value(await session.execute({ type: 'interaction.respond', interactionId: pending.interactionId, response: { type: 'approval', actionId: 'reject' } }));
    await until(output, 'turn.completed');
    value(await session.execute({ type: 'turn.start', turnId: 'auth', input: [{ type: 'text', text: 'auth' }] }));
    const seen = await until(output, 'turn.completed');
    assert.deepEqual(events(seen, 'session.auth.changed')[0].authStatus, { kind: 'none', label: 'Not logged in' });
    assert.equal(session.initialState.authStatus.kind, 'none');
    value(await session.execute({ type: 'turn.start', turnId: 'auth-required', input: [{ type: 'text', text: 'auth-required' }] }));
    const failed = await until(output, 'turn.completed');
    assert.equal(events(failed, 'turn.completed')[0].outcome.error.code, 'authenticationRequired');
    assert.equal(session.initialState.authStatus.label, '未登录');
  } finally { await adapter.close(); await f.close(); }
});


test('ACP frames accept the 32 MiB boundary and fail oversize with the actual transport error', { timeout: 20000 }, async () => {
  const f = await fixture(), adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'frame', input: [{ type: 'text', text: 'frame-boundary' }] }));
    const boundary = await until(output, 'turn.completed');
    assert.equal(events(boundary, 'turn.completed')[0].outcome.status, 'succeeded');
    const item = events(boundary, 'item.completed').find(event => event.snapshot.item.itemId === 'frame').snapshot.item;
    assert.equal(item.output.content[0].text.length, 64000);
    assert.equal(item.output.truncated, true);
    value(await session.execute({ type: 'turn.start', turnId: 'oversized', input: [{ type: 'text', text: 'oversized' }] }));
    const seen = await until(output, 'turn.completed');
    const outcome = events(seen, 'turn.completed')[0].outcome;
    assert.equal(outcome.status, 'failed');
    assert.match(outcome.error.message, /33554432 byte limit/u);
    assert.equal(outcome.error.code, 'processExited');
    const fault = (await output.next()).value.event;
    assert.equal(fault.type, 'session.faulted');
    assert.match(fault.error.message, /33554432 byte limit/u);
    assert.equal(session.hasBackgroundTasks(), false);
  } finally { await adapter.close(); await f.close(); }
});

test('per-model thinking levels survive a live configuration change', { timeout: 20000 }, async () => {
  const f = await fixture(), adapter = new AcpAdapter({ profile: f.profile, environment: {} });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const levels = () => session.inspect().catalog.models.map(model => [model.label, model.supportedThinkingOptionIds ?? null]);
    const before = levels();
    assert.deepEqual(before.slice(0, 2), [['GPT-5.5', ['low', 'high']], ['Mini', ['low']]]);
    value(await session.execute({ type: 'config.select', configId: 'fast-mode', value: true }));
    assert.deepEqual(levels(), before);
  } finally { await adapter.close(); await f.close(); }
});

test('a final hook diff never rewrites an Edit or Write row, and a status-only completion keeps text beside images', { timeout: 20000 }, async () => {
  const { AcpToolCallRenderer } = await import('../node_modules/@agentclientprotocol/claude-agent-acp/dist/tool-calls/renderer.js');
  const f = await fixture(), path = join(f.root, 'updates.json');
  const adapter = new AcpAdapter({ profile: f.profile, environment: { PEER_UPDATES: path } });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root }));
    const renderer = AcpToolCallRenderer.for((await f.notes()).find(note => note.initialize).initialize);
    const done = toolCallId => ({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
    const content = 'line1\nline2\nNEW\nline4\n';
    // The PostToolUse hook replaces the tool call's content with one diff per hunk (claude-agent-acp dist/diff.js).
    await writeFile(path, JSON.stringify([
      renderer.toolCall({ id: 'hook-edit', name: 'Edit', input: { file_path: '/tmp/a.txt', old_string: 'x', new_string: 'y', replace_all: true } }, { cwd: f.root }),
      await renderer.hookResult({ id: 'hook-edit', name: 'Edit' }, { filePath: '/tmp/a.txt', structuredPatch: [
        { oldStart: 1, newStart: 1, lines: [' ctx1', '-x', '+y'] }, { oldStart: 50, newStart: 50, lines: [' ctx2', '-x', '+y'] }] }, f.root),
      done('hook-edit'),
      renderer.toolCall({ id: 'hook-write', name: 'Write', input: { file_path: '/tmp/b.txt', content } }, { cwd: f.root }),
      await renderer.hookResult({ id: 'hook-write', name: 'Write' }, { type: 'update', filePath: '/tmp/b.txt', content, originalFile: 'line1\nline2\nOLD\nline4\n',
        structuredPatch: [{ oldStart: 2, newStart: 2, lines: [' line2', '-OLD', '+NEW', ' line4'] }] }, f.root),
      done('hook-write'),
      { sessionUpdate: 'tool_call', toolCallId: 'mixed', title: 'mcp.x.y', kind: 'other', status: 'in_progress', rawInput: { a: 1 } },
      { sessionUpdate: 'tool_call_update', toolCallId: 'mixed', content: [{ type: 'content', content: { type: 'text', text: 'hello' } }, { type: 'content', content: { type: 'image', mimeType: 'image/png', data: 'AAAA' } }] },
      done('mixed'),
    ]));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'hook', input: [{ type: 'text', text: 'wire' }] }));
    const seen = await until(output, 'turn.completed');
    const check = items => {
      const rows = items.filter(item => /^(hook-|mixed)/u.test(item.itemId)).map(item => [item.itemId, item.toolName, item.arguments]);
      assert.deepEqual(rows.slice(0, 2), [
        ['hook-edit', 'edit', { file_path: '/tmp/a.txt', old_string: 'x', new_string: 'y', replace_all: true }],
        ['hook-write', 'write', { file_path: '/tmp/b.txt', content }],
      ]);
      assert.equal(rows.length, 3);
      assert.deepEqual(items.find(item => item.itemId === 'mixed').output.content, [{ type: 'text', text: 'hello' }, { type: 'image', mimeType: 'image/png', base64Data: 'AAAA' }]);
    };
    check(events(seen, 'item.completed').map(event => event.snapshot.item));
    await session.close();
    const resumed = value(await adapter.open({ kind: 'resume', cwd: f.root, nativeRef: session.initialState.nativeRef }));
    check(value(await resumed.readSnapshot()).turns[0].items.map(entry => entry.item));
  } finally { await adapter.close(); await f.close(); }
});


test('工单 MCP 配置通过实际 ACP 请求传给创建和恢复，普通会话仍为空', {timeout:15000}, async()=>{
 const f=await fixture();
 const servers=[{type:'http',name:'dsh-superagent',url:'http://127.0.0.1:1234/mcp',headers:[{name:'Authorization',value:'Bearer test-only'}]}];
 const adapter=new AcpAdapter({profile:f.profile,environment:{}});
 try{
  const first=value(await adapter.open({kind:'create',cwd:f.root,mcpServers:servers}));
  const ref=first.initialState.nativeRef;await first.close();
  const second=value(await adapter.open({kind:'resume',cwd:f.root,nativeRef:ref,mcpServers:servers}));await second.close();
  const plain=value(await adapter.open({kind:'create',cwd:f.root}));await plain.close();
  const notes=await f.notes();
  assert.deepEqual(notes.filter(note=>note.new).map(note=>note.new.mcpServers),[servers,[]]);
  assert.deepEqual(notes.find(note=>note.load).load.mcpServers,servers);
 }finally{await adapter.close();await f.close();}
});

test('Antigravity 在未授权或讨论权限不匹配时拒绝启动进程', async () => {
  let launches = 0;
  const adapter = new AcpAdapter({ environment: {}, profile: {
    harnessId: 'antigravity', spawn() { launches++; throw new Error('unexpected spawn'); },
  } });
  try {
    for (const [hints, pattern] of [[{permissionModeId: 'blocked'}, /不支持|选择权限模式/], [{discussion: true}, /计划模式/], [{permissionModeId: 'default', discussion: true}, /计划模式/]]) {
      const result = await adapter.open({kind: 'create', cwd: process.cwd(), ...hints});
      assert.equal(result.ok, false);
      assert.match(result.error.message, pattern);
    }
    assert.equal(launches, 0);
  } finally { await adapter.close(); }
});

test('Antigravity 冷启动等待异步模型目录并应用首轮选型', async () => {
  const f = await fixture();
  const adapter = new AcpAdapter({profile: {...f.profile, harnessId: 'antigravity'}, environment: {DELAY_MODELS: '1'}});
  try {
    assert.ok((await adapter.inspect({cwd: f.root})).catalog.models.some(model => model.ref.id === 'gpt-5.5-mini'));
    const session = value(await adapter.open({kind: 'create', cwd: f.root, permissionModeId: 'agent', model: modelRef('gpt-5.5-mini')}));
    assert.equal(session.initialState.effectiveModel.id, 'gpt-5.5-mini');
  } finally { await adapter.close(); await f.close(); }
});

test('Antigravity 用量窗口保留分组并转换剩余比例', async () => {
  const {antigravityAccountSnapshot: parse} = await import('../dist/acp-profiles.js');
  const stamp = '2026-11-30T09:00:00Z';
  const account = parse(['Gemini Models\tWeekly Limit Remaining\t72%\t' + stamp,
    'Claude and GPT models\tFive Hour Limit Remaining\t100%\t' + stamp].join('\n'));
  assert.equal(account.credits.usedPercent, 28);
  assert.equal(account.credits.periodType, 'seven_day');
  assert.deepEqual(account.credits.productUsage, [{product:'Claude and GPT models · Five Hour Limit', usagePercent:0, resetsAt:stamp}]);
  assert.equal(parse('login required'), null);
});

test('未声明 steering 能力的 ACP 适配器不暴露 steer，避免中途消息触发未确认暂停', async () => {
  const f = await fixture();
  const adapter = new AcpAdapter({ profile: { ...f.profile, harnessId: 'pi' }, environment: { NO_STEERING: '1' } });
  try {
    const session = value(await adapter.open({ kind: 'create', cwd: f.root, permissionModeId: 'agent' }));
    assert.equal(session.steer, undefined);
  } finally { await adapter.close(); await f.close(); }
});

test('Codex v2 自定义权限档在普通和讨论目录中可读取，切换和恢复使用原始 ID', { timeout: 10000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'acp-v2-profiles-'));
  const peer = `
import { createInterface } from 'node:readline';
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const profile = 'permission-profile:' + '项目审核'.repeat(30);
const modes = [{ value: 'read-only', name: '只读' }, { value: profile, name: '审核' }];
const configOptions = currentValue => [{ configId: 'mode', category: 'mode', name: '权限', type: 'select', currentValue,
  options: process.env.DSH_DISCUSSION_READ_ONLY ? modes : modes.map((entry, i) => ({ groupId: 'g' + i, name: entry.name, options: [entry] })) }];
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') return send({ id, result: { protocolVersion: 2, info: { name: 'codex-peer', version: '2.17.0' }, capabilities: {}, authMethods: [] } });
  if (method === 'session/new') return send({ id, result: { sessionId: 'profiles', configOptions: configOptions('read-only'), availableCommands: [] } });
  if (method === 'session/resume') return send({ id, result: { configOptions: configOptions(profile), availableCommands: [] } });
  if (method === 'session/set_config_option' && params.configId === 'mode' && modes.some(entry => entry.value === params.value))
    return send({ id, result: { configOptions: configOptions(params.value) } });
  if (method === 'session/close') return send({ id, result: {} });
  send({ id, error: { code: -32602, message: '未知权限档' } });
});`;
  const adapter = new AcpAdapter({ profile: { harnessId: 'codex', protocolVersion: 2, spawn: env => ({ command: process.execPath, args: ['--input-type=module', '-e', peer], env }) }, environment: process.env });
  t.after(async () => { await adapter.close(); await rm(cwd, { recursive: true, force: true }); });
  const session = value(await adapter.open({ kind: 'create', cwd }));
  const modes = session.inspect().permissionModes;
  assert.equal(modes.defaultModeId, 'read-only');
  const id = modes.modes.find(mode => mode.label === '审核').id;
  assert.match(id, /^[A-Za-z0-9._~-]{1,128}$/);
  value(await session.execute({ type: 'permissionMode.select', permissionModeId: id }));
  assert.equal(session.initialState.effectivePermissionModeId, id);
  const nativeRef = session.initialState.nativeRef;
  await session.close();
  const resumed = value(await adapter.open({ kind: 'resume', cwd, nativeRef }));
  assert.equal(resumed.initialState.effectivePermissionModeId, id);
  value(await resumed.execute({ type: 'permissionMode.select', permissionModeId: 'read-only' }));
  assert.equal(resumed.initialState.effectivePermissionModeId, 'read-only');
  await resumed.close();
  const discussion = value(await adapter.open({ kind: 'create', cwd, discussion: true }));
  assert.equal(discussion.initialState.effectivePermissionModeId, 'read-only');
  assert.equal(discussion.inspect().permissionModes.modes[1].id, id);
});

for (const scenario of ['委派', '角色晚到', '父代理追问', '嵌套回信', '再次运行', '再次失败', '恢复多轮']) test('ACP v2 标准子代理 ' + scenario, { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'acp-v2-subagent-'));
  const peer = `
import { createInterface } from 'node:readline';
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const update = (sessionId, value) => send({ method: 'session/update', params: { sessionId, update: value } });
const scenario = ${JSON.stringify(scenario)};
const state = (state, stopReason) => update('root-v2', { sessionUpdate: 'subagent_update', sessionId: 'child-v2', state: { state, stopReason } });
const children = () => {
  update('root-v2', { sessionUpdate: 'subagent_update', sessionId: 'child-v2', title: 'explorer', description: scenario === '角色晚到' ? undefined : 'explorer', capabilities: {} });
  update('root-v2', { sessionUpdate: 'session_message', messageId: 'sm-1', senderSessionId: 'root-v2', recipientSessionId: 'child-v2', content: [{ type: 'text', text: 'Inspect protocol v2' }] });
  update('child-v2', { sessionUpdate: 'agent_message_chunk', messageId: 'ca-1', content: { type: 'text', text: 'checking' } });
  if (scenario === '角色晚到') update('root-v2', { sessionUpdate: 'subagent_update', sessionId: 'child-v2', description: 'explorer' });
  if (scenario === '父代理追问') update('root-v2', { sessionUpdate: 'session_message', messageId: 'sm-2', senderSessionId: 'root-v2', recipientSessionId: 'child-v2', content: [{ type: 'text', text: '进展如何？' }] });
  if (scenario === '嵌套回信') {
    update('child-v2', { sessionUpdate: 'subagent_update', sessionId: 'grand', capabilities: {} });
    update('child-v2', { sessionUpdate: 'session_message', messageId: 'sm-2', senderSessionId: 'child-v2', recipientSessionId: 'grand', content: [{ type: 'text', text: 'Check replay' }] });
    update('child-v2', { sessionUpdate: 'session_message', messageId: 'sm-3', senderSessionId: 'grand', recipientSessionId: 'child-v2', content: [{ type: 'text', text: '已检查' }] });
  }
  state('idle', 'end_turn');
  if (scenario.startsWith('再次')) state('running');
  if (scenario === '再次失败' || scenario === '恢复多轮') state('idle', 'error');
};
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') return send({ id, result: { protocolVersion: 2, info: { name: 'codex-peer', version: '2.17.0' }, capabilities: {}, authMethods: [] } });
  if (method === 'session/new') return send({ id, result: { sessionId: 'root-v2', configOptions: [], availableCommands: [] } });
  if (method === 'session/resume') { children(); return send({ id, result: { configOptions: [], availableCommands: [] } }); }
  if (method === 'session/close') return send({ id, result: {} });
  if (method !== 'session/prompt') return;
  const messageId = 'u-1';
  update('root-v2', { sessionUpdate: 'user_message_chunk', messageId, content: params.prompt[0] });
  send({ id, result: { messageId } });
  children();
  update('root-v2', { sessionUpdate: 'agent_message_chunk', messageId: 'a-1', content: { type: 'text', text: 'done' } });
  update('root-v2', { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
});`;
  const adapter = new AcpAdapter({ profile: { harnessId: 'codex', protocolVersion: 2, nativeSubagents: true, spawn: env => ({ command: process.execPath, args: ['--input-type=module', '-e', peer], env }) }, environment: process.env });
  try {
    let session = value(await adapter.open({ kind: 'create', cwd: root }));
    if (scenario === '恢复多轮') {
      const nativeRef = session.initialState.nativeRef;
      await session.close();
      session = value(await adapter.open({ kind: 'resume', cwd: root, nativeRef }));
      assert.equal(session.subagents()[0].status, 'failed');
      return;
    }
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-v2-sub', input: [{ type: 'text', text: 'delegate' }] }));
    const completed = events(await until(output, 'turn.completed'), 'item.completed').map(event => event.snapshot.item);
    assert.deepEqual(completed.map(item => item.text), ['done']);
    const [child, grand] = session.subagents();
    if (scenario === '嵌套回信') assert.equal(grand.task, 'Check replay');
    const status = scenario === '再次运行' ? 'running' : scenario === '再次失败' ? 'failed' : 'completed';
    assert.equal(child.finishedAt === null, status === 'running');
    assert.deepEqual(untimed([child]), [{
      id: 'child-v2', parentId: null, name: 'explorer', task: 'Inspect protocol v2', status,
      entries: [{ kind: 'message', text: 'checking' }],
    }]);
    await session.close();
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});
