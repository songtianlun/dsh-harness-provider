import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context, Service } from '@deepseek-ai/cordis';
import Typert from '@deepseek-ai/dsh-typert-registry';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import Agents from '@deepseek-ai/dsh-agent';
import Llm, { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import Sessions from './sessions.mjs';
import Projections from '@deepseek-ai/dsh-session-projection';
import Prompt from '@deepseek-ai/dsh-system-prompt';
import Loop from '@deepseek-ai/dsh-agent-loop';
import SessionQueryEngine from '@deepseek-ai/dsh-session-query';
import * as SubagentService from '@deepseek-ai/dsh-subagent';
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process';
import * as TeamService from '@deepseek-ai/dsh-agent-team';
import LocalAttachments from '@deepseek-ai/dsh-attachment-local';
import Tools from './tools.mjs';
import Persistence from './session-persistence.mjs';
import { HarnessOutputChannel } from '../dist/contracts.js';
import { HarnessService, inject } from '../dist/dsh.js';
import { defaultSettings } from '../dist/settings.js';

const plugin = module => module.default ?? { name: module.name, apply: module.apply, inject: module.inject, Config: module.Config };

class WorkingDirectory extends Service {
  constructor(ctx) { super(ctx, 'workingDirectory'); }
  dirs = new Map();
  get(session) { return this.dirs.get(session?.id) ?? session?.header.cwd ?? process.cwd(); }
  async ensure(agent) { return this.get(agent.session); }
  async set(agent, path) { if (path) this.dirs.set(agent.session.id, path); return this.get(agent.session); }
}
class SessionQuery extends SessionQueryEngine {
  searchSessions() { return Promise.reject(new Error('unused')); }
  searchEvents() { return Promise.reject(new Error('unused')); }
}

const adapter = harness => ({
  async inspect() {
    return {
      status: 'ready',
      catalog: {
        models: [{ ref: { id: 'm1' }, label: 'M1', defaultThinkingOptionId: 'low' }, { ref: { id: 'm2' }, label: 'M2', defaultThinkingOptionId: 'low' }],
        defaultModel: { id: 'm1' }, thinkingOptions: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }], defaultThinkingOptionId: 'low',
        configOptions: [{ id: 'fast', label: 'Fast', currentValue: false }],
      },
      permissionModes: { modes: ['agent', 'read-only'].map(id => ({ id, label: id })), defaultModeId: 'agent' },
    };
  },
  async open(input) {
    const nativeRef = input.nativeRef ?? { harnessId: harness, nativeSessionId: `native-${Math.random()}`, formatVersion: 1 };
    const channel = new HarnessOutputChannel();
    return { ok: true, value: {
      initialState: { effectivePermissionModeId: input.permissionModeId, nativeRef }, outputs: channel.outputs,
      async close() { channel.end(); },
      async execute(command) {
        if (command.type !== 'turn.start') return { ok: true, value: {} };
        queueMicrotask(() => {
          channel.emit({ kind: 'event', event: { type: 'item.completed', turnId: command.turnId, snapshot: { item: { type: 'agentMessage', itemId: 'a1', text: 'done' }, outcome: { status: 'succeeded' } } } });
          channel.emit({ kind: 'event', event: { type: 'turn.completed', turnId: command.turnId, outcome: { status: 'succeeded' } } });
        });
        return { ok: true, value: { turnId: command.turnId } };
      },
    } };
  },
  async close() {},
  async listSkills() { return []; },
});

const waitFor = async (check, what) => {
  for (let i = 0; i < 200; i++) { if (check()) return; await new Promise(r => setTimeout(r, 25)); }
  throw new Error(`timeout waiting for ${what}`);
};

