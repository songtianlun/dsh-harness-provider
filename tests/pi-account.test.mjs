import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context, Service } from '@deepseek-ai/cordis';
import Typert from '@deepseek-ai/dsh-typert-registry';
import { HarnessService, HarnessQuotaCache, accountQuota, inject } from '../dist/dsh.js';
import { AcpAdapter, modelRef } from '../dist/acp-adapter.js';
import { codexAccountSnapshot, piAccountHeaders, piAccountSnapshot, piProfile } from '../dist/acp-profiles.js';
import { defaultSettings } from '../dist/settings.js';

// Pi's openai-codex provider reads no quota itself; the subscription windows ride on the response headers of every
// model request. The bundled extension forwards them, pi-acp turns them into `usage_update._meta.dshAccount`, and the
// profile maps that onto the same account snapshot the Codex Harness shows.
const FUTURE_WEEK = Math.floor(Date.now() / 1000) + 7 * 86400;
const FUTURE_FIVE_HOUR = Math.floor(Date.now() / 1000) + 5 * 3600;
const HEADERS = {
  'x-codex-plan-type': 'prolite',
  'x-codex-primary-used-percent': '4',
  'x-codex-primary-window-minutes': '10080',
  'x-codex-primary-reset-at': String(FUTURE_WEEK),
  'x-codex-secondary-used-percent': '37',
  'x-codex-secondary-window-minutes': '300',
  'x-codex-secondary-reset-at': String(FUTURE_FIVE_HOUR),
};

test('Pi 周用量响应头映射为与 Codex 相同的账户快照', () => {
  const snapshot = piAccountSnapshot({ plan: 'prolite', primary: { usedPercent: 4, windowMinutes: 10080, resetsAt: FUTURE_WEEK }, secondary: { usedPercent: 37, windowMinutes: 300, resetsAt: FUTURE_FIVE_HOUR } });
  assert.deepEqual(snapshot, codexAccountSnapshot({ rateLimits: { planType: 'prolite',
    primary: { usedPercent: 4, windowDurationMins: 10080, resetsAt: FUTURE_WEEK }, secondary: { usedPercent: 37, windowDurationMins: 300, resetsAt: FUTURE_FIVE_HOUR } } }));
  assert.equal(snapshot.credits.periodType, 'seven_day');
  assert.deepEqual(snapshot.credits.productUsage, [{ product: '5-hour window', usagePercent: 37, resetsAt: new Date(FUTURE_FIVE_HOUR * 1000).toISOString() }]);
});

test('Pi 周用量只在 5 小时窗口时它作为主环；没有窗口就没有快照', () => {
  const fiveHourOnly = piAccountSnapshot({ primary: { usedPercent: 50, windowMinutes: 300, resetsAt: FUTURE_FIVE_HOUR } });
  assert.equal(fiveHourOnly.credits.periodType, 'five_hour');
  assert.equal(fiveHourOnly.credits.productUsage, undefined);
  // A header the endpoint did not send, or a value it left blank, is not a window.
  assert.equal(piAccountSnapshot({}), null);
  assert.equal(piAccountSnapshot({ primary: { usedPercent: Number.NaN, windowMinutes: 10080 } }), null);
  assert.equal(piAccountSnapshot(undefined), null);
  assert.equal(piAccountSnapshot('prolite'), null);
});

test('Pi 响应头解析：只认 x-codex-* 用量头，忽略其他头，缺失或非法值不构成窗口', () => {
  const headers = new Headers({ ...HEADERS, 'content-type': 'text/event-stream', 'x-codex-credits-balance': '0', 'x-codex-primary-reset-after-seconds': '411375' });
  const raw = piAccountHeaders(headers);
  assert.deepEqual(raw, { plan: 'prolite', primary: { usedPercent: 4, windowMinutes: 10080, resetsAt: FUTURE_WEEK }, secondary: { usedPercent: 37, windowMinutes: 300, resetsAt: FUTURE_FIVE_HOUR } });
  // An unset secondary (blank reset, zero minutes) is no window; a plan header alone is no snapshot.
  const weekly = new Headers({ 'x-codex-plan-type': 'prolite', 'x-codex-primary-used-percent': '12', 'x-codex-primary-window-minutes': '10080', 'x-codex-primary-reset-at': String(FUTURE_WEEK),
    'x-codex-secondary-used-percent': '0', 'x-codex-secondary-window-minutes': '0', 'x-codex-secondary-reset-at': '' });
  const parsed = piAccountHeaders(weekly);
  assert.equal(parsed.secondary, undefined);
  assert.equal(piAccountHeaders(new Headers({ 'x-request-id': 'abc' })), null);
  assert.equal(piAccountHeaders(new Headers({ 'x-codex-primary-used-percent': 'high', 'x-codex-primary-window-minutes': '10080' })), null);
});

