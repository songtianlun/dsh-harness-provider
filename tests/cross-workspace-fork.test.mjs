import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { Context } from '@deepseek-ai/cordis';
import { HarnessService, rootContext } from '../dist/dsh.js';
import { branchTranscript } from '../dist/branch-context.js';

function makeSessionEvents() {
  return [
    { seq: 0, type: 'turn/start', time: 1, data: { turn: 1 } },
    { seq: 1, type: 'user/message', time: 2, data: { content: [{ type: 'text', text: '第一轮问题' }], source: { kind: 'user', rpcId: 'r1' } } },
    { seq: 2, type: 'assistant/message', time: 3, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '第一轮回答' }] } } },
    { seq: 3, type: 'turn/end', time: 4, data: { turn: 1, reason: { kind: 'stop' } } },
    { seq: 4, type: 'turn/start', time: 5, data: { turn: 2 } },
    { seq: 5, type: 'user/message', time: 6, data: { content: [{ type: 'text', text: '第二轮问题' }], source: { kind: 'user', rpcId: 'r2' } } },
    { seq: 6, type: 'assistant/message', time: 7, data: { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '第二轮回答' }] } } },
    { seq: 7, type: 'turn/end', time: 8, data: { turn: 2, reason: { kind: 'stop' } } },
  ];
}

function makeFakeAgent(id, cwd, initialEvents) {
  const events = initialEvents.map(e => ({ ...e }));
  const surfaceNodes = events.filter(e => e.type === 'user/message' || e.type === 'assistant/message').map(e => e.seq);
  return {
    id,
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
    session: {
      header: { id, cwd, origin: 'ordinary' },
      surface: { nodes: surfaceNodes },
      snapshotEvents: () => events,
      append: (type, data, meta) => {
        const seq = events.length;
        events.push({ seq, type, time: Date.now(), data, ...(meta ?? {}) });
        return events[events.length - 1];
      },
    },
  };
}

test('rootContext 兼容 cordis 4.1（ctx.root）与 4.2（ctx[Context.root]）', () => {
  const root = {};
  assert.equal(rootContext({ root }, 'root'), root); // 桌面版 0.2.2：没有 Context.root 符号
  const ctx = new Context();
  assert.equal(rootContext(ctx.extend()), ctx[Context.root]);
});

