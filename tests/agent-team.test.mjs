import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Context, Service } from '@deepseek-ai/cordis';
import Typert from '@deepseek-ai/dsh-typert-registry';
import Agents from '@deepseek-ai/dsh-agent';
import Llm, { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import Sessions from './sessions.mjs';
import Projections from '@deepseek-ai/dsh-session-projection';
import Prompt from '@deepseek-ai/dsh-system-prompt';
import Tools from './tools.mjs';
import Loop from '@deepseek-ai/dsh-agent-loop';
import SessionQueryEngine from '@deepseek-ai/dsh-session-query';
import * as SubagentService from '@deepseek-ai/dsh-subagent';
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process';
import * as TeamService from '@deepseek-ai/dsh-agent-team';
import * as TeamTools from '@deepseek-ai/dsh-tool-agent-team';
import * as SubagentControl from '@deepseek-ai/dsh-tool-subagent-control';
import LocalAttachments from '@deepseek-ai/dsh-attachment-local';
import Persistence from './session-persistence.mjs';
import { HarnessOutputChannel } from '../dist/contracts.js';
import { HarnessService, inject } from '../dist/dsh.js';
import { defaultSettings } from '../dist/settings.js';

const exec = promisify(execFile);
const plugin = module => module.default ?? { name: module.name, apply: module.apply, inject: module.inject, Config: module.Config };
const textOf = input => input.filter(part => part.type === 'text').map(part => part.text).join('');

class WorkingDirectory extends Service {
  constructor(ctx) { super(ctx, 'workingDirectory'); }
  // Like the host's: a directory set for a session (the subagent manager sets each child's) wins over its header.
  dirs = new Map();
  get(session) { return this.dirs.get(session?.id) ?? session?.header.cwd ?? process.cwd(); }
  async ensure(agent) { return this.get(agent.session); }
  async set(agent, path) { if (path) this.dirs.set(agent.session.id, path); return this.get(agent.session); }
}
class SessionQuery extends SessionQueryEngine {
  searchSessions() { return Promise.reject(new Error('unused')); }
  searchEvents() { return Promise.reject(new Error('unused')); }
}

test('an external Harness Lead runs a Team of external and native teammates through the session CLI', { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-team-'));
  const ctx = new Context();
  const opens = [], turns = [], steers = [], presetSets = [], cancelled = new Set();
  const cli = async (env, value) => {
    const { stdout } = await exec(process.execPath, [resolve('dist/delegate-cli.mjs'), 'team', JSON.stringify(value)], { env: { ...process.env, ...env } });
    const result = JSON.parse(stdout);
    // Team tools answer with JSON values, not JSON text the CLI would encode a second time.
    assert.equal(typeof result, 'object', `double-encoded: ${stdout}`);
    return result;
  };
  const failure = (env, value) => cli(env, value).then(() => assert.fail('expected rejection'), error => JSON.parse(error.stdout).error);
  // What each external member does in its turn, keyed by the text that opens it.
  const scripts = [];
  let dispatchModels = {}, dispatchPermissions = {}, harnessConfigs = {};
  // Every subagent child the host has made; it unloads one once it settles idle.
  const subagentIds = new Set();
  // Like the host's question service: only a live ordinary Session asks.
  const questions = [];
  let answerWith = '暂不处理', beforeAnswer;
  const adapter = (harness, modes) => ({
    async inspect() { return { status: 'ready', catalog: { models: [{ ref: { id: 'm1' }, label: 'M1', defaultThinkingOptionId: 'low' }, { ref: { id: 'm2' }, label: 'M2', supportedThinkingOptionIds: ['high'], defaultThinkingOptionId: 'high' }],
      defaultModel: { id: 'm1' }, thinkingOptions: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }], defaultThinkingOptionId: 'low' },
      permissionModes: { modes: modes.map(id => ({ id, label: id })), defaultModeId: modes[0] } }; },
    async open(input) {
      const nativeRef = input.nativeRef ?? { harnessId: harness, nativeSessionId: `native-${opens.length}`, formatVersion: 1 };
      const open = { harness, input, env: input.environment, nativeRef, responses: [] };
      opens.push(open);
      const channel = new HarnessOutputChannel();
      open.channel = channel;
      return { ok: true, value: { initialState: { effectivePermissionModeId: input.permissionModeId, nativeRef }, outputs: channel.outputs, async close() { channel.end(); },
        // A message that arrives while a turn runs is steered into it, as Codex does.
        async steer(input) { steers.push({ open, text: textOf(input) }); return { ok: true, value: {} }; },
        async execute(command) {
          if (command.type === 'interaction.respond') open.responses.push(command);
          if (command.type === 'turn.cancel') cancelled.add(command.turnId);
          // The Harness withdrew this one just before the answer came.
          if (command.type === 'interaction.respond' && command.interactionId === 'i-late') return { ok: false, error: { code: 'invalidState', message: 'Interaction is no longer pending', retryable: false } };
          if (command.type !== 'turn.start') return { ok: true, value: {} };
          const text = textOf(command.input);
          turns.push({ open, text });
          void (async () => {
            const script = scripts.find(entry => text.includes(entry.when));
            const reply = script ? await script.run(open.env, text, open, command.turnId) : 'ok';
            channel.emit({ kind: 'event', event: { type: 'item.completed', turnId: command.turnId, snapshot: { item: { type: 'agentMessage', itemId: `a-${turns.length}`, text: reply }, outcome: { status: 'succeeded' } } } });
            channel.emit({ kind: 'event', event: { type: 'turn.completed', turnId: command.turnId, outcome: { status: 'succeeded' } } });
          })();
          return { ok: true, value: { turnId: command.turnId } };
        } } };
    }, async close() {}, async listSkills() { return []; },
  });
  class Commands extends Service {
    constructor(ctx) { super(ctx, 'sessionController'); }
    // Like the host's session controller: subagent children, loaded or not, belong to subagent routing.
    async resolveAgent(id) {
      const agent = ctx.agents.get(id);
      if (agent?.session.header.origin === 'subagent' || !agent && subagentIds.has(id)) return { error: Object.assign(new Error(`session "${id}" is owned by subagent routing`), { code: 'session/agent-busy' }) };
      return agent ? { agent } : { error: new Error('missing session') };
    }
    async rename(request) { return { title: request.title, seq: 1 }; }
    async prompt() {} async fork() {} async selectModel() {} updateQueue() {}
  }
  const waitFor = async (check, what) => {
    for (let i = 0; i < 200; i++) { const value = check(); if (value) return value; await new Promise(r => setTimeout(r, 25)); }
    assert.fail(`timed out waiting for ${what}: ${JSON.stringify(turns.map(turn => [turn.open.harness, turn.text.slice(0, 60)]))} steers=${JSON.stringify(steers.map(s => s.text.slice(0, 60)))}`);
  };
  try {
    for (const host of [Llm, Sessions, Projections, Prompt, Tools]) await ctx.plugin(host);
    await ctx.plugin(Agents);
    await ctx.plugin(WorkingDirectory);
    await ctx.plugin(LocalAttachments, { dshHome: root });
    await ctx.plugin(Typert);
    await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' });
    await ctx.plugin(SessionQuery);
    await ctx.plugin(Commands);
    ctx.provide('userQuestions', { async ask(request) {
      if (request.agent.session.header.origin === 'subagent') throw new Error('DELEGATED_CALLER');
      questions.push(request);
      const hook = beforeAnswer; beforeAnswer = undefined;
      if (hook) await hook(request);
      return { answers: [{ id: request.questions[0].id, selected: answerWith ? [answerWith] : [] }] };
    } }); ctx.provide('fileUploads', {}); ctx.provide('workspaceRegistry', { list: () => [] });
    ctx.provide('permissionPresets', { names: ['read-only', 'workspace-write'], current: () => 'read-only', resolve: name => ({ sandbox: name }), set: (session, name) => { presetSets.push([session.id, name]); if (name !== 'danger-full-access') session.append('approval/policy', { policy: 'ask' }); } });
    // With approval present the host pins each delegated child to never ask.
    ctx.provide('approval', { config: {} });
    await ctx.plugin({ inject, apply(scope) { new HarnessService(scope, join(root, 'bindings'), { codex: adapter('codex', ['read-only', 'agent', 'agent-full-access']),
      'claude-code': adapter('claude-code', ['default', 'plan', 'auto', 'bypassPermissions']), antigravity: adapter('antigravity', ['default', 'plan']), pi: adapter('pi', ['default', 'auto-read', 'ask']) }, () => ({ ...defaultSettings(), dispatchModels, dispatchPermissions, harnessConfigs })); } });
    // Native members never reach a model in this test.
    const nativeInputs = [];
    ctx.on('agent/pre-step', async (payload, next) => {
      if (await ctx.harness.bindings.read(payload.agent.id)) return next();
      nativeInputs.push({ id: payload.agent.id, text: JSON.stringify(payload.messages) });
      return { kind: 'enter', messages: [] };
    });
    ctx.on('agent/created', ({ agent }) => { if (agent.session.header.origin === 'subagent') subagentIds.add(agent.id); });
    await ctx.plugin(Loop, { agents: [] });
    // Depth 2: a worktree teammate starts a teammate of its own.
    await ctx.plugin(plugin(SubagentService), { maxDepth: 2 });
    await ctx.plugin(plugin(SubagentSpawn), { providerName: 'spawn' });
    await ctx.plugin(plugin(TeamService));
    await ctx.plugin(plugin(TeamTools));
    await ctx.plugin(plugin(SubagentControl), { interrupt: false });
    const { agent: lead } = await ctx.agents.create({ agentOptions: { provider: 'fixture', model: 'fixture' }, sessionId: 'lead', meta: { cwd: root } });
    const h = ctx.harness;
    await h.bindings.write({ version: 1, sessionId: 'lead', harness: 'codex', cwd: root, locked: true, permission: 'agent' });
    const leadEnv = await h.delegation.environment('lead');
    // Read-only teammates are no longer started, yet one an earlier version persisted still runs locked: `legacyReadOnly`
    // makes the next teammate binding such a one, as that version wrote it.
    let legacyReadOnly = false;
    const writeBinding = h.bindings.write.bind(h.bindings);
    h.bindings.write = async binding => {
      if (!legacyReadOnly || binding.sessionId === 'lead' || binding.delegation) return writeBinding(binding);
      legacyReadOnly = false;
      return writeBinding({ ...binding, permission: binding.harness === 'codex' ? 'read-only' : 'plan',
        delegation: { parentSessionId: 'lead', requestHash: `team:${binding.sessionId}`, reportBack: false, discussion: true } });
    };
    const legacyTeammate = args => { legacyReadOnly = true; return cli(leadEnv, { tool: 'harness_teammate', arguments: args }); };

    // Team mode off: no Team action, and nothing is created.
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'x' } }), /未开启/);
    assert.match(await failure(leadEnv, { tool: 'team_task_list' }), /未开启/);
    assert.match(await failure(leadEnv, { tool: 'subagent', arguments: {} }), /Invalid/);

    await ctx.agentTeams.setEnabled(lead, true);
    // Like the desktop host (0.2.2): step-admitted (conditional) tools, every Team tool among them, run only with the admitted set.
    const hostTools = ctx.tools, hostExecute = hostTools.execute, hostResolve = hostTools.resolve;
    const admitted = [];
    hostTools.resolve = async context => (admitted.push(context.modelSelection), { view: scope => ({ get: name => hostTools.get(name, scope), has: name => !!hostTools.get(name, scope) }), dispose() {} });
    hostTools.execute = function (input) {
      return String(input.calls[0]?.id).startsWith('harness-team-') && !input.toolSet
        ? Promise.reject(new Error(`unknown tool "${input.calls[0].name}"`)) : hostExecute.call(this, input);
    };
    const task = await cli(leadEnv, { tool: 'team_task_create', arguments: { subject: 'Fix parser', description: 'Make the parser accept trailing commas', write_scopes: ['src/parser.ts'] } });
    let coderOwner;
    scripts.push({ when: 'Fix the parser', run: async env => {
      const [listed] = (await cli(env, { tool: 'team_task_list' })).tasks;
      const claimed = await cli(env, { tool: 'team_task_update', arguments: { task_id: listed.id, expected_revision: listed.revision, action: 'claim' } });
      coderOwner = claimed.owner;
      await cli(env, { tool: 'team_task_update', arguments: { task_id: claimed.id, expected_revision: claimed.revision, action: 'complete' } });
      return 'parser fixed';
    } });
    const coder = await cli(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Fix the parser', name: 'coder' } });
    assert.equal(coder.harness, 'codex'); assert.equal(coder.name, 'coder');
    const binding = await h.bindings.read(coder.sessionId);
    assert.equal(binding.harness, 'codex'); assert.equal(binding.cwd, root);
    assert.equal(binding.permission, 'agent', "nothing set: Codex's initial default");

    // The teammate's own turn runs on Codex, sees the Team hint, and works the board under its own name.
    const coderTurn = await waitFor(() => turns.find(turn => turn.text.includes('Fix the parser')), 'the teammate turn');
    assert.match(coderTurn.text, /智能体团队协作已开启/);
    assert.match(coderTurn.open.input.instructions, /harness 可选 dsh（DSH 原生）或外部 Harness：/, 'DSH native is offered to an external member like any Harness');
    // The host refuses generic routing for subagent children; the composer still reads the teammate's own Harness.
    assert.equal((await h.state({ sessionId: coder.sessionId })).harness, 'codex');
    assert.ok(coderTurn.open.env.DSH_DELEGATE_TOKEN);
    assert.notEqual(coderTurn.open.env.DSH_DELEGATE_TOKEN, leadEnv.DSH_DELEGATE_TOKEN);
    // Its result wakes the Lead's own Codex turn.
    await waitFor(() => turns.find(turn => turn.open !== coderTurn.open && turn.text.includes('parser fixed')), 'the result delivered to the Lead');
    // Settled idle, the host unloads the teammate; its page still reads its Harness, and the next message restores it.
    await waitFor(() => !ctx.agents.get(coder.sessionId), 'the idle teammate unloaded');
    // Its process closed with it, and so did the credential that process held.
    assert.match(await failure(coderTurn.open.env, { tool: 'team_task_list' }), /Forbidden/);
    assert.equal((await h.state({ sessionId: coder.sessionId })).harness, 'codex');
    assert.equal(await h.quota({ sessionId: coder.sessionId }), null);
    assert.ok(Array.isArray(await h.workspaces({ sessionId: coder.sessionId })));
    assert.equal((await h.models({ sessionId: coder.sessionId })).defaultModel.id, 'm1');
    assert.equal((await h.harnesses({ sessionIds: [coder.sessionId] }))[coder.sessionId].delegated, false);
    const done = await cli(leadEnv, { tool: 'team_task_get', arguments: { task_id: task.id } });
    assert.equal(done.status, 'completed'); assert.equal(coderOwner, 'coder');
    assert.ok(admitted.length && admitted.every(selection => typeof selection.provider === 'string' && typeof selection.model === 'string'), 'admission reads a model selection');
    hostTools.execute = hostExecute; if (hostResolve) hostTools.resolve = hostResolve; else delete hostTools.resolve;
    const members = JSON.stringify(await cli(leadEnv, { tool: 'list_agents' }));
    assert.match(members, /coder/);

    // A message wakes the teammate for another turn, attributed to the sender.
    scripts.push({ when: 'add tests', run: async () => 'tests added' });
    await cli(leadEnv, { tool: 'send_message', arguments: { agent: 'coder', message: 'please add tests' } });
    const followup = await waitFor(() => turns.find(turn => turn.text.includes('please add tests')), 'the message turn');
    assert.match(followup.text, /sent a message/);
    assert.ok(followup.open === coderTurn.open || followup.open.input.kind === 'resume', 'the restored teammate continues its own Codex session');
    assert.equal(followup.open.nativeRef.nativeSessionId, coderTurn.open.nativeRef.nativeSessionId);

    // Mid-turn: the Lead starts a teammate and is still working when the result arrives; it is neither cancelled nor lost.
    let leadSaw;
    scripts.push({ when: 'Review the API', run: async () => 'api reviewed' });
    scripts.push({ when: 'Coordinate the review', run: async env => {
      await cli(env, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Review the API' } });
      for (let i = 0; i < 120 && !leadSaw; i++) { leadSaw = steers.find(steer => steer.open.env === env && steer.text.includes('api reviewed')); await new Promise(r => setTimeout(r, 25)); }
      return 'coordinated';
    } });
    await lead.whenIdle();
    lead.followup(createUserMessage({ content: [{ type: 'text', text: 'Coordinate the review' }], source: { kind: 'user' } }));
    await waitFor(() => turns.some(turn => turn.text.includes('Review the API')), 'the mid-turn teammate');
    await waitFor(() => leadSaw || turns.some(turn => turn.open.env === leadEnv && turn.text.includes('api reviewed')), 'the mid-turn result at the Lead');
    await lead.whenIdle();
    const reasons = lead.session.snapshotEvents().filter(event => event.type === 'turn/end').map(event => event.data.reason.kind);
    assert.ok(!reasons.some(kind => /cancel|abort/.test(kind)), `Lead turns ended: ${reasons}`);

    // The Lead's mode is not handed down: a teammate starts in its Harness's own config, else that Harness's initial default.
    const leadBinding = await h.bindings.read('lead');
    await h.bindings.write({ ...leadBinding, permission: 'read-only' });
    const planner = await cli(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'claude-code', task: 'Plan the migration' } });
    assert.equal((await h.bindings.read(planner.sessionId)).permission, 'auto');
    harnessConfigs = { 'claude-code': { permission: 'plan' } };
    const configured = await cli(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'claude-code', task: 'Plan the rollout' } });
    assert.equal((await h.bindings.read(configured.sessionId)).permission, 'plan');
    harnessConfigs = {};
    await h.bindings.write({ ...(await h.bindings.read('lead')), permission: 'agent' });

    // A DSH teammate starts under the preset of the DSH config when the dispatch setting names none.
    harnessConfigs = { dsh: { permission: 'workspace-write' } };
    const native = await cli(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'dsh', task: 'Review the diff' } });
    harnessConfigs = {};
    assert.equal(await h.bindings.read(native.sessionId), undefined);
    assert.equal((await h.state({ sessionId: native.sessionId })).harness, 'dsh');
    assert.equal(await h.bindings.read(native.sessionId), undefined, 'reading a native teammate never binds it');
    assert.deepEqual(presetSets.find(([id]) => id === native.sessionId), [native.sessionId, 'workspace-write']);
    const pinnedChild = ctx.agents.get(native.sessionId) ?? await waitFor(() => ctx.agents.get(native.sessionId), 'the native teammate');
    assert.deepEqual(pinnedChild.session.snapshotEvents().filter(event => event.type === 'approval/policy').at(-1)?.data, { policy: 'never', source: 'delegation' }, 'the preset keeps the host pin');
    // DSH native is dispatched like any Harness: the host's models and efforts, a picked or set model on the child the host creates,
    // its presets from Settings, and its own switch.
    const llm = ctx.llm, original = { listProviders: llm.listProviders, listModels: llm.listModels, resolveModelInfo: llm.resolveModelInfo };
    llm.listProviders = () => [{ id: 'fixture', name: 'Fixture' }];
    llm.listModels = async () => [{ id: 'big', name: 'Big' }, { id: 'small', name: 'Small' }];
    const reasoning = model => model === 'big' ? { reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } } : {};
    llm.resolveModelInfo = async (_provider, model) => reasoning(model);
    // The host checks a child's provider has an adapter; native members never reach a model here.
    const unregister = llm.registerAdapter(['fixture'], new (class extends LlmAdapter { async resolveModel(provider, model) { return { provider, id: model, name: model, ...reasoning(model) }; } async *stream() {} })());
    const nativeChild = async args => {
      const { sessionId } = await cli(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'dsh', task: 'Check the native start', ...args } });
      const child = await waitFor(() => ctx.agents.get(sessionId), 'the native teammate');
      const model = child.model.current();
      return [sessionId, model && [model.provider, model.model, model.reasoningEffort]];
    };
    const view = await h.dispatchModels({ harness: 'dsh' });
    assert.deepEqual(view.models.map(model => [model.id, model.thinkingOptionIds]), [['fixture/big', ['low', 'high']], ['fixture/small', []]]);
    assert.deepEqual(view.permissionModes.map(mode => mode.id), ['read-only', 'workspace-write']);
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'dsh', task: 'x', model: 'm' } }), /没有模型 m/);
    assert.deepEqual((await nativeChild({ model: 'fixture/big', thinking: 'high' }))[1], ['fixture', 'big', 'high']);
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'dsh', task: 'x', model: 'fixture/small', thinking: 'high' } }), /没有推理强度 high/);
    dispatchModels = { dsh: { model: 'fixture/big', thinking: 'high' } };
    assert.deepEqual((await nativeChild({}))[1], ['fixture', 'big', 'high']);
    assert.deepEqual((await nativeChild({ model: 'fixture/small' }))[1].slice(0, 2), ['fixture', 'small'], 'a pick overrides the setting, dropping a level the model lacks');
    // Unset in the dispatch setting: the DSH config's; a dispatch model takes none of the config's thinking with it.
    dispatchModels = {}; harnessConfigs = { dsh: { model: 'fixture/big', thinking: 'high' } };
    assert.deepEqual((await nativeChild({}))[1], ['fixture', 'big', 'high']);
    dispatchModels = { dsh: { model: 'fixture/small' } };
    assert.deepEqual((await nativeChild({}))[1], ['fixture', 'small', undefined]);
    dispatchModels = {}; harnessConfigs = { dsh: { permission: 'workspace-write' } }; dispatchPermissions = { dsh: 'read-only' };
    const [presetChild] = await nativeChild({});
    assert.deepEqual(presetSets.find(([id]) => id === presetChild), [presetChild, 'read-only'], 'the dispatch preset wins over the DSH config');
    harnessConfigs = {};
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'dsh', task: 'x', readOnly: true } }), /readOnly 已取消/);
    dispatchPermissions = { dsh: 'gone' };
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'dsh', task: 'x' } }), /指定的队友权限 gone 已不可用/);
    dispatchPermissions = {}; dispatchModels = { dsh: { disabled: true } };
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'dsh', task: 'x' } }), /已在设置中关闭派发/);
    assert.equal((await h.delegationModels('lead')).dsh, undefined);
    dispatchModels = {};
    assert.deepEqual((await h.delegationModels('lead')).dsh.models[0], { id: 'fixture/big', label: 'Big', thinking: ['low', 'high'] });
    Object.assign(llm, original); (unregister.dispose ?? unregister)();
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'opencode', task: 'x' } }), /must be one of/);
    // A start the host refuses leaves no binding behind for a child that never existed.
    const removed = [], remove = h.bindings.remove.bind(h.bindings);
    h.bindings.remove = async id => { removed.push(id); return remove(id); };
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'x', name: 'coder' } }), /coder/);
    assert.equal(removed.length, 1); assert.equal(await h.bindings.read(removed[0]), undefined); assert.equal(ctx.agents.get(removed[0]), undefined);

    // A native Lead reaches the same teammates through its own tool, and the result lands in its session.
    const { agent: nativeLead } = await ctx.agents.create({ agentOptions: { provider: 'fixture', model: 'fixture' }, sessionId: 'native-lead', meta: { cwd: root } });
    // Hosts with step-time conditions offer the tool to a native model only while Team mode is on.
    const offered = async () => { const set = await ctx.tools.resolve({ agent: nativeLead, modelSelection: { provider: 'fixture', model: 'fixture' }, signal: AbortSignal.timeout(5000) }); try { return set.view(nativeLead).has('harness_teammate'); } finally { set.dispose(); } };
    if (ctx.tools.resolve) assert.equal(await offered(), false);
    await ctx.agentTeams.setEnabled(nativeLead, true);
    if (ctx.tools.resolve) assert.equal(await offered(), true);
    assert.ok(ctx.tools.get('harness_teammate', nativeLead));
    const nativeTeammate = async () => (await ctx.tools.get('harness_teammate', nativeLead).execute({ harness: 'dsh', task: 'Help the native Lead' }, { agent: nativeLead, signal: AbortSignal.timeout(5000) })).sessionId;
    const unsetChild = await nativeTeammate();
    assert.equal(presetSets.find(([id]) => id === unsetChild), undefined, 'unset under a native Lead leaves the host to hand its policy down');
    dispatchPermissions = { dsh: 'read-only' };
    const setChild = await nativeTeammate();
    await waitFor(() => presetSets.find(([id]) => id === setChild), 'the preset applied');
    assert.deepEqual(presetSets.find(([id]) => id === setChild), [setChild, 'read-only']);
    dispatchPermissions = {};
    scripts.push({ when: 'Write the docs', run: async () => 'docs written' });
    const writer = await ctx.tools.get('harness_teammate', nativeLead).execute({ harness: 'codex', task: 'Write the docs' }, { agent: nativeLead, signal: AbortSignal.timeout(5000) });
    assert.equal((await h.bindings.read(writer.sessionId)).harness, 'codex');
    await waitFor(() => turns.some(turn => turn.text.includes('Write the docs')), 'the writer turn');
    await waitFor(() => nativeInputs.some(input => input.id === 'native-lead' && input.text.includes('docs written')), 'the result in the native Lead');

    // A persisted read-only teammate: the discussion lock, no session CLI and no Team hint; its result still comes back on its own.
    scripts.push({ when: 'Review the schema', run: async () => 'schema reviewed' });
    const reviewer = await legacyTeammate({ harness: 'claude-code', task: 'Review the schema' });
    const reviewerBinding = await h.bindings.read(reviewer.sessionId);
    assert.equal(reviewerBinding.permission, 'plan'); assert.equal(reviewerBinding.delegation.discussion, true);
    assert.equal(reviewerBinding.delegation.parentSessionId, 'lead'); assert.equal(reviewerBinding.delegation.reportBack, false);
    const reviewTurn = await waitFor(() => turns.find(turn => turn.text.includes('Review the schema')), 'the read-only turn');
    assert.equal(reviewTurn.open.input.discussion, true); assert.ok(!reviewTurn.open.env, 'a read-only teammate gets no session CLI');
    assert.doesNotMatch(reviewTurn.text, /智能体团队协作已开启/);
    const atLead = entry => entry.open !== reviewTurn.open && entry.text.includes('schema reviewed');
    await waitFor(() => turns.some(atLead) || steers.some(atLead), 'the read-only result at the Lead');
    assert.equal((await h.harnesses({ sessionIds: [reviewer.sessionId] }))[reviewer.sessionId].delegated, false, 'a teammate is not marked as a delegation');
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'x', readOnly: true } }), /readOnly 已取消/);
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'dsh', task: 'x', worktree: true } }), /仅支持外部 Harness/);

    // The host takes no question from a teammate, so a member's permission request is asked in the Lead and answered back.
    const approval = (turnId, id) => ({ kind: 'interaction', interaction: { type: 'approval', interactionId: id, turnId, title: 'Run git show', ...(id === 'i-writer' ? { action: 'execute' } : {}), subject: { type: 'nativeAction' },
      actions: [{ id: 'once', label: 'Allow', effect: 'allowOnce' }, { id: 'session', label: 'Allow for session', effect: 'allowForSession' }, { id: 'deny', label: 'Deny', effect: 'denyOnce' }] } });
    const requesting = (id) => async (_env, _text, open, turnId) => {
      open.channel.emit(approval(turnId, id));
      for (let i = 0; i < 200 && !open.responses.length; i++) await new Promise(r => setTimeout(r, 25));
      return `answered ${open.responses[0]?.response.actionId}`;
    };
    answerWith = 'Allow';
    const askedAbout = id => questions.find(entry => entry.questions[0].detail === 'Run git show' && entry.questions[0].question.includes(id));
    scripts.push({ when: 'Inspect the history', run: requesting('i-writer') });
    await cli(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Inspect the history', name: 'historian' } });
    await waitFor(() => turns.some(turn => turn.text.includes('answered once')) || steers.some(steer => steer.text.includes('answered once')), 'the approved request at the Lead');
    const writerAsk = askedAbout('historian');
    // The Lead sees who asks, on which Harness, and what for; the Harness's own wording is the detail.
    assert.equal(writerAsk.agent.id, 'lead'); assert.equal(writerAsk.questions[0].question, '队友 historian（Codex）请求运行命令');
    assert.deepEqual(writerAsk.questions[0].options.map(option => option.label), ['Allow', 'Allow for session', 'Deny']);
    // A read-only teammate may be let through once at a time, never for the rest of its session; Antigravity can serve as one again.
    scripts.push({ when: 'Audit the history', run: requesting('i-reader') });
    const auditor = await legacyTeammate({ harness: 'antigravity', task: 'Audit the history', name: 'auditor' });
    assert.equal((await h.bindings.read(auditor.sessionId)).permission, 'plan');
    await waitFor(() => askedAbout('auditor'), 'the read-only request at the Lead');
    assert.deepEqual(askedAbout('auditor').questions[0].options.map(option => option.label), ['Allow', 'Deny']);
    assert.equal(askedAbout('auditor').questions[0].question, '队友 auditor（Antigravity）请求授权', 'an approval naming no kind still says who asks');
    await waitFor(() => opens.find(o => o.harness === 'antigravity')?.responses.length, 'the read-only answer');
    assert.equal(opens.find(o => o.harness === 'antigravity').responses[0].response.actionId, 'once');
    // Pi offers no read-only mode to an ordinary session, yet a persisted read-only Pi teammate runs locked in one.
    const surveyor = await legacyTeammate({ harness: 'pi', task: 'Survey the history', name: 'surveyor' });
    const surveyorBinding = await h.bindings.read(surveyor.sessionId);
    assert.equal(surveyorBinding.permission, 'plan'); assert.equal(surveyorBinding.delegation.discussion, true);
    const surveyed = await waitFor(() => opens.find(o => o.harness === 'pi' && turns.some(turn => turn.open === o && turn.text.includes('Survey the history'))), 'the read-only Pi turn');
    assert.equal(surveyed.input.permissionModeId, 'plan'); assert.equal(surveyed.input.discussion, true);
    // An approval in the asker's own session names its Harness the same way.
    scripts.push({ when: 'Check the release', run: requesting('i-own') });
    await lead.whenIdle();
    lead.followup(createUserMessage({ content: [{ type: 'text', text: 'Check the release' }], source: { kind: 'user' } }));
    const own = await waitFor(() => questions.find(entry => entry.agent.id === 'lead' && entry.questions[0].detail === 'Run git show' && !entry.questions[0].question.includes('队友')), "the Lead's own approval");
    assert.equal(own.questions[0].question, 'Codex 请求授权');
    await lead.whenIdle();
    // Two actions sharing a label stay apart: picking the second, a deny, never answers with the first.
    scripts.push({ when: 'Tag the release', run: async (_env, _text, open, turnId) => {
      open.channel.emit({ kind: 'interaction', interaction: { type: 'approval', interactionId: 'i-twin', turnId, title: 'Tag it', subject: { type: 'nativeAction' },
        actions: [{ id: 'yes', label: 'Proceed', effect: 'allowOnce' }, { id: 'no', label: 'Proceed', effect: 'denyOnce' }] } });
      for (let i = 0; i < 200 && !open.responses.some(r => r.interactionId === 'i-twin'); i++) await new Promise(r => setTimeout(r, 25));
      return 'twin answered';
    } });
    answerWith = 'Proceed（2）';
    lead.followup(createUserMessage({ content: [{ type: 'text', text: 'Tag the release' }], source: { kind: 'user' } }));
    const twin = await waitFor(() => questions.find(entry => entry.questions[0].detail === 'Tag it'), 'the twin approval');
    assert.deepEqual(twin.questions[0].options.map(option => option.label), ['Proceed', 'Proceed（2）']);
    const twinAnswer = await waitFor(() => opens.flatMap(o => o.responses).find(r => r.interactionId === 'i-twin'), 'the twin answer');
    assert.equal(twinAnswer.response.actionId, 'no');
    await lead.whenIdle();
    // A request the Harness withdraws takes its popup with it while the turn goes on.
    let withdrawnSeen = false;
    scripts.push({ when: 'Ship the release', run: async (_env, _text, open, turnId) => {
      open.channel.emit({ kind: 'interaction', interaction: { type: 'approval', interactionId: 'i-gone', turnId, title: 'Push it', subject: { type: 'nativeAction' },
        actions: [{ id: 'yes', label: 'Allow', effect: 'allowOnce' }, { id: 'no', label: 'Deny', effect: 'denyOnce' }] } });
      await waitFor(() => questions.some(entry => entry.questions[0].detail === 'Push it'), 'the popup shown');
      open.channel.emit({ kind: 'event', event: { type: 'interaction.closed', interactionId: 'i-gone', turnId, reason: 'cancelled' } });
      await waitFor(() => withdrawnSeen, 'the popup withdrawn mid-turn');
      return 'shipped';
    } });
    beforeAnswer = async request => {
      await waitFor(() => request.signal?.aborted, 'the popup withdrawn');
      withdrawnSeen = true;
      throw request.signal.reason;
    };
    const shippedAt = lead.session.snapshotEvents().length;
    lead.followup(createUserMessage({ content: [{ type: 'text', text: 'Ship the release' }], source: { kind: 'user' } }));
    await waitFor(() => lead.session.snapshotEvents().slice(shippedAt).some(event => event.type === 'turn/end'), 'the shipped turn');
    await lead.whenIdle();
    const shippedEnds = lead.session.snapshotEvents().slice(shippedAt).filter(event => event.type === 'turn/end').map(event => event.data.reason.kind);
    assert.ok(!shippedEnds.some(kind => /cancel|abort|error|fail/.test(kind)), `the turn goes on: ${shippedEnds}`);
    assert.ok(!opens.flatMap(o => o.responses).some(r => r.interactionId === 'i-gone'), 'nothing answers a withdrawn request');
    // An answer that arrives just after the Harness withdrew its request fails nothing either.
    scripts.push({ when: 'Close the release', run: async (_env, _text, open, turnId) => {
      open.channel.emit({ kind: 'interaction', interaction: { type: 'approval', interactionId: 'i-late', turnId, title: 'Close it', subject: { type: 'nativeAction' },
        actions: [{ id: 'yes', label: 'Allow', effect: 'allowOnce' }, { id: 'no', label: 'Deny', effect: 'denyOnce' }] } });
      await waitFor(() => open.responses.some(r => r.interactionId === 'i-late'), 'the late answer');
      await new Promise(r => setTimeout(r, 100));
      return 'closed';
    } });
    answerWith = 'Allow';
    const closedAt = lead.session.snapshotEvents().length;
    lead.followup(createUserMessage({ content: [{ type: 'text', text: 'Close the release' }], source: { kind: 'user' } }));
    await waitFor(() => lead.session.snapshotEvents().slice(closedAt).some(event => event.type === 'turn/end'), 'the closed turn');
    await lead.whenIdle();
    const closedEnds = lead.session.snapshotEvents().slice(closedAt).filter(event => event.type === 'turn/end').map(event => event.data.reason.kind);
    assert.ok(!closedEnds.some(kind => /cancel|abort|error|fail/.test(kind)), `a late answer cancels nothing: ${closedEnds}`);
    answerWith = '暂不处理';

    // A worktree teammate edits its own checkout; the merge question goes to the Team's Lead, and a merge lands in the repository.
    const repo = join(root, 'repo');
    await mkdir(repo);
    for (const args of [['init', '-q'], ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']]) await exec('git', ['-C', repo, ...args]);
    const { agent: repoLead } = await ctx.agents.create({ agentOptions: { provider: 'fixture', model: 'fixture' }, sessionId: 'repo-lead', meta: { cwd: repo } });
    await h.bindings.write({ version: 1, sessionId: 'repo-lead', harness: 'codex', cwd: repo, locked: true, permission: 'agent' });
    await ctx.agentTeams.setEnabled(repoLead, true);
    const repoEnv = await h.delegation.environment('repo-lead');
    await writeFile(join(repo, '.gitignore'), '*.log\n');
    scripts.push({ when: 'Add the feature', run: async (_env, _text, open) => { await writeFile(join(open.input.cwd, 'feature.txt'), 'done\n'); await writeFile(join(open.input.cwd, 'build.log'), 'x\n'); return 'feature added'; } });
    answerWith = '合并并删除 worktree';
    scripts.push({ when: 'keep going', run: async () => { await new Promise(r => setTimeout(r, 400)); return 'kept going'; } });
    // The first answer comes after the Lead has already set the builder to work again: nothing is merged mid-turn.
    beforeAnswer = async () => {
      await cli(repoEnv, { tool: 'send_message', arguments: { agent: 'builder', message: 'keep going' } });
      await waitFor(() => turns.some(turn => turn.text.includes('keep going')), 'the builder busy again');
    };
    const builder = await cli(repoEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Add the feature', worktree: true, name: 'builder' } });
    const builderBinding = await h.bindings.read(builder.sessionId);
    assert.notEqual(builderBinding.cwd, repo); assert.equal(builderBinding.delegation.worktree.repo, await exec('git', ['-C', repo, 'rev-parse', '--show-toplevel']).then(r => r.stdout.trim()));
    assert.equal(builderBinding.delegation.parentSessionId, 'repo-lead');
    const asked = () => questions.filter(entry => entry.questions[0].question.includes('builder'));
    const question = await waitFor(() => asked()[0], 'the merge question at the Lead');
    await waitFor(() => turns.some(turn => turn.text.includes('keep going')), 'the builder second turn');
    assert.equal(await readFile(join(repo, 'feature.txt'), 'utf8').catch(() => ''), '', 'nothing merged while the builder works');
    assert.ok(!(await h.bindings.read(builder.sessionId)).delegation.worktree.removed);
    // After that turn it is asked again, and this answer merges.
    await waitFor(() => asked().length >= 2, 'the merge question after the second turn');
    assert.equal(question.agent.id, repoLead.id);
    assert.match(question.questions[0].detail, /被 git 忽略的新文件不会合并[\s\S]*- build\.log/, 'ignored new files are named before they are deleted');
    for (let i = 0; i < 200 && !(await h.bindings.read(builder.sessionId)).delegation.worktree.removed; i++) await new Promise(r => setTimeout(r, 25));
    assert.equal(await readFile(join(repo, 'feature.txt'), 'utf8').catch(() => ''), 'done\n');
    assert.equal((await h.bindings.read(builder.sessionId)).delegation.worktree.removed, true);
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'dsh', task: 'x', worktree: true } }), /仅支持外部 Harness/);

    // A worktree teammate stays in its checkout: it cannot move its working directory, and a teammate it starts works there too.
    answerWith = '暂不处理';
    let moved, helperCwd, nested;
    scripts.push({ when: 'Design the module', run: async env => {
      moved = await exec(process.execPath, [resolve('dist/delegate-cli.mjs'), 'directory', JSON.stringify({ path: repo })], { env: { ...process.env, ...env } })
        .then(() => 'moved', error => JSON.parse(error.stdout).error);
      nested = await cli(env, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'x', worktree: true } }).then(() => 'started', error => JSON.parse(error.stdout).error);
      await cli(env, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Draft the helper', name: 'helper' } });
      return 'designed';
    } });
    scripts.push({ when: 'Draft the helper', run: async (_env, _text, open) => { helperCwd = open.input.cwd; return 'drafted'; } });
    const architect = await cli(repoEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Design the module', worktree: true, name: 'architect' } });
    await waitFor(() => helperCwd, 'the helper turn');
    assert.match(moved, /独立 worktree 会话不能切换工作目录/);
    assert.match(nested, /不能再派出独立 worktree 队友/);
    assert.equal(helperCwd, (await h.bindings.read(architect.sessionId)).cwd, 'the helper works in the checkout, not the source repository');

    // While its checkout is being merged or removed, no turn starts that would write to it: the teammate's, or one it started there.
    const checkout = (await h.bindings.read(architect.sessionId)).delegation.worktree.path;
    h.runner.closingWorktrees.add(checkout);
    const refusedAt = turns.length;
    await cli(repoEnv, { tool: 'send_message', arguments: { agent: 'architect', message: 'Rename the module' } });
    const architectAgent = await waitFor(() => ctx.agents.get(architect.sessionId), 'the architect restored');
    await waitFor(() => architectAgent.session.snapshotEvents().some(event => event.type === 'turn/end' && JSON.stringify(event.data).includes('正在合并或删除')), 'the refused turn');
    assert.ok(!turns.slice(refusedAt).some(turn => turn.text.includes('Rename the module')), 'nothing reaches the Harness');
    h.runner.closingWorktrees.delete(checkout);

    // A teammate still writing in a worktree teammate's checkout holds its merge back, though the owner itself is idle.
    let release; const held = new Promise(r => { release = r; });
    scripts.push({ when: 'Plan the docs', run: async (env, _text, open) => {
      await cli(env, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Write the slow docs', name: 'scribe' } });
      await waitFor(() => readFile(join(open.input.cwd, 'docs.txt'), 'utf8').catch(() => ''), 'the scribe writing');
      return 'planned';
    } });
    scripts.push({ when: 'Write the slow docs', run: async (_env, _text, open) => { await writeFile(join(open.input.cwd, 'docs.txt'), 'docs\n'); await held; return 'docs written'; } });
    answerWith = '合并并删除 worktree';
    const editor = await cli(repoEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Plan the docs', worktree: true, name: 'editor' } });
    const editorAgent = await waitFor(() => ctx.agents.get(editor.sessionId), 'the editor');
    await waitFor(() => editorAgent.session.snapshotEvents().some(event => event.type === 'turn/end'), 'the editor turn');
    await h.bindings.serial(`worktree:${editor.sessionId}`, async () => {});
    const editorCheckout = (await h.bindings.read(editor.sessionId)).delegation.worktree;
    assert.ok(!questions.some(entry => entry.questions[0].detail?.includes(editorCheckout.path)), 'no merge question while the scribe writes');
    assert.ok(!(await h.bindings.read(editor.sessionId)).delegation.worktree.removed, 'the checkout is kept while the scribe writes');
    assert.equal(await readFile(join(repo, 'docs.txt'), 'utf8').catch(() => ''), '', 'nothing merged while the scribe writes');
    // Once the scribe is done, the editor's next turn asks as usual.
    answerWith = '暂不处理';
    release();
    scripts.push({ when: 'Wrap up the docs', run: async () => 'wrapped' });
    await cli(repoEnv, { tool: 'send_message', arguments: { agent: 'editor', message: 'Wrap up the docs' } });
    await waitFor(() => questions.some(entry => entry.questions[0].detail?.includes(editorCheckout.path)), 'the merge question once the scribe is done');

    // An answer is for the changes it was shown: a turn that ended before it came asks again instead of being discarded with them.
    let reviser;
    scripts.push({ when: 'Write v1', run: async (_env, _text, open) => { await writeFile(join(open.input.cwd, 'notes.txt'), 'v1\n'); return 'v1'; } });
    scripts.push({ when: 'Write v2', run: async (_env, _text, open) => { await writeFile(join(open.input.cwd, 'notes.txt'), 'v2\n'); return 'v2'; } });
    answerWith = '放弃改动并删除 worktree';
    beforeAnswer = async () => {
      const ends = () => ctx.agents.get(reviser.sessionId)?.session.snapshotEvents().filter(event => event.type === 'turn/end').length ?? 0;
      const before = ends();
      await cli(repoEnv, { tool: 'send_message', arguments: { agent: 'reviser', message: 'Write v2' } });
      await waitFor(() => ends() > before, 'the second revision');
      await waitFor(() => { const member = ctx.agents.get(reviser.sessionId); return !member || member.status !== 'running' && !member.inbox.nextTurn.length && !member.inbox.nextStep.length; }, 'the reviser idle');
    };
    reviser = await cli(repoEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Write v1', worktree: true, name: 'reviser' } });
    await waitFor(() => questions.filter(entry => entry.questions[0].question.includes('reviser')).length >= 2, 'the question asked again for the newer changes');
    await waitFor(() => repoLead.session.snapshotEvents().some(event => JSON.stringify(event.data ?? '').includes('询问后又有改动')), 'the stale answer noticed');
    answerWith = '暂不处理';

    // Spawning an external teammate in a git repo without specifying `worktree` asks via a Lead card (with session-level remember options).
    const beforeCard = questions.length;
    answerWith = '共用当前目录';
    const cardShared = await cli(repoEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Inspect shared dir', name: 'card-shared' } });
    assert.equal(questions.length, beforeCard + 1, 'card asked when worktree is omitted');
    assert.match(questions.at(-1).questions[0].question, /card-shared.*是否使用独立 worktree/);
    assert.equal((await h.bindings.read(cardShared.sessionId)).delegation?.worktree, undefined, 'shared choice skips worktree');
    // Choosing a one-off option asks again next time; selecting isolated creates a worktree.
    answerWith = '使用独立 worktree';
    const cardIso = await cli(repoEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Edit in isolation', name: 'card-iso' } });
    assert.equal(questions.length, beforeCard + 2, 'one-off choice asks again');
    assert.ok((await h.bindings.read(cardIso.sessionId)).delegation?.worktree, 'isolated choice creates a worktree');
    // Cancelling the card aborts the spawn without writing a binding.
    answerWith = '';
    assert.match(await failure(repoEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Cancelled task', name: 'card-cancel' } }), /已取消派出队友/);
    // DSH native teammates never prompt for worktree.
    const beforeNativeCard = questions.length;
    await cli(repoEnv, { tool: 'harness_teammate', arguments: { harness: 'dsh', task: 'Native review', name: 'card-native' } });
    assert.equal(questions.length, beforeNativeCard, 'DSH native teammate skips worktree card');
    // Remembering "shared for this session" skips future cards on the same Lead.
    answerWith = '本会话均共用目录';
    const cardMemShared1 = await cli(repoEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Remember shared 1', name: 'card-mem-s1' } });
    assert.equal((await h.bindings.read(cardMemShared1.sessionId)).delegation?.worktree, undefined);
    const afterMemShared = questions.length;
    const cardMemShared2 = await cli(repoEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Remember shared 2', name: 'card-mem-s2' } });
    assert.equal(questions.length, afterMemShared, 'remembered shared skips subsequent cards');
    assert.equal((await h.bindings.read(cardMemShared2.sessionId)).delegation?.worktree, undefined);
    // Remembering "worktree for this session" on another Lead creates worktrees without prompting again.
    const { agent: repoLead2 } = await ctx.agents.create({ agentOptions: { provider: 'fixture', model: 'fixture' }, sessionId: 'repo-lead-2', meta: { cwd: repo } });
    await h.bindings.write({ version: 1, sessionId: 'repo-lead-2', harness: 'codex', cwd: repo, locked: true, permission: 'agent' });
    ctx.agentTeams.setEnabled(repoLead2, true);
    const repoEnv2 = await h.delegation.environment('repo-lead-2');
    answerWith = '本会话均用独立 worktree';
    const cardMemIso1 = await cli(repoEnv2, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Remember iso 1', name: 'card-mem-w1' } });
    assert.ok((await h.bindings.read(cardMemIso1.sessionId)).delegation?.worktree);
    const afterMemIso = questions.length;
    const cardMemIso2 = await cli(repoEnv2, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Remember iso 2', name: 'card-mem-w2' } });
    assert.equal(questions.length, afterMemIso, 'remembered worktree skips subsequent cards');
    assert.ok((await h.bindings.read(cardMemIso2.sessionId)).delegation?.worktree);
    answerWith = '暂不处理';

    // Dispatch models: an unset Harness starts on its own config (no last pick); a set one starts on its setting, which an explicit
    // pick overrides half by half; a missing or no longer offered model falls to the Harness default.
    const started = async (args, label) => {
      const { sessionId } = await cli(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: label, ...args } });
      const binding = await h.bindings.read(sessionId);
      return [binding.model?.id, binding.thinking];
    };
    await h.bindings.writeDefaults({ codex: { model: { id: 'm2' }, thinking: 'high' } });
    assert.deepEqual(await started({}, 'Ignore the last pick'), [undefined, 'low'], 'a last pick an earlier version remembered is no longer read');
    harnessConfigs = { codex: { model: 'm2', thinking: 'high' } };
    assert.deepEqual(await started({}, 'Use the Harness config'), ['m2', 'high']);
    dispatchModels = { codex: { thinking: 'low' } };
    assert.deepEqual(await started({}, 'Mix the setting and config'), ['m2', 'high'], 'the config model, and a dispatch thinking it lacks gives way to its default');
    harnessConfigs = {};
    dispatchModels = { codex: { model: 'm1', thinking: 'low' } };
    assert.deepEqual(await started({}, 'Use the setting'), ['m1', 'low']);
    assert.deepEqual(await started({ model: 'm2' }, 'Pick a model'), ['m2', 'high'], 'a thinking level the picked model lacks gives way to its default');
    dispatchModels = { codex: {} };
    assert.deepEqual(await started({}, 'Use the Harness default'), [undefined, 'low']);
    dispatchModels = { codex: { model: 'gone' } };
    assert.deepEqual(await started({}, 'Use a removed model'), [undefined, 'low']);
    // The Settings pick shows the Harness's own default.
    dispatchModels = { codex: { model: 'm2' } };
    assert.equal((await h.dispatchModels({ harness: 'codex' })).defaultModel.id, 'm1');
    // A Harness switched off in Settings cannot join the Team, and a member started meanwhile is not offered it.
    dispatchModels = { codex: { model: 'm1', disabled: true }, dsh: { disabled: true } };
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'x' } }), /已在设置中关闭派发/);
    const opened = opens.length;
    await cli(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'claude-code', task: 'Check the offer' } });
    const offer = (await waitFor(() => opens.slice(opened).find(open => open.harness === 'claude-code'), 'the teammate opens')).input.instructions;
    assert.match(offer, /Claude Code（claude-code）/); assert.doesNotMatch(offer, /Codex（codex）/); assert.doesNotMatch(offer, /dsh（DSH 原生）/);
    dispatchModels = {};

    // Teammate permission: the dispatch setting, even wider than the Lead's, over the Harness config, over the initial default;
    // a dispatch mode the Harness no longer offers is refused, a config one gives way to the initial default.
    const permissionOf = async args => (await h.bindings.read((await cli(leadEnv, { tool: 'harness_teammate', arguments: { task: 'Check the permission', ...args } })).sessionId)).permission;
    assert.equal(await permissionOf({ harness: 'claude-code' }), 'auto');
    harnessConfigs = { 'claude-code': { permission: 'default' }, codex: { permission: 'gone' } };
    assert.equal(await permissionOf({ harness: 'claude-code' }), 'default');
    assert.equal(await permissionOf({ harness: 'codex' }), 'agent');
    dispatchPermissions = { 'claude-code': 'bypassPermissions' };
    assert.equal(await permissionOf({ harness: 'claude-code' }), 'bypassPermissions');
    dispatchPermissions = { codex: 'gone' };
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'x' } }), /指定的队友权限 gone 已不可用/);
    dispatchPermissions = {}; harnessConfigs = {};
    assert.equal(await permissionOf({ harness: 'claude-code' }), 'auto');

    // A host guard on a Team tool refuses an external member's call as it would a DSH member's.
    const unguard = ctx.tools.guard(exec => exec.name === 'team_task_create' ? 'blocked by policy' : undefined);
    assert.match(await failure(leadEnv, { tool: 'team_task_create', arguments: { subject: 'x', description: 'y' } }), /blocked by policy/);
    unguard();

    // Removing a teammate stops and releases it: only a subagent can be removed, its process and binding go, and the
    // tombstone (kept on disk) refuses the turn a later message would start, natively or on its Harness.
    const temp = await cli(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Temporary helper', name: 'temp' } });
    await waitFor(() => turns.some(turn => turn.text.includes('Temporary helper')), 'the temporary teammate turn');
    await waitFor(() => ctx.agents.get(temp.sessionId)?.status !== 'running', 'the temporary teammate idle');
    assert.ok((await h.subagentCleanup({ sessionId: 'lead' })).direct.includes(temp.sessionId));
    await assert.rejects(h.removeSubagents({ sessionId: 'lead' }), /只能删除子智能体会话/);
    const afterRemoval = await h.removeSubagents({ sessionId: temp.sessionId });
    assert.ok(afterRemoval.removed.includes(temp.sessionId));
    assert.equal(h.runner.live.has(temp.sessionId), false);
    assert.equal(await h.bindings.read(temp.sessionId), undefined);
    assert.ok((await h.bindings.readRemoved()).includes(temp.sessionId));
    const turnsBefore = turns.length;
    await cli(leadEnv, { tool: 'send_message', arguments: { agent: 'temp', message: 'come back' } }).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(turns.slice(turnsBefore).some(turn => turn.text.includes('come back')), false);
    assert.equal(nativeInputs.some(input => input.id === temp.sessionId && input.text.includes('come back')), false);
    // A running worktree teammate is interrupted first; its checkout and binding go only once it has stopped.
    await ctx.agentTeams.setEnabled(repoLead, true);
    scripts.push({ when: 'Stay busy', run: async (_env, _text, _open, turnId) => { while (!cancelled.has(turnId)) await new Promise(r => setTimeout(r, 20)); return 'stopped'; } });
    const busy = await cli(repoEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'Stay busy', worktree: true, name: 'busy' } });
    const busyWorktree = (await h.bindings.read(busy.sessionId)).delegation.worktree;
    await waitFor(() => ctx.agents.get(busy.sessionId)?.status === 'running' && turns.some(turn => turn.text.includes('Stay busy')), 'the busy teammate running');
    assert.notEqual(await readFile(join(busyWorktree.path, '.git'), 'utf8').catch(() => null), null, 'the worktree exists before removal');
    await h.removeSubagents({ sessionId: busy.sessionId });
    assert.ok(cancelled.size > 0, 'the running turn was cancelled');
    assert.notEqual(ctx.agents.get(busy.sessionId)?.status, 'running');
    assert.equal(await readFile(join(busyWorktree.path, '.git'), 'utf8').catch(() => null), null, 'the worktree is gone');
    assert.equal(await h.bindings.read(busy.sessionId), undefined);
    // Clearing all removes every direct child the Lead's catalog still lists.
    const cleared = await h.removeSubagents({ sessionId: 'lead', all: true });
    assert.ok(cleared.direct.length > 1 && cleared.direct.every(id => cleared.removed.includes(id)));

    await ctx.agentTeams.setEnabled(lead, false);
    assert.match(await failure(leadEnv, { tool: 'team_task_list' }), /未开启/);
    assert.match(await failure(leadEnv, { tool: 'harness_teammate', arguments: { harness: 'codex', task: 'x' } }), /未开启/);
  } finally {
    await ctx.fiber?.dispose?.();
    await rm(root, { recursive: true, force: true });
  }
});