test('an idle teammate the host unloaded still switches model, thinking and config but not permission or Harness; a worktree being closed refuses native turns', { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-team-idle-'));
  const ctx = new Context();
  const subagentIds = new Set();
  // Like the host's: subagent children, loaded or not, are refused by generic Session routing.
  class SessionController extends Service {
    constructor(ctx) { super(ctx, 'sessionController'); }
    async resolveAgent(id) {
      const agent = ctx.agents.get(id);
      if (agent?.session.header.origin === 'subagent' || (!agent && subagentIds.has(id))) {
        return { error: new RemoteError('session/agent-busy', `session "${id}" is owned by subagent routing`, {}) };
      }
      return agent ? { agent } : { error: new RemoteError('session/not-found', `session "${id}" not found`, {}) };
    }
    async prompt() {} async fork() {} async selectModel() {} updateQueue() {}
  }
  try {
    for (const host of [Llm, Sessions, Projections, Prompt, Tools]) await ctx.plugin(host);
    ctx.llm.listProviders = () => [{ id: 'fixture', name: 'Fixture' }];
    ctx.llm.listModels = async () => [{ id: 'm-a', name: 'Model A' }, { id: 'm-b', name: 'Model B' }];
    ctx.llm.resolveModelInfo = async (_provider, model) => ({ id: model, name: model });
    ctx.llm.isModelInCatalog = async (provider, model) => provider === 'fixture' && ['m-a', 'm-b'].includes(model);
    ctx.llm.registerAdapter(['fixture'], new (class extends LlmAdapter {
      async resolveModel(provider, model) { return { provider, id: model, name: model }; }
      async *stream() {}
    })());
    await ctx.plugin(Agents);
    await ctx.plugin(WorkingDirectory);
    await ctx.plugin(LocalAttachments, { dshHome: root });
    await ctx.plugin(Typert);
    await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' });
    await ctx.plugin(SessionQuery);
    await ctx.plugin(SessionController);
    ctx.provide('shell', { sandboxMode: 'workspace-write' });
    ctx.provide('approval', { config: { policy: 'ask' }, setPolicy: () => {} });
    ctx.provide('userQuestions', { async ask() { throw new Error('unused'); } });
    ctx.provide('fileUploads', {});
    ctx.provide('workspaceRegistry', { list: () => [] });
    await ctx.plugin({ inject, apply(scope) { new HarnessService(scope, join(root, 'bindings'), { codex: adapter('codex') }, () => defaultSettings()); } });
    // Native turns skip the model: the plugin's own pre-step runs first and decides.
    ctx.on('agent/pre-step', async (payload, next) => (await ctx.harness.bindings.read(payload.agent.id) ? next() : { kind: 'enter', messages: [] }));
    ctx.on('agent/created', ({ agent }) => { if (agent.session.header.origin === 'subagent') subagentIds.add(agent.id); });
    await ctx.plugin(Loop, { agents: [] });
    await ctx.plugin(plugin(SubagentService), { maxDepth: 2 });
    await ctx.plugin(plugin(SubagentSpawn), { providerName: 'spawn' });
    await ctx.plugin(plugin(TeamService));

    const { agent: lead } = await ctx.agents.create({ agentOptions: { provider: 'fixture', model: 'm-a' }, sessionId: 'lead', meta: { cwd: root } });
    await ctx.agentTeams.setEnabled(lead, true);
    const signal = () => AbortSignal.timeout(5000);

    // Through the host's dispatch, so its output schema check applies: a JSON value, not JSON text.
    const models = (await ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'models-1', name: 'harness_models', arguments: '{}' }], agent: lead, signal: signal() })).results[0].result;
    assert.ok(!models.isError, models.error?.message);
    assert.equal(typeof models.value, 'object');
    assert.ok(models.value.codex, JSON.stringify(models.value));
    const mate = await ctx.harness.spawnTeammate(lead, { harness: 'codex', task: 'hello', name: 'mate' }, signal());
    await waitFor(() => !ctx.agents.get(mate.sessionId), 'the idle teammate unloaded');
    const sessionId = mate.sessionId;
    await ctx.harness.selectModel({ sessionId, model: 'm2' });
    await ctx.harness.selectThinking({ sessionId, thinking: 'high' });
    await ctx.harness.selectConfig({ sessionId, configId: 'fast', value: true });
    const binding = await ctx.harness.bindings.read(sessionId);
    assert.equal(binding.model.id, 'm2');
    assert.equal(binding.thinking, 'high');
    // A teammate keeps the Harness and permission it was dispatched with: the page shows both locked, and the server refuses.
    await assert.rejects(ctx.harness.selectPermission({ sessionId, permission: 'read-only' }), /团队队友不能切换权限/);
    assert.equal((await ctx.harness.bindings.read(sessionId)).permission, binding.permission);
    assert.deepEqual(await ctx.harness.state({ sessionId }).then(state => [state.locked, state.subagent, state.harness]), [true, true, 'codex']);
    assert.deepEqual(await ctx.harness.state({ sessionId: 'lead' }).then(state => [state.locked, state.subagent]), [false, undefined]);
    await assert.rejects(ctx.harness.select({ sessionId, harness: 'dsh' }));
    assert.equal(binding.configs.fast, true);
    await ctx.harness.viewing({ sessionId });
    await ctx.harness.usage({ sessionId });
    assert.deepEqual(await ctx.harness.subagents({ sessionId }), []);
    // Only a subagent child's routing refusal is tolerated: an unknown session is still refused.
    await assert.rejects(ctx.harness.selectModel({ sessionId: 'missing', model: 'm2' }), /not found/);

    // The host's model menu would record a choice the Harness never sees.
    await assert.rejects(ctx.subagents.selectModelByUser({ childSessionId: sessionId, provider: 'fixture', model: 'm-b' }, signal()), /Harness 模型选择器/);
    const native = await ctx.harness.spawnTeammate(lead, { harness: 'dsh', task: 'hello native', name: 'native' }, signal());
    await waitFor(() => !ctx.agents.get(native.sessionId), 'the native teammate unloaded');
    assert.deepEqual(await ctx.harness.state({ sessionId: native.sessionId }).then(state => [state.locked, state.subagent, state.harness]), [true, true, 'dsh']);
    assert.deepEqual((await ctx.subagents.selectModelByUser({ childSessionId: native.sessionId, provider: 'fixture', model: 'm-b' }, signal())).selected, { provider: 'fixture', model: 'm-b' });

    // A native member in a worktree checkout (as one started by a worktree teammate is) has no binding for the runner to check.
    const checkout = join(ctx.harness.worktrees, 'w1', 'repo');
    await mkdir(checkout, { recursive: true });
    const { agent: member } = await ctx.agents.create({ agentOptions: { provider: 'fixture', model: 'm-a' }, sessionId: 'member', meta: { cwd: checkout } });
    const turn = async text => {
      const before = member.session.snapshotEvents().length;
      member.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }));
      await waitFor(() => member.session.snapshotEvents().slice(before).some(event => event.type === 'turn/end'), `the turn "${text}"`);
      await member.whenIdle();
      return JSON.stringify(member.session.snapshotEvents().slice(before));
    };
    assert.doesNotMatch(await turn('before'), /worktree/);
    ctx.harness.runner.closingWorktrees.add(join(ctx.harness.worktrees, 'w1'));
    assert.match(await turn('while merging'), /正在合并或删除/);
    ctx.harness.runner.closingWorktrees.clear();
    await rm(join(ctx.harness.worktrees, 'w1'), { recursive: true, force: true });
    assert.match(await turn('after removal'), /已合并或删除/);
  } finally {
    await ctx.fiber?.dispose?.();
    await rm(root, { recursive: true, force: true });
  }
});