test('后端 harness.fork 支持跨工作区、仅带本轮上下文、切换 Harness 与清理前旧轮次降级承接', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-cross-fork-'));
  const { realpath } = await import('node:fs/promises');
  const wsAPath = await realpath(await mkdir(join(root, 'ws-a'), { recursive: true }).then(() => join(root, 'ws-a')));
  const wsBPath = await realpath(await mkdir(join(root, 'ws-b'), { recursive: true }).then(() => join(root, 'ws-b')));

  const agents = new Map();
  const wsA = {
    id: 'ws-a', title: 'Project A', path: wsAPath,
    sessionIds: ['src-1'],
    async attachSession(id) {
      const cwd = agents.get(id)?.session.header.cwd;
      if (cwd !== this.path) throw new Error(`cannot attach session '${id}' to workspace '${this.path}': its cwd resolves to '${cwd}'`);
      if (!this.sessionIds.includes(id)) this.sessionIds.push(id);
    },
    async detachSession(id) { this.sessionIds = this.sessionIds.filter(x => x !== id); },
  };
  const wsB = {
    id: 'ws-b', title: 'Project B', path: wsBPath,
    sessionIds: [],
    async attachSession(id) {
      const cwd = agents.get(id)?.session.header.cwd;
      if (cwd !== this.path) throw new Error(`cannot attach session '${id}' to workspace '${this.path}': its cwd resolves to '${cwd}'`);
      if (!this.sessionIds.includes(id)) this.sessionIds.push(id);
    },
    async detachSession(id) { this.sessionIds = this.sessionIds.filter(x => x !== id); },
  };

  const sourceEvents = makeSessionEvents();
  agents.set('src-1', makeFakeAgent('src-1', wsAPath, sourceEvents));
  let seqId = 0;
  const wdMoves = [];
  const createdAgents = [];

  const ctx = new Context();
  ctx.provide('typert', { register: () => () => {} });
  ctx.provide('workspaceRegistry', { list: () => [wsA, wsB] });
  ctx.provide('sessions', { flush: async () => {} });
  ctx.provide('workingDirectory', {
    async set(agent, dir) { wdMoves.push({ id: agent.id, dir }); return dir; },
  });
  ctx.provide('agents', {
    get: id => agents.get(id),
    list: () => [...agents.values()],
    async create(options) {
      createdAgents.push(options);
      const fake = makeFakeAgent(options.sessionId, options.meta?.cwd, options.seed ?? []);
      agents.set(options.sessionId, fake);
      return { agent: fake, async dispose() { agents.delete(options.sessionId); } };
    },
  });
  ctx.provide('sessionController', {
    prompt() {},
    selectModel() {},
    updateQueue() {},
    async resolveAgent(id) {
      const agent = agents.get(id);
      return agent ? { agent } : { error: new Error(`not found: ${id}`) };
    },
    async fork({ sessionId, atSeq }) {
      const src = agents.get(sessionId);
      const childId = `child-${++seqId}`;
      const prefix = atSeq !== undefined ? src.session.snapshotEvents().slice(0, atSeq + 1) : src.session.snapshotEvents();
      agents.set(childId, makeFakeAgent(childId, src.session.header.cwd, prefix));
      await wsA.attachSession(childId);
      return { sessionId: childId };
    },
  });

  const stubAdapter = {
    async open() { throw new Error('not used'); },
    async inspect() { return { catalog: { models: [], thinkingOptions: [] }, skills: [] }; },
    async close() {},
  };
  const settings = () => ({
    defaultHarness: 'dsh', idleCloseSeconds: 600, branchContextChars: 40000,
    requestTimeoutSeconds: 30, sessionLoadTimeoutSeconds: 30, toolOutputChars: 12000,
    catalogCacheSeconds: 60, quotaCacheSeconds: 60, antigravityQuotaSeconds: 60,
    pluginCacheSeconds: 60, recoveryCheckSeconds: 30, progressFeedback: false,
    progressFeedbackText: '', acpStderr: false, builtinHarnesses: {}, customHarnessOverrides: {},
  });

  let service;
  ctx.plugin({
    name: 'host-loader',
    inject: ['sessionController', 'sessions', 'agents', 'typert'],
    apply(loaderCtx) {
      loaderCtx.plugin({
        name: 'harness-cross-fork-test',
        inject: ['sessionController', 'sessions', 'agents', 'typert'],
        apply(pluginCtx) {
          service = new HarnessService(pluginCtx, root, { codex: stubAdapter, 'claude-code': stubAdapter }, settings);
        },
      });
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(service, 'HarnessService should mount inside a nested plugin context');
  try {
    // Seed source binding as Codex in ws-a
    await service.bindings.write({
      version: 1, sessionId: 'src-1', harness: 'codex', cwd: wsAPath, locked: true,
      nativeRef: { harnessId: 'codex', nativeSessionId: 'native-1', formatVersion: 1 },
      turns: [{ turn: 1, key: 'k1' }, { turn: 2, key: 'k2' }],
    });

    // 1. 跨工作区 + 全部上下文 + 切换 Harness (codex -> claude-code)
    const cross = await service.fork({
      sessionId: 'src-1', atSeq: 7, workspaceId: 'ws-b', scope: 'all', harness: 'claude-code',
    });
    assert.match(cross.sessionId, /^session-/);
    assert.ok(!wsA.sessionIds.includes(cross.sessionId));
    assert.ok(wsB.sessionIds.includes(cross.sessionId));
    assert.equal(agents.get(cross.sessionId)?.session.header.cwd, wsBPath);
    assert.equal(createdAgents[0]?.meta?.cwd, wsBPath);
    assert.equal(createdAgents[0]?.parentSource?.sessionId, 'src-1');
    assert.equal(createdAgents[0]?.parentSource?.endSeq, 8);
    assert.equal(createdAgents[0]?.inheritedEventCount, 8);
    assert.ok(createdAgents[0]?.seed?.some(e => e.type === 'session/end-seed'));
    const crossBinding = await service.bindings.read(cross.sessionId);
    assert.equal(crossBinding.harness, 'claude-code');
    assert.equal(crossBinding.cwd, wsBPath);
    assert.equal(crossBinding.nativeRef, undefined);
    assert.deepEqual(crossBinding.carry, { throughSeq: 8 });
    const allTranscript = branchTranscript(sourceEvents, crossBinding.carry.throughSeq, 40000, { fromSeq: crossBinding.carry.fromSeq });
    assert.match(allTranscript, /第一轮问题/);
    assert.match(allTranscript, /第二轮回答/);

    // 2. 跨工作区 + 仅当前轮次 (scope: 'turn') + 保持 codex
    const singleTurn = await service.fork({
      sessionId: 'src-1', atSeq: 7, workspaceId: 'ws-b', scope: 'turn', harness: 'codex',
    });
    assert.match(singleTurn.sessionId, /^session-/);
    assert.ok(wsB.sessionIds.includes(singleTurn.sessionId));
    assert.equal(agents.get(singleTurn.sessionId)?.session.header.cwd, wsBPath);
    const turnBinding = await service.bindings.read(singleTurn.sessionId);
    assert.equal(turnBinding.harness, 'codex');
    assert.equal(turnBinding.cwd, wsBPath);
    const assertSecondTurn = async id => {
      const events = agents.get(id).session.snapshotEvents();
      assert.deepEqual(events.slice(0, 4), sourceEvents.slice(4).map((event, seq) => ({
        ...event, seq, ...('turn' in event.data ? { data: { ...event.data, turn: 1 } } : { surfaceOp: 'append' }),
      })));
      assert.equal(events[4].type, 'session/end-seed');
      assert.doesNotMatch(JSON.stringify(events), /第一轮/);
      const binding = await service.bindings.read(id);
      if (binding) {
        assert.equal(binding.nativeRef, undefined);
        assert.deepEqual(binding.carry, { throughSeq: 4 });
        assert.equal(binding.clearedThroughSeq, undefined);
        const transcript = branchTranscript(events, binding.carry.throughSeq, 40000, binding.carry);
        assert.doesNotMatch(transcript, /第一轮/);
        assert.match(transcript, /第二轮问题/);
        assert.match(transcript, /第二轮回答/);
      }
    };
    await assertSecondTurn(singleTurn.sessionId);
    assert.equal(createdAgents.at(-1).parentSource.endSeq, 0);
    const same = await service.fork({ sessionId: 'src-1', atSeq: 7, workspaceId: 'ws-a', scope: 'turn', harness: 'codex' });
    assert.ok(wsA.sessionIds.includes(same.sessionId));
    await assertSecondTurn(same.sessionId);
    const again = await service.fork({ sessionId: same.sessionId, scope: 'turn' });
    await assertSecondTurn(again.sessionId);
    assert.deepEqual(agents.get('src-1').session.snapshotEvents(), makeSessionEvents());

    // 在中间一轮创建旁聊。保留权限和工具活动，排除旧请求快照、后续轮次及指向旧事件的引用。
    const rich = [
      ...sourceEvents.slice(0, 4),
      { type: 'sandbox/mode', data: { mode: 'read-only' } },
      ...sourceEvents.slice(4, 6),
      { type: 'session/title-llm-request', data: { messages: ['第一轮问题'] } },
      { type: 'assistant/message', data: { turn: 2, step: 1, message: { content: [{ type: 'tool-call', name: 'read', id: 't' }] } } },
      { type: 'tool/call', data: { turn: 2, step: 1, callId: 't', name: 'read' } },
      { type: 'tool/result', data: { turn: 2, step: 1, message: { toolCallId: 't', source: { kind: 'tool', callId: 't' } } }, surfaceOp: 'append', sourceEventSeqs: [1] },
      ...sourceEvents.slice(6),
      { type: 'turn/start', data: { turn: 3 } },
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第三轮' }] } },
    ].map((event, seq) => ({ ...event, seq }));
    wsA.sessionIds.push('src-rich');
    agents.set('src-rich', makeFakeAgent('src-rich', wsAPath, rich));
    const discussion = await service.fork({ sessionId: 'src-rich', atSeq: 12, scope: 'turn', sideChat: true, harness: 'codex' });
    const log = agents.get(discussion.sessionId).session.snapshotEvents();
    assert.deepEqual(log.map(e => e.type), ['sandbox/mode', 'turn/start', 'user/message', 'assistant/message', 'tool/call', 'tool/result', 'assistant/message', 'turn/end', 'session/end-seed']);
    assert.equal(log[5].sourceEventSeqs, undefined);
    assert.doesNotMatch(JSON.stringify(log), /第一轮|第三轮/);
    const { carry } = await service.bindings.readDelegated(discussion.sessionId);
    assert.match(branchTranscript(log, carry.throughSeq, 40000, carry), /第二轮问题.*工具调用：read.*第二轮回答/s);
    await assert.rejects(service.fork({ sessionId: 'src-rich', atSeq: 99, scope: 'turn' }), /无法定位所选轮次/);

    // 3. 跨工作区 + 仅当前轮次 + 切到 DSH 原生
    const toDsh = await service.fork({
      sessionId: 'src-1', atSeq: 7, workspaceId: 'ws-b', scope: 'turn', harness: 'dsh',
    });
    assert.match(toDsh.sessionId, /^session-/);
    assert.ok(wsB.sessionIds.includes(toDsh.sessionId));
    assert.equal(agents.get(toDsh.sessionId)?.session.header.cwd, wsBPath);
    assert.equal(await service.bindings.read(toDsh.sessionId), undefined);
    await assertSecondTurn(toDsh.sessionId);

    // 4. 中间执行过 /clear（clearedThroughSeq: 4，仅有第 2 轮 turns）时，同工作区回头分支第 1 轮走原生 fork 并自动降级为 carry 承接
    await service.bindings.write({
      version: 1, sessionId: 'src-1', harness: 'codex', cwd: wsAPath, locked: true,
      nativeRef: { harnessId: 'codex', nativeSessionId: 'native-after-clear', formatVersion: 1 },
      clearedThroughSeq: 4,
      turns: [{ turn: 2, key: 'k2' }],
    });
    const preClear = await service.fork({ sessionId: 'src-1', atSeq: 3, scope: 'all', harness: 'codex' });
    assert.equal(preClear.sessionId, 'child-1');
    const preClearBinding = await service.bindings.read('child-1');
    assert.equal(preClearBinding.nativeRef, undefined);
    assert.equal(preClearBinding.clearedThroughSeq, undefined);
    assert.deepEqual(preClearBinding.carry, { throughSeq: 4 });

    await assert.rejects(service.fork({ sessionId: 'src-1', atSeq: 7, sideChat: true, harness: 'dsh' }), /只读/);
    await assert.rejects(service.fork({ sessionId: 'src-1', atSeq: 7, sideChat: true, harness: 'codex', workspaceId: 'ws-b' }), /原工作区/);
    const side = await service.fork({ sessionId: 'src-1', atSeq: 7, sideChat: true, harness: 'codex' });
    const locked = await service.bindings.readDelegated(side.sessionId);
    assert.equal(locked.delegation.discussion, true);
    assert.equal(locked.delegation.parentSessionId, 'src-1');
    assert.equal(locked.nativeRef, undefined);
    assert.equal(locked.permission, 'read-only');
    assert.equal(locked.carry.throughSeq, 8);
    await assert.rejects(service.fork({ sessionId: side.sessionId, atSeq: 7 }), /只读/);

    // 交接到 Codex（seq 4 之前由编辑后的交接内容代替）后又跑了一轮：旁聊带到所选位置，并保留交接内容
    await service.bindings.write({
      version: 1, sessionId: 'src-1', harness: 'codex', cwd: wsAPath, locked: true,
      nativeRef: { harnessId: 'codex', nativeSessionId: 'native-after-handoff', formatVersion: 1 },
      carry: { handoff: '交接摘要', reason: 'switch', throughSeq: 4 },
      turns: [{ turn: 2, key: 'k2' }],
    });
    const handedSide = await service.bindings.readDelegated((await service.fork({ sessionId: 'src-1', atSeq: 7, sideChat: true, harness: 'claude-code' })).sessionId);
    assert.deepEqual(handedSide.carry, { throughSeq: 8, handoff: '交接摘要', handoffThrough: 4 });
    const handedRecord = branchTranscript(sourceEvents, handedSide.carry.throughSeq, 40000, handedSide.carry);
    assert.match(handedRecord, /交接摘要/);
    assert.match(handedRecord, /第二轮回答/);
    assert.doesNotMatch(handedRecord, /第一轮问题/);
    // 普通跨 Harness 分支同样带上交接之后在 Codex 上跑的轮次
    const handedBranch = await service.bindings.read((await service.fork({ sessionId: 'src-1', atSeq: 7, scope: 'all', harness: 'claude-code' })).sessionId);
    assert.deepEqual(handedBranch.carry, { throughSeq: 8, handoff: '交接摘要', handoffThrough: 4 });
    // 分支点早于交接边界时，交接内容不再适用，退回原始记录
    const early = await service.bindings.read((await service.fork({ sessionId: 'src-1', atSeq: 2, scope: 'all', harness: 'claude-code' })).sessionId);
    assert.deepEqual(early.carry, { throughSeq: 3 });

    // 5. 源会话包含历史 workspace-root/change 指向旧目录时，跨工作区分支仍把活动工作目录重置为目标工作区
    const movedEvents = [
      ...makeSessionEvents(),
      { seq: 8, type: 'workspace-root/change', time: 9, data: { cwd: wsAPath } },
    ];
    agents.set('src-moved', makeFakeAgent('src-moved', wsAPath, movedEvents));
    wsA.sessionIds.push('src-moved');
    const moved = await service.fork({ sessionId: 'src-moved', atSeq: 8, workspaceId: 'ws-b', scope: 'all', harness: 'dsh' });
    assert.ok(wsB.sessionIds.includes(moved.sessionId));
    assert.ok(wdMoves.some(move => move.id === moved.sessionId && move.dir === wsBPath), '带历史 workspace-root/change 时应同步重置活动目录为目标工作区');
  } finally {
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('真实宿主全栈（SQLite 持久化 + WorkspaceRegistry + AgentLoop + 两层嵌套插件）下跨工作区分支与插件卸载后存活', async () => {
  const [
    { realpath },
    { default: Storage },
    storageJson,
    storageDomain,
    { default: SessionStore, SessionId },
    { createUserMessage, createAssistantMessage },
    { SessionProjectionRegistry },
    sqlitePersistence,
    { AgentRegistry },
    { AgentLoop },
    { default: WorkspaceRegistry },
  ] = await Promise.all([
    import('node:fs/promises'),
    import('@deepseek-ai/dsh-storage'),
    import('@deepseek-ai/dsh-storage-json'),
    import('@deepseek-ai/dsh-storage-domain'),
    import('./sessions.mjs'),
    import('@deepseek-ai/dsh-llm'),
    import('@deepseek-ai/dsh-session-projection'),
    import('@deepseek-ai/dsh-session-persistence-sqlite'),
    import('@deepseek-ai/dsh-agent'),
    import('@deepseek-ai/dsh-agent-loop'),
    import('@deepseek-ai/dsh-workspace'),
  ]);

  const rootDir = await mkdtemp(join(tmpdir(), 'dsh-real-cross-fork-'));
  const wsADir = await realpath(await mkdir(join(rootDir, 'work'), { recursive: true }).then(() => join(rootDir, 'work')));
  const wsBDir = await realpath(await mkdir(join(rootDir, 'life'), { recursive: true }).then(() => join(rootDir, 'life')));
  const ctx = new Context();
  try {
    ctx.provide('typert', { register: () => () => {} });
    ctx.provide('llm', { complete: async () => { throw new Error('unused'); } });
    ctx.provide('tools', { list: () => [], definitions: () => [] });
    ctx.provide('systemPrompt', { assemble: async () => ({ messages: [] }), context: () => () => {}, variable: () => () => {} });
    await ctx.plugin(Storage);
    await ctx.plugin(storageJson, { root: join(rootDir, 'data') });
    await ctx.plugin(storageDomain, { backend: 'json', routes: {} });
    await ctx.plugin(SessionStore);
    await ctx.plugin(SessionProjectionRegistry);
    await ctx.plugin(sqlitePersistence, { root: join(rootDir, 'sessions') });
    await ctx.plugin(AgentRegistry);
    await ctx.plugin(AgentLoop, {});
    await ctx.plugin(WorkspaceRegistry, {});
    await new Promise(r => setTimeout(r, 150));

    const wsA = await ctx.workspaceRegistry.create(wsADir, 'work');
    const wsB = await ctx.workspaceRegistry.create(wsBDir, 'life');
    const git = (...args) => execFileSync('git', ['-C', wsADir, ...args], { stdio: 'pipe' });
    git('init');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'base');
    const linkedDir = join(wsADir, '..', 'unrelated name');
    git('worktree', 'add', '--detach', linkedDir);
    const linked = await ctx.workspaceRegistry.create(linkedDir, 'unrelated name');
    const ordinaryDir = join(wsADir, '..', 'work-worktrees', 'task-123456789abc');
    await mkdir(ordinaryDir, { recursive: true });
    const ordinary = await ctx.workspaceRegistry.create(ordinaryDir, 'task-123456789abc');
    const srcId = SessionId('session-src-real-1');
    const { agent: srcAgent } = await ctx.agents.create({
      sessionId: srcId,
      meta: { cwd: wsADir },
      agentOptions: { provider: 'mock', model: 'mock' },
    });
    const modelSource = { kind: 'model', provider: 'mock', model: 'mock' };
    srcAgent.session.append('turn/start', { turn: 1 });
    srcAgent.session.append('step/start', { turn: 1, step: 1 });
    srcAgent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: '第一轮' }], source: { kind: 'user' } }), { surfaceOp: 'append' });
    srcAgent.session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({ content: [{ type: 'text', text: '答复一' }], source: modelSource }) }, { surfaceOp: 'append' });
    srcAgent.session.append('step/end', { turn: 1, step: 1 });
    srcAgent.session.append('turn/end', { turn: 1, reason: { kind: 'stop' } });
    srcAgent.session.append('turn/start', { turn: 2 });
    srcAgent.session.append('step/start', { turn: 2, step: 1 });
    srcAgent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: '第二轮' }], source: { kind: 'user' } }), { surfaceOp: 'append' });
    srcAgent.session.append('assistant/message', { turn: 2, step: 1, stream: [], message: createAssistantMessage({ content: [{ type: 'text', text: '答复二' }], source: modelSource }) }, { surfaceOp: 'append' });
    srcAgent.session.append('step/end', { turn: 2, step: 1 });
    srcAgent.session.append('turn/end', { turn: 2, reason: { kind: 'stop' } });
    await ctx.sessions.flush(srcAgent.session);
    await wsA.attachSession(srcId);

    ctx.provide('sessionController', {
      prompt() {},
      fork() { throw new Error('cross-workspace must not call sessionController.fork'); },
      selectModel() {},
      updateQueue() {},
      async resolveAgent(id) { const a = ctx.agents.get(id); return a ? { agent: a } : { error: new Error('not found') }; },
    });

    let service, pluginFiber;
    await ctx.plugin({
      name: 'loader',
      inject: ['sessionController', 'sessions', 'agents', 'typert'],
      apply(loaderCtx) {
        pluginFiber = loaderCtx.plugin({
          name: 'harness-provider',
          inject: ['sessionController', 'sessions', 'agents', 'typert'],
          apply(pluginCtx) {
            service = new HarnessService(pluginCtx, rootDir, {
              codex: {
                async open() { throw new Error('unused'); },
                async inspect() { return { catalog: { models: [], thinkingOptions: [] }, skills: [] }; },
                async close() {},
              },
            }, () => ({
              defaultHarness: 'dsh', idleCloseSeconds: 600, branchContextChars: 40000, requestTimeoutSeconds: 30,
              sessionLoadTimeoutSeconds: 30, toolOutputChars: 12000, catalogCacheSeconds: 60, quotaCacheSeconds: 60,
              antigravityQuotaSeconds: 60, pluginCacheSeconds: 60, recoveryCheckSeconds: 30, progressFeedback: false,
              progressFeedbackText: '', acpStderr: false, builtinHarnesses: {}, customHarnessOverrides: {},
            }));
          },
        });
      },
    });
    await new Promise(r => setTimeout(r, 150));
    assert.ok(service);
    const plain = await service.workspaces({ sessionId: srcId });
    assert.ok(plain.every(item => !item.mainPath));
    const targets = await service.workspaces({ sessionId: srcId, includeWorktrees: true });
    assert.deepEqual(targets.filter(item => item.mainPath).map(item => [item.id, item.mainPath]), [[linked.id, wsADir]]);
    assert.ok(targets.some(item => item.id === ordinary.id && !item.mainPath));

    const resCodex = await service.fork({ sessionId: srcId, atSeq: 11, workspaceId: wsB.id, scope: 'turn', harness: 'codex' });
    assert.ok(wsB.sessionIds.includes(resCodex.sessionId));
    assert.ok(!wsA.sessionIds.includes(resCodex.sessionId));
    assert.equal(ctx.agents.get(resCodex.sessionId)?.session.header.cwd, wsBDir);
    assert.equal((await ctx.sessionPersistence.stat(resCodex.sessionId))?.header.cwd, wsBDir);

    const resDsh = await service.fork({ sessionId: srcId, atSeq: 11, workspaceId: wsB.id, scope: 'turn', harness: 'dsh' });
    assert.ok(wsB.sessionIds.includes(resDsh.sessionId));
    assert.equal((await ctx.sessionPersistence.stat(resDsh.sessionId))?.header.cwd, wsBDir);

    for (const { sessionId } of [resCodex, resDsh]) {
      const reader = await ctx.sessionPersistence.open(sessionId, 'read');
      try {
        const { events } = await reader.read();
        assert.deepEqual(events.filter(e => e.type === 'user/message').map(e => e.data.content[0].text), ['第二轮']);
        assert.deepEqual(events.filter(e => e.type === 'assistant/message').map(e => e.data.message.content[0].text), ['答复二']);
        assert.deepEqual(events.map(e => e.seq), events.map((_, i) => i));
      } finally { await reader.close(); }
    }
    await pluginFiber.dispose();
    assert.ok(ctx.agents.get(resCodex.sessionId), '跨工作区分叉会话在插件重载后应继续存活');
    assert.ok(ctx.agents.get(resDsh.sessionId), 'DSH 原生跨工作区分叉会话在插件重载后应继续存活');
  } finally {
    await ctx.fiber.dispose();
    await rm(rootDir, { recursive: true, force: true });
  }
});