// A stand-in for `pi --mode rpc`: on a prompt it emits the record the bundled account extension sends through
// ctx.ui.setStatus after a model response, the way pi does for any extension.
const fakePi = `
import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const log = entry => appendFileSync(process.env.PI_FAKE_LOG, JSON.stringify(entry) + '\\n');
// Every launch records its argv: the test reads the extension list before the first prompt.
log({ argv: process.argv.slice(2) });
const sessionFile = join(process.env.PI_FAKE_DIR, randomUUID() + '.jsonl');
const state = { model: { provider: 'openai-codex', id: 'gpt-x' }, thinkingLevel: 'low' };
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
const ok = (command, id, data = {}) => send({ type: 'response', id, command: command.type, success: true, data });
if (process.env.DSH_PI_ACCOUNT_PROBE === '1') {
  if (process.env.PI_FAKE_PROBE_ACCOUNT) send({ type: 'extension_ui_request', id: 'probe', method: 'setStatus', statusKey: 'dsh-account', statusText: process.env.PI_FAKE_PROBE_ACCOUNT });
  process.exit(0);
}
createInterface({ input: process.stdin }).on('line', line => {
  const command = JSON.parse(line);
  log({ command: command.type });
  switch (command.type) {
    case 'get_state': return ok(command, command.id, { ...state, sessionFile });
    case 'get_available_models': return ok(command, command.id, { models: [{ provider: 'openai-codex', id: 'gpt-x', name: 'GPT X' }] });
    case 'get_available_thinking_levels': return ok(command, command.id, { levels: ['off', 'low', 'high'] });
    case 'set_model': state.model = { provider: command.provider, id: command.modelId }; return ok(command, command.id, state.model);
    case 'set_thinking_level': state.thinkingLevel = command.level; return ok(command, command.id);
    case 'get_commands': return ok(command, command.id, { commands: [] });
    case 'get_messages': return ok(command, command.id, { messages: [] });
    case 'get_session_stats': return ok(command, command.id, { contextUsage: { tokens: 1200, contextWindow: 100000, percent: 1 } });
    case 'prompt': {
      ok(command, command.id);
      send({ type: 'agent_start' });
      send({ type: 'extension_ui_request', id: 'acct-1', method: 'setStatus', statusKey: 'dsh-account', statusText: process.env.PI_FAKE_ACCOUNT ?? '' });
      send({ type: 'extension_ui_request', id: 'acct-2', method: 'setStatus', statusKey: 'ponytail', statusText: 'unrelated' });
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'reply' } });
      send({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'reply' }], stopReason: 'stop' } });
      send({ type: 'agent_end' });
      send({ type: 'agent_settled' });
      return;
    }
    default: return ok(command, command.id);
  }
});
`;

const ACCOUNT = JSON.stringify({ plan: 'prolite', primary: { usedPercent: 4, windowMinutes: 10080, resetsAt: FUTURE_WEEK } });