test('前端 ForkDialogOverlay 与 wrapTurnTailRenderers 交互正常并产出桌面与手机截图', async () => {
  const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
  const bundle = await build({
    stdin: {
      contents: await readFile('src/client.tsx', 'utf8') + `
import { createRoot } from 'react-dom/client';
window.forkCalls = [];
window.openedSessions = [];
let emit, latest = null;
const subscribe = fn => { emit = fn; if (latest !== null) fn(latest); return () => { emit = null; }; };
const close = () => { latest = null; emit?.(null); };
const t = (key, params) => {
  let s = (window.english ? en : zh)[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) s = s.replaceAll('{' + k + '}', String(v));
  return s;
};
const state = {
  harness: 'codex',
  availableHarnesses: ['codex', 'claude-code', 'antigravity'],
  harnessCatalog: [
    { id: 'codex', label: 'Codex', kind: 'codex', builtin: true },
    { id: 'claude-code', label: 'Claude Code', kind: 'claude-code', builtin: true },
    { id: 'antigravity', label: 'Antigravity', kind: 'antigravity', builtin: true },
  ],
  locked: true,
  model: 'gpt-5.4',
  thinking: 'high',
  permission: 'agent-full-access',
  configs: {},
  linked: [],
  linkedPaths: [],
  recoveryRequired: false,
  editableTurns: [1, 2],
  rewindRecoveryToken: null,
  rewindableTurns: [1, 2],
  supersededTurns: [],
};
const workspaces = [
  { id: 'ws-polish', title: 'polish-panel-display-abc8ee27abdd', path: '/Users/dev/AIProjects/dsh-superagent-worktrees/polish-panel-display-abc8ee27abdd', mainPath: '/Users/dev/AIProjects/dsh-superagent', current: false },
  { id: 'ws-provider', title: 'dsh-harness-provider', path: '/Users/dev/AIProjects/dsh-harness-provider', current: true },
  { id: 'ws-sidebar', title: 'dsh-git-sidebar', path: '/Users/dev/AIProjects/dsh-git-sidebar', current: false },
  { id: 'ws-ignore', title: 'design-pending-ignore-b96c3a5c3c2e', path: '/Users/dev/AIProjects/other/design-pending-ignore-b96c3a5c3c2e', mainPath: '/Users/dev/AIProjects/dsh-git-sidebar', current: false },
  { id: 'ws-superagent', title: 'dsh-superagent', path: '/Users/dev/AIProjects/dsh-superagent', current: false },
  { id: 'ws-web', title: 'dsh-web-console', path: '/Users/dev/AIProjects/dsh-web-console', current: false },
  ...['review-accidental-send-d5e27362909e', 'check-123456789abc', 'check-abcdef123456'].map(title => ({ id: title, title, path: '/Users/dev/AIProjects/trees/' + title, mainPath: '/Users/dev/AIProjects/dsh-superagent', current: false })),
  { id: 'ws-lone', title: 'check-cookie-scope-39c7e2b9a9ab', path: '/tmp/check-cookie-scope-39c7e2b9a9ab', mainPath: '/Users/dev/AIProjects/api-to-mcp', current: false },
];
const style = document.createElement('style');
style.textContent = styles + ' body{margin:0;background:#141518;color:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,sans-serif;--dsw-alias-bg-layer-1:#141518;--dsw-specific-bubble:#1f2023;--dsw-alias-border-l2:rgba(255,255,255,.12);--dsw-alias-label-primary:#f3f4f6;--dsw-alias-label-secondary:#a1a1aa;--dsw-alias-label-tertiary:#71717a;--dsw-alias-interactive-bg-hover:rgba(255,255,255,.08);--dsw-alias-brand-primary:#4D6BFE;--dsw-alias-state-error-primary:#f87171;--dsw-specific-menu:#1f2023;--dsw-specific-input-major:#2a2b30}';
document.head.appendChild(style);
const root = document.createElement('div');
document.body.appendChild(root);

// Also verify wrapTurnTailRenderers intercepts forkAt cleanly
const entries = [{ options: { key: 'turn-tail' }, component: ({ forkAt }: { forkAt: (seq: number) => void }) => <button id="host-branch-btn" onClick={() => forkAt(7)}>分支</button> }];
const slots = {
  entries: () => entries as never,
  subscribe: () => () => {},
  register: () => () => {},
};
wrapTurnTailRenderers(slots, req => { latest = req; emit?.(req); });
const WrappedTurnTail = entries[0].component as any;

function App() {
  return <>
    <WrappedTurnTail sessionId="src-1" forkAt={() => {}} />
    <SessionTools sessionId="src-1" t={t} parent={async () => window.side ? 'parent' : undefined}
      limit={async (_,action) => ({at: 1900000000000, scheduled:action === 'schedule'})}
      overlaps={async () => []}
      quote={async (id,text) => { window.quoted = { id, text } }}
      workflow={async input => {
        if(input.template) window.saved = input.template;
        return window.saved ? [{...window.saved,id:'demo',trigger:'daily',time:'10:30',status:'ready',step:0}] : []
      }}
      reports={async () => [{turn: 3,harness:'Codex',model:'GPT-5.4',thinking:'high',status:'succeeded',
        started:1800000000000,ended:1800000080000,tokens:3000,checks:[{name:'npm run check',code:0}],files:[{path:'src/client.tsx',added:32,removed:8}]}]}
      review={async () => []} />
    <ForkDialogOverlay
      subscribe={subscribe}
      close={close}
      loadState={async () => state as any}
      loadWorkspaces={async () => window.english ? workspaces.map(item => ({
        ...item, current: item.id === 'ws-ignore',
        title: item.id === 'ws-ignore' ? 'A long custom workspace name to test wrapping-123456789abc' : item.title,
      })) : workspaces}
      fork={async payload => { (window as any).forkCalls.push(payload); return { sessionId: 'child-99' }; }}
      openSession={id => (window as any).openedSessions.push(id)}
      t={t as any}
    />
  </>;
}
createRoot(root).render(<App />);
`,
      resolveDir: resolve('src'), loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', jsx: 'automatic',
    alias: {
      react: require.resolve('react'),
      'react-dom': require.resolve('react-dom'),
      'react-dom/client': require.resolve('react-dom/client'),
      'react/jsx-runtime': require.resolve('react/jsx-runtime'),
    },
    plugins: [{
      name: 'stub-dsh-ui',
      setup(b) {
        b.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'stub-primitives', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const Tooltip = ({ children }) => children; export const Button = (p) => null; export const IconInfoOutlineRegular = () => null; export const Switch = () => null; export const Tag = () => null;', loader: 'js' }));
      },
    }],
  });

  const browser = await chromium.launch({ headless: true });
  const screenshotDir = '/Users/wangqiongkaka/.gemini/antigravity-cli/brain/1901bca4-088a-4832-b72d-92ca3d8e1ee1/screenshots';
  await mkdir(screenshotDir, { recursive: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', err => { throw err; });
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });

    const tools = page.getByRole('button', { name: '会话工具' });
    await page.evaluate(() => {
      const node = document.createElement('div');
      node.dataset.chatTurn = '7';
      node.dataset.tool = 'test';
      node.textContent = '选中一段日志';
      document.body.appendChild(node);
      window.getSelection().selectAllChildren(node);
    });
    await tools.click();
    const panel = page.getByRole('dialog', { name: '会话工具' });
    assert.match(await panel.locator('textarea').first().inputValue(), /7.*test.*\n选中一段日志/);
    await panel.locator('textarea').first().fill('x'.repeat(12001));
    await panel.getByText('多模型只读评审').click();
    await expect(panel.getByRole('alert').filter({ hasText: '12001 / 12000' })).toBeVisible();
    assert.equal(await panel.getByText('用上方问题发起双评审').isDisabled(), true);
    await mkdir('.cache/acceptance', {recursive:true});
    await panel.getByText('多模型只读评审').scrollIntoViewIfNeeded();
    await panel.screenshot({path: '.cache/acceptance/too-long.png'});
    await panel.getByText('多模型只读评审').click();
    await panel.locator('textarea').first().fill('');
    await expect(panel.getByRole('alert').filter({ hasText: '/ 12000' })).toHaveCount(0);
    await panel.getByText('本次恢复后继续').click();
    await expect(panel.getByText('取消续跑')).toBeVisible();
    await panel.getByText('工作流', {exact: true}).click();
    await panel.getByPlaceholder('名称', {exact: true}).fill('提交前检查');
    await panel.getByPlaceholder(/每行一个步骤/).fill('核对差异\n?运行检查');
    await panel.getByText('保存工作流', {exact: true}).click();
    await page.waitForFunction(() => window.saved);
    assert.equal(await page.evaluate(() => window.saved.trigger), 'manual');
    assert.equal(await page.evaluate(() => window.saved.steps[1].approval), true);
    await panel.getByText('复用步骤').click({timeout:1500});
    assert.equal(await panel.getByPlaceholder(/每行一个步骤/).inputValue(), '核对差异\n?运行检查');
    assert.equal(await panel.locator('select').first().inputValue(), 'manual');
    await panel.getByText('工作流', {exact: true}).click();
    await panel.getByText('轮次报告与用量').click();
    await expect(panel.getByText(/src\/client.tsx/)).toBeVisible();
    await mkdir('.cache/acceptance', {recursive:true});
    await panel.screenshot({path: '.cache/acceptance/session.png'});
    await page.setViewportSize({width:390,height:844});
    await panel.screenshot({path: '.cache/acceptance/session-mobile.png'});
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
    await expect(panel.getByText('取消续跑')).toBeInViewport();
    await panel.getByText('引用交付报告').click();
    await expect(panel).toBeHidden();
    const report = await page.evaluate(() => window.quoted);
    assert.equal(report.id,'src-1');
    assert.match(report.text,/npm run check.*通过/);
    assert.match(report.text,/src\/client.tsx/);
    await page.evaluate(() => {window.side = true});
    await tools.click();
    await panel.locator('textarea').first().fill('只带回这条结论');
    await panel.getByText('带回主会话').click();
    await expect(panel).toBeHidden();
    assert.deepEqual(await page.evaluate(() => window.quoted), {id:'parent',text:'只带回这条结论'});
    await page.setViewportSize({ width:1280, height:800 });

    // Click wrapped host branch button -> opens ForkDialogOverlay
    await page.locator('#host-branch-btn').click();
    const dialog = page.getByRole('dialog', { name: '在新对话中分支' });
    await expect(dialog).toBeVisible();

    // Verify defaults: custom dropdown (no native <select>), current workspace, all context, current harness (Codex)
    await expect(dialog.locator('select')).toHaveCount(0);
    const wsTrigger = dialog.getByRole('button', { name: '目标工作区' });
    await expect(wsTrigger).toHaveAttribute('aria-haspopup', 'menu');
    await expect(wsTrigger).toHaveAttribute('aria-expanded', 'false');
    await expect(wsTrigger).toContainText('dsh-harness-provider (当前)');
    await expect(dialog.getByRole('button', { name: '全部上下文' })).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog.getByRole('button', { name: /Codex/ })).toHaveAttribute('aria-pressed', 'true');

    // Open menu, verify width aligns with trigger, press Escape -> closes menu only without dismissing the fork dialog
    await wsTrigger.click();
    const wsMenu = page.getByRole('menu', { name: '目标工作区' });
    await expect(wsMenu).toBeVisible();
    await expect(wsTrigger).toHaveAttribute('aria-expanded', 'true');
    const [triggerBox, menuBox] = await Promise.all([wsTrigger.boundingBox(), wsMenu.boundingBox()]);
    assert.ok(triggerBox && menuBox && Math.abs(menuBox.width - triggerBox.width) <= 2,
      `menu width ${menuBox?.width} should match trigger width ${triggerBox?.width}`);
    await expect(wsMenu.getByRole('menuitemradio', { name: /dsh-harness-provider \(当前\)/ })).toHaveAttribute('aria-checked', 'true');
    const rows = wsMenu.getByRole('menuitemradio');
    assert.deepEqual(await rows.locator('.hp-option-name').allTextContents(), [
      'dsh-harness-provider (当前)', 'dsh-superagent', 'polish-panel-display', 'review-accidental-send',
      'check-1234', 'check-abcd', 'dsh-git-sidebar', 'design-pending-ignore', 'dsh-web-console', 'check-cookie-scope',
    ]);
    await expect(wsMenu.getByText('api-to-mcp', { exact: true })).toBeVisible();
    const polish = rows.filter({ hasText: 'polish-panel-display' });
    await expect(polish).toHaveAccessibleName('dsh-superagent / polish-panel-display');
    await expect(polish).toHaveAttribute('title', '/Users/dev/AIProjects/dsh-superagent-worktrees/polish-panel-display-abc8ee27abdd');
    await polish.hover();
    const box = await dialog.boundingBox();
    await page.screenshot({ path: '.cache/acceptance/fork-workspaces.png', animations: 'disabled',
      clip: { ...box, height: menuBox.y + menuBox.height + 10 - box.y } });
    await page.keyboard.press('Escape');
    await expect(wsMenu).toBeHidden();
    await expect(dialog).toBeVisible();

    // Switch to another workspace via custom menu, single-turn context, and Claude Code
    await wsTrigger.click();
    await expect(wsMenu).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await polish.hover();
    await page.screenshot({ path: '.cache/acceptance/fork-workspaces-mobile.png' });
    await polish.click();
    await expect(wsMenu).toBeHidden();
    await expect(wsTrigger).toContainText('dsh-superagent / polish-panel-display');
    await expect(dialog.getByText('~/AIProjects/dsh-superagent-worktrees/polish-panel-display-abc8ee27abdd')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await dialog.screenshot({ path: '.cache/acceptance/fork-workspace-selected.png', animations: 'disabled' });
    await dialog.getByRole('button', { name: '仅当前轮次' }).click();
    await expect(dialog.getByText('仅带入本轮的提问与助手回复，不带更早的历史')).toBeVisible();
    await dialog.getByRole('button', { name: /Claude Code/ }).click();
    await expect(dialog.getByRole('button', { name: /Claude Code/ })).toHaveAttribute('aria-pressed', 'true');

    await page.waitForTimeout(150);
    await page.screenshot({ path: join(screenshotDir, 'fork-dialog-desktop.png') });

    // Mobile viewport screenshot
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(100);
    await page.screenshot({ path: join(screenshotDir, 'fork-dialog-mobile.png') });

    // Submit and verify RPC payload + session open
    await dialog.getByRole('button', { name: '创建分支' }).click();
    await expect(dialog).toBeHidden();
    const forkCalls = await page.evaluate(() => window.forkCalls);
    const opened = await page.evaluate(() => window.openedSessions);
    assert.deepEqual(forkCalls, [{
      sessionId: 'src-1',
      atSeq: 7,
      workspaceId: 'ws-polish',
      scope: 'turn',
      harness: 'claude-code',
    }]);
    assert.deepEqual(opened, ['child-99']);

    // Current linked checkout, custom title, English and a narrow light surface.
    await page.evaluate(() => { window.english = true; });
    await page.addStyleTag({ content: 'body { --dsw-specific-menu:#fff;--dsw-specific-input-major:#f4f4f6;--dsw-alias-label-primary:#18181c;--dsw-alias-label-secondary:#575760;--dsw-alias-label-tertiary:#676771;--dsw-alias-border-l2:#d6d6de;--dsw-alias-interactive-bg-hover:#eeeef2 }' });
    await page.locator('#host-branch-btn').click();
    const target = page.getByRole('button', { name: 'Target workspace' });
    await expect(target).toContainText('dsh-git-sidebar / A long custom workspace name to test wrapping-123456789abc (Current)');
    await target.click();
    const menu = page.getByRole('menu', { name: 'Target workspace' });
    await expect(menu.getByRole('menuitemradio').first()).toContainText('dsh-git-sidebar');
    await expect(menu.getByRole('menuitemradio').nth(1)).toHaveAttribute('aria-checked', 'true');
    await page.screenshot({ path: '.cache/acceptance/fork-workspaces-light.png', animations: 'disabled' });
    for (const label of [target.locator('.hp-dispatch-select-label'), menu.locator('[aria-checked=true] .hp-option-name')]) {
      assert.ok(await label.evaluate(el => el.scrollWidth <= el.clientWidth), '选中名称及当前标记不应被截断');
    }
  } finally {
    await browser.close();
  }
});

test('独立评审只读取对应请求的回复，不包含继承的历史和手动追问', async () => {
  const events = makeSessionEvents();
  const service = {
    bindings: {serial: async (_,fn) => fn()},
    reviewers: new Map([['s',[{name:'codex', id:'child', rpc:'r1'}]]]),
    agent: async () => ({session:{snapshotEvents:()=>events}}),hasPendingRequest:()=>false,
  };
  const rows = await HarnessService.prototype.peerReview.call(service,{sessionId:'s',action:'read'});
  assert.equal(rows[0].answer,'第一轮回答');
});