async function fixture(extraEnv = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pi-account-'));
  const pi = join(root, 'pi');
  await writeFile(pi, `#!${process.execPath}\n${fakePi}`);
  await chmod(pi, 0o755);
  const log = join(root, 'log.jsonl');
  const environment = { PATH: root + ':' + process.env.PATH, HOME: root, PI_CODING_AGENT_DIR: join(root, 'agent'), PI_ACP_PI_COMMAND: pi, PI_FAKE_LOG: log, PI_FAKE_DIR: root, ...extraEnv };
  const entries = async () => (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const settings = () => ({ ...defaultSettings(), progressFeedbackText: 'FEEDBACK-MARK' });
  return { root, adapter: new AcpAdapter({ profile: piProfile(settings, environment), environment }), entries, close: () => rm(root, { recursive: true, force: true }) };
}
const value = result => { assert.equal(result.ok, true, JSON.stringify(result)); return result.value; };
async function until(iterator, type) {
  while (true) { const next = await iterator.next(); assert.equal(next.done, false); if (next.value.kind === 'event' && next.value.event.type === type) return next.value.event; }
}

async function quotaService(root, adapter) {
  const ctx = new Context();
  const agent = { id: 'source', status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session: { header: { cwd: root }, snapshotEvents: () => [] } };
  class Commands extends Service {
    constructor(ctx) { super(ctx, 'sessionController'); }
    async resolveAgent() { return { agent }; }
    async prompt() {} async fork() {} async selectModel() {}
    updateQueue() {}
  }
  await ctx.plugin(Typert); await ctx.plugin(Commands);
  ctx.provide('agents', { get: () => agent }); ctx.provide('sessions', {}); ctx.provide('userQuestions', {});
  ctx.provide('attachments', {}); ctx.provide('fileUploads', {});
  await ctx.plugin({ inject, apply(scope) { new HarnessService(scope, root, { pi: adapter }); } });
  await ctx.harness.select({ sessionId: 'source', harness: 'pi' });
  return ctx;
}

test('Pi 冷打开历史会话即可读取账户额度及保存的上下文，不发送模型消息', { timeout: 10000 }, async () => {
  const f = await fixture({ PI_FAKE_PROBE_ACCOUNT: ACCOUNT });
  const ctx = await quotaService(f.root, f.adapter);
  try {
    const binding = await ctx.harness.bindings.read('source');
    await ctx.harness.bindings.write({ ...binding, nativeRef: { harnessId: 'pi', nativeSessionId: 'historical', formatVersion: 1 }, usage: { contextUsedTokens: 27000, contextWindowTokens: 100000, totalTokens: 50000 } });
    assert.equal(ctx.harness.runner.live.has('source'), false);
    assert.deepEqual(await ctx.harness.quota({ sessionId: 'source' }), accountQuota(piAccountSnapshot(JSON.parse(ACCOUNT)), 'pi'));
    assert.deepEqual(await ctx.harness.usage({ sessionId: 'source' }), { contextUsedTokens: 27000, contextWindowTokens: 100000, totalTokens: 50000 });
    await ctx.harness.quota({ sessionId: 'source' });
    const entries = await f.entries();
    const probes = entries.filter(entry => entry.argv?.includes('--no-session'));
    assert.equal(probes.length, 1, '首次只读探测，后续读取复用缓存');
    assert.equal(entries.some(entry => entry.command === 'prompt'), false, '不能为读取额度调用模型');
    assert.equal(ctx.harness.runner.live.has('source'), false, '不启动或续跑历史对话');
  } finally { await ctx.fiber.dispose(); await f.close(); }
});

test('Pi 非 ChatGPT 模型不读取或显示 GPT 额度', async () => {
  const f = await fixture({ PI_FAKE_PROBE_ACCOUNT: ACCOUNT });
  const ctx = await quotaService(f.root, f.adapter);
  try {
    const binding = await ctx.harness.bindings.read('source');
    await ctx.harness.bindings.write({ ...binding, model: modelRef('anthropic/claude') });
    assert.equal(await ctx.harness.quota({ sessionId: 'source' }), null);
    assert.equal((await f.entries()).some(entry => entry.argv?.includes('--no-session')), false);
  } finally { await ctx.fiber.dispose(); await f.close(); }
});

test('Pi 初始额度查询使用自己的 OAuth 账户，只读官方接口，失败或无凭据不伪造数据', async () => {
  const { readAccount } = await import('../dist/pi-account-usage.mjs');
  const token = 'header.' + Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'pi-account' } })).toString('base64url') + '.signature';
  const calls = [];
  const request = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, json: async () => ({ plan_type: 'prolite', rate_limit: { primary_window: { used_percent: 4, limit_window_seconds: 604800, reset_at: FUTURE_WEEK }, secondary_window: { used_percent: 37, limit_window_seconds: 18000, reset_at: FUTURE_FIVE_HOUR } } }) };
  };
  assert.deepEqual(await readAccount(token, request), { ...JSON.parse(ACCOUNT), secondary: { usedPercent: 37, windowMinutes: 300, resetsAt: FUTURE_FIVE_HOUR } });
  assert.equal(calls[0].url, 'https://chatgpt.com/backend-api/wham/usage');
  assert.deepEqual(calls[0].init.headers, { authorization: `Bearer ${token}`, 'chatgpt-account-id': 'pi-account' });
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(calls[0].init.method ?? 'GET', 'GET');
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  const unused = () => assert.fail('无凭据不能联网');
  for (const invalid of [undefined, '', 'not-jwt', 'header.e30.signature']) assert.equal(await readAccount(invalid, unused), null);
  assert.equal(await readAccount(token, async () => ({ ok: false })), null);
  assert.equal(await readAccount(token, async () => { throw new Error('offline'); }), null);
  assert.equal(await readAccount(token, async () => ({ ok: true, json: async () => ({ plan_type: 'plus' }) })), null);
});

test('Pi 只读探测模式无凭据或读取失败也会退出，且不注册模型响应钩子', async () => {
  const { default: accountUsage } = await import('../dist/pi-account-usage.mjs');
  const saved = process.env.DSH_PI_ACCOUNT_PROBE;
  try {
    for (const fail of [false, true]) {
      process.env.DSH_PI_ACCOUNT_PROBE = '1';
      const handlers = new Map();
      accountUsage({ on: (event, handler) => handlers.set(event, handler) });
      assert.equal(process.env.DSH_PI_ACCOUNT_PROBE, undefined);
      assert.deepEqual([...handlers.keys()], ['session_start']);
      let exits = 0;
      const ctx = { modelRegistry: { getApiKeyForProvider: async provider => { assert.equal(provider, 'openai-codex'); if (fail) throw new Error('auth unavailable'); return undefined; } },
        ui: { setStatus: () => assert.fail('读取失败不能推送假额度') }, shutdown: () => { exits++; } };
      await handlers.get('session_start')({}, ctx).catch(error => { assert.equal(error.message, 'auth unavailable'); });
      assert.equal(exits, 1);
    }
  } finally { if (saved === undefined) delete process.env.DSH_PI_ACCOUNT_PROBE; else process.env.DSH_PI_ACCOUNT_PROBE = saved; }
});

test('Pi 完整额度推送可首次建立缓存，替换旧窗口并抵御尚未完成的空探测', async () => {
  const snapshot = accountQuota(piAccountSnapshot(JSON.parse(ACCOUNT)), 'pi');
  for (const initial of ['unread', 'empty', 'pending']) {
    let finish, probes = 0;
    const cache = new HarnessQuotaCache(() => { probes++; return initial === 'pending' ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(null); }, () => 0);
    const pending = initial === 'unread' ? undefined : cache.read();
    if (initial === 'empty') await pending;
    cache.supply(snapshot, true);
    const reading = cache.read();
    if (initial === 'pending') { finish(null); await pending; }
    assert.deepEqual(await reading, snapshot, initial);
    assert.deepEqual(await cache.read(), snapshot, initial);
    const updated = { ...snapshot, plan: 'plus', windows: [{ id: 'five_hour', label: 'five_hour', usedPercent: 21, resetsAt: null }] };
    cache.supply(updated, true);
    assert.deepEqual(await cache.read(), updated);
    cache.invalidate();
    assert.equal(probes, initial === 'unread' ? 0 : 1, '完整推送后不再发起空探测');
    cache.reset();
    const reset = cache.read(); if (initial === 'pending') finish(null);
    assert.equal(await reset, null, '账户重置不能保留旧推送');
  }
});

test('Pi 会话启动即加载用量扩展；回复后的 setStatus 用量记录可被服务端额度接口读取', { timeout: 30000 }, async () => {
  const f = await fixture({ PI_FAKE_ACCOUNT: ACCOUNT });
  const ctx = await quotaService(f.root, f.adapter);
  try {
    assert.equal(await ctx.harness.quota({ sessionId: 'source' }), null, '首次上报前没有账户探测数据');
    const session = value(await f.adapter.open({ kind: 'create', cwd: f.root, permissionModeId: 'default' }));
    const launch = (await f.entries()).filter(entry => entry.argv?.includes('--mode')).at(-1).argv;
    assert.ok(launch.includes(join('dist', 'pi-account-usage.mjs')) || launch.some(arg => arg.endsWith('pi-account-usage.mjs')), JSON.stringify(launch));

    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-1', input: [{ type: 'text', text: 'hello' }] }));
    const account = await until(output, 'session.account.changed');
    assert.deepEqual(account.account, { plan: 'prolite', credits: { usedPercent: 4, periodType: 'seven_day', resetsAt: new Date(FUTURE_WEEK * 1000).toISOString() } });
    // The runner feeds this event to the service's actual quota callback; no account probe can seed Pi's cache.
    ctx.harness.runner.accountChanged('pi', account.account);
    assert.deepEqual(await ctx.harness.quota({ sessionId: 'source' }), accountQuota(account.account, 'pi'));
    // The context window that pi-acp publishes alongside it still arrives.
    assert.ok((await until(output, 'turn.completed')));
    await session.close();
  } finally { await ctx.fiber.dispose(); await f.close(); }
});

test('Pi 用量扩展未上报或其他扩展的 setStatus 不产生账户事件', { timeout: 30000 }, async () => {
  const f = await fixture();
  try {
    const session = value(await f.adapter.open({ kind: 'create', cwd: f.root, permissionModeId: 'default' }));
    const output = session.outputs[Symbol.asyncIterator]();
    value(await session.execute({ type: 'turn.start', turnId: 'host-1', input: [{ type: 'text', text: 'hello' }] }));
    const seen = [];
    while (true) { const next = await iteratorNext(output); seen.push(next); if (next?.type === 'turn.completed') break; }
    assert.equal(seen.some(event => event?.type === 'session.account.changed'), false);
    await session.close();
  } finally { await f.close(); }
});

/** Reads events only, skipping the iterator's other record kinds. */
async function iteratorNext(iterator) {
  while (true) { const next = await iterator.next(); if (next.done) return null; if (next.value.kind === 'event') return next.value.event; }
}
