import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { Context } from '@deepseek-ai/cordis';
import Typert from '@deepseek-ai/dsh-typert-registry';
import { apply as applyHost, Config, HarnessQuotaCache, HarnessService, inject } from '../dist/dsh.js';
import { claudeProfile } from '../dist/acp-profiles.js';
import { fetchReclaudeSeat, parseReclaudeSeat } from '../dist/native-quota.js';

const window = (id, usedPercent) => ({ id, label: id, usedPercent, resetsAt: null });
const pushed = (...windows) => ({ kind: 'windows', source: 'claude-code', plan: null, windows });
const probed = () => ({ ...pushed(window('five_hour', 5), window('seven_day', 10), window('product:model', 3)), plan: 'max' });
const drain = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const percentages = quota => quota.windows.map(window => window.usedPercent);

async function rateLimitUpdates(tokenUsage, rateLimitInfo) {
  const source = await readFile('dist/claude-agent-acp.mjs', 'utf8');
  const start = source.indexOf('          case "rate_limit_event": {');
  const end = source.indexOf('          case "conversation_reset": {', start);
  assert.ok(start >= 0 && end > start, '构建后的 Claude 额度事件分支必须存在');
  const updates = [];
  const handler = runInNewContext(`(async function(message, lastAssistantTotalUsage) { switch (message.type) { ${source.slice(start, end)} } })`, {
    params: { sessionId: 's1' }, session: { contextWindowSize: 200000 }, attachUsageModel: update => update,
    sendUpdate: async ({ update }) => updates.push(update),
  });
  await handler({ type: 'rate_limit_event', rate_limit_info: rateLimitInfo }, tokenUsage);
  return updates;
}

test('Claude 构建产物在 token 用量未知、零或非零时都独立透传额度，不改写上下文', async () => {
  const info = { unifiedWindows: { five_hour: { utilization: 0.21, resetsAt: 1900000000 } } };
  const profile = claudeProfile({ environment: {} });
  for (const tokens of [null, 0, 4200]) {
    const updates = await rateLimitUpdates(tokens, info);
    assert.equal(updates.length, 1, `token 用量 ${tokens} 不能阻止额度事件`);
    assert.equal(updates[0].sessionUpdate, 'usage_update');
    assert.equal(updates[0].used, 0); assert.equal(updates[0].size, 0, '纯额度事件不能发布上下文用量');
    assert.deepEqual(updates[0]._meta['_claude/rateLimit'], info);
    assert.equal(profile.accountUpdate(updates[0]._meta).credits.usedPercent, 21);
  }
});

test('Claude 首次查询前的多份部分推送按窗口暂存，查询完成后保留最新窗口和完整元数据', async () => {
  let probes = 0, notifications = 0;
  const cache = new HarnessQuotaCache(async () => { probes++; return probed(); });
  cache.subscribe(() => notifications++);
  cache.supply(pushed(window('five_hour', 20)));
  cache.supply(pushed(window('seven_day', 30)));
  cache.supply(pushed(window('five_hour', 21)));
  const value = await cache.read();
  assert.equal(probes, 1); assert.equal(value.plan, 'max');
  assert.deepEqual(percentages(value), [21, 30, 3]); assert.equal(notifications, 1);
  cache.invalidate(); await drain(); assert.equal(probes, 1, '匹配窗口的推送接管后不重复查询');
});

test('Claude 首次查询进行中收到推送，返回给并发读取的是合并后的最新值', async () => {
  let finish, probes = 0;
  const cache = new HarnessQuotaCache(() => { probes++; return new Promise(resolve => { finish = resolve; }); });
  const first = cache.read(), second = cache.read();
  cache.supply(pushed(window('five_hour', 22), window('seven_day', 31)));
  finish(probed());
  assert.deepEqual(percentages(await first), [22, 31, 3]);
  assert.deepEqual(await first, await second); assert.equal(probes, 1);
});

test('Claude 后台查询不能覆盖期间的新推送，包括窗口重置后下降到零的用量', async () => {
  for (const percent of [45, 0]) {
    let finish, probes = 0;
    const cache = new HarnessQuotaCache(() => ++probes === 1 ? Promise.resolve(probed()) : new Promise(resolve => { finish = resolve; }));
    await cache.read(); cache.invalidate();
    cache.supply(pushed(window('five_hour', percent)));
    assert.equal((await cache.read()).windows[0].usedPercent, percent);
    finish({ ...probed(), plan: 'pro' }); await drain();
    const value = await cache.read();
    assert.deepEqual(percentages(value), [percent, 10, 3]); assert.equal(value.plan, 'pro');
    assert.equal(probes, 2);
  }
});

test('Claude 首次查询失败或返回空值仍保留暂存推送，下一次成功查询再合并', async () => {
  for (const failed of [false, true]) {
    let probes = 0;
    const cache = new HarnessQuotaCache(() => ++probes === 1
      ? failed ? Promise.reject(new Error('offline')) : Promise.resolve(null) : Promise.resolve(probed()));
    cache.supply(pushed(window('five_hour', 32)));
    assert.equal(await cache.read(), null, '初始查询未成功时不伪造完整额度');
    cache.invalidate(); await drain();
    assert.deepEqual(percentages(await cache.read()), [32, 10, 3]); assert.equal(probes, 2);
  }
});

test('Claude 账户切换或完整快照丢弃暂存推送，旧查询不能污染新缓存', async () => {
  const pending = [];
  const cache = new HarnessQuotaCache(() => new Promise(resolve => pending.push(resolve)));
  cache.supply(pushed(window('five_hour', 70)));
  const old = cache.read(); cache.reset();
  const current = cache.read(); cache.supply(pushed(window('five_hour', 12)));
  pending[1](probed()); await current;
  pending[0](probed()); await old;
  assert.equal((await cache.read()).windows[0].usedPercent, 12);
  cache.reset(); const stale = cache.read(); cache.supply(pushed(window('five_hour', 80)));
  cache.supply({ ...probed(), windows: [window('five_hour', 8)] }, true);
  pending[2](probed()); await stale;
  assert.deepEqual(percentages(await cache.read()), [8]);
  cache.reset(); const clean = cache.read(); pending[3](probed());
  assert.deepEqual(percentages(await clean), [5, 10, 3]);
});

test('reclaude 席位额度按美元解析为一个窗口，未开通、无上限或格式不符时不显示', async () => {
  const body = { account_id: 1, enabled: true, quota_usd: '600.00', used_usd: '206.2695920200', resets_at_ms: 1796605200326, status: 'active', state: 'active' };
  const seat = parseReclaudeSeat(body);
  assert.equal(seat.id, 'reclaude_seat'); assert.equal(seat.resetsAt, '2026-12-07T01:00:00.326Z');
  assert.ok(Math.abs(seat.usedPercent - 34.378) < 0.01); assert.deepEqual(seat.amount, { used: '206.2695920200', limit: '600.00' });
  assert.equal(parseReclaudeSeat({ ...body, status: 'depleted', used_usd: '590' }).usedPercent, 100, '耗尽按 100% 计');
  for (const raw of [{ enabled: false, state: 'not_applicable' }, { ...body, quota_usd: '0' }, { ...body, quota_usd: undefined }, null, 'x']) assert.equal(parseReclaudeSeat(raw), null);
  const calls = [];
  const fake = async (url, init) => { calls.push([url, init.headers.Authorization]); return new Response(JSON.stringify(body)); };
  assert.equal((await fetchReclaudeSeat('rk', 423973, fake)).amount.limit, '600.00');
  await fetchReclaudeSeat('rk', undefined, fake);
  assert.deepEqual(calls, [['https://www.reclaude.ai/api/v1/carpool/quota?org_id=423973', 'Bearer rk'], ['https://www.reclaude.ai/api/v1/carpool/quota', 'Bearer rk']]);
  await assert.rejects(fetchReclaudeSeat('bad', undefined, async () => new Response('{}', { status: 401 })), /HTTP 401/);
});

const seatWindow = (usedPercent, resetsAt = null) => ({ ...window('reclaude_seat', usedPercent), resetsAt });
const readSeat = async cache => (await cache.read()).windows.find(window => window.id === 'reclaude_seat');

test('reclaude 空闲读取在满 60 秒后后台刷新，保留旧值直到通知', async () => {
  let now = 0, fetches = 0, changes = 0, finish;
  const cache = new HarnessQuotaCache(async () => probed(), () => now, () => ++fetches === 1
    ? Promise.resolve(seatWindow(5)) : new Promise(resolve => { finish = resolve; }));
  await cache.read(); await drain();
  cache.subscribe(() => changes++);
  now = 59_999;
  assert.equal((await readSeat(cache)).usedPercent, 5);
  assert.equal(fetches, 1);
  now = 60_000;
  assert.deepEqual((await Promise.all([readSeat(cache), readSeat(cache)])).map(seat => seat.usedPercent), [5, 5]);
  assert.equal(fetches, 2);
  assert.equal(changes, 0);
  finish(seatWindow(20)); await drain();
  assert.equal(changes, 1);
  assert.equal((await readSeat(cache)).usedPercent, 20);
  assert.equal(fetches, 2);
});

test('reclaude 重置时间已到时无需等满 60 秒，已检查但仍过期时不连续重取', async () => {
  let now = 0, fetches = 0;
  const seat = seatWindow(5, new Date(5_000).toISOString());
  const cache = new HarnessQuotaCache(async () => probed(), () => now, async () => { fetches++; return seat; });
  await cache.read(); await drain();
  now = 4_999;
  assert.equal((await readSeat(cache)).usedPercent, 5);
  assert.equal(fetches, 1);
  now = 5_000;
  assert.equal((await readSeat(cache)).usedPercent, 0);
  assert.equal(fetches, 2);
  await drain();
  assert.equal((await readSeat(cache)).usedPercent, 0);
  assert.equal(fetches, 2);
});

test('reclaude 空闲刷新失败后满 60 秒重试，首次不显示、已有数据则保留', async () => {
  for (const initial of [undefined, seatWindow(5)]) {
    let now = 0, fetches = 0;
    const cache = new HarnessQuotaCache(async () => probed(), () => now, async () => {
      fetches++;
      if (fetches === 1 && initial) return initial;
      if (fetches === (initial ? 2 : 1)) throw new Error('offline');
      return seatWindow(20);
    });
    await cache.read(); await drain();
    if (initial) { now = 60_000; await cache.read(); await drain(); }
    const afterFailure = fetches;
    now += 59_999;
    assert.deepEqual(await readSeat(cache), initial);
    assert.equal(fetches, afterFailure);
    now++;
    await cache.read(); await drain();
    assert.equal(fetches, afterFailure + 1);
    assert.equal((await readSeat(cache)).usedPercent, 20);
  }
});

test('reclaude 席位窗口在 Claude 推送接管后仍每轮刷新，失败保留旧值，过期清零，账户切换清空', async () => {
  let probes = 0, seat = 30, fail = false, resetsAt = null;
  const seatWindow = used => ({ id: 'reclaude_seat', label: 'reclaude_seat', usedPercent: used / 6, resetsAt, amount: { used: String(used), limit: '600' } });
  const cache = new HarnessQuotaCache(async () => { probes++; return probed(); }, undefined,
    async () => { if (fail) throw new Error('offline'); return seat === null ? null : seatWindow(seat); });
  await cache.read(); await drain();
  assert.deepEqual((await cache.read()).windows.map(window => window.id), ['five_hour', 'seven_day', 'product:model', 'reclaude_seat'], '席位排在官方窗口之后');
  cache.supply(pushed(window('five_hour', 20)));
  seat = 120; cache.invalidate(); await drain();
  let value = await cache.read();
  assert.equal(probes, 1, '推送接管后不再查询 CLI'); assert.equal(value.windows[0].usedPercent, 20);
  assert.equal(value.windows.at(-1).amount.used, '120', '席位每轮照常刷新');
  fail = true; cache.invalidate(); await drain();
  assert.equal((await cache.read()).windows.at(-1).amount.used, '120', '查询失败保留上次席位');
  fail = false; resetsAt = '2000-01-01T00:00:00.000Z'; cache.invalidate(); await drain();
  value = await cache.read();
  assert.deepEqual([value.windows.at(-1).usedPercent, value.windows.at(-1).amount.used, value.windows.at(-1).resetsAt], [0, '0', null], '过了重置时间按未使用显示');
  seat = null; cache.invalidate(); await drain();
  assert.ok(!(await cache.read()).windows.some(window => window.id === 'reclaude_seat'), '组织不再有席位时移除');
  seat = 50; resetsAt = null; cache.reset(); await cache.read(); await drain();
  assert.equal((await cache.read()).windows.at(-1).amount.used, '50', '账户切换后重新读取席位'); assert.equal(probes, 2);
});

test('WorkBuddy 首次未连接后可重新读取积分，并发轮询共用查询，断开后清空', async () => {
  let now = 0, calls = 0;
  const credits = { kind: 'credits', source: 'workbuddy', remaining: 25, total: 25, used: 0, plan: null, resetsAt: null };
  const cache = new HarnessQuotaCache(async () => ++calls === 2 ? credits : null, () => now);
  assert.equal(await cache.read(60_000), null);
  now = 60_000;
  assert.deepEqual(await Promise.all([cache.read(60_000), cache.read(60_000)]), [credits, credits]);
  assert.equal(calls, 2);
  cache.invalidate();
  await drain();
  assert.equal(await cache.read(60_000), null);
});

async function quotaHost(root, plugin) {
  const agent = { id: 's', status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session: { header: { cwd: root }, snapshotEvents: () => [], requestHeader: () => undefined } };
  const ctx = new Context();
  await ctx.plugin(Typert);
  ctx.provide('llm', { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}), async *stream() {} });
  ctx.provide('sessionController', { async resolveAgent() { return { agent }; }, async prompt() {}, async fork() {}, async selectModel() {}, updateQueue() {} });
  ctx.provide('sessions', { async flush() {} }); ctx.provide('agents', { get: () => agent }); ctx.provide('userQuestions', {});
  ctx.provide('attachments', { admitPromptContent: async content => content }); ctx.provide('fileUploads', {});
  await ctx.plugin({ inject: ['llm', ...inject], apply: plugin });
  return ctx;
}

test('AgentOne 重启后显示上次推送的额度，不把查询误报的 0% 当真；过期归零，换组织或无记录时不显示', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentone-restart-'));
  let account = 'tenant_a', probe = { plan: 'max', credits: { usedPercent: 0, periodType: 'five_hour', productUsage: [{ product: '7-day window', usagePercent: 0 }] } };
  const adapter = { isInstalled: () => true, inspect: async () => ({ status: 'unavailable' }), inspectAccount: async () => probe, async close() {} };
  const meta = { label: 'AgentOne', kind: 'claude-code' };
  const start = async work => {
    const ctx = await quotaHost(root, scope => { new HarnessService(scope, root, { aione: adapter, plain: adapter }, undefined, { aione: { ...meta, quotaAccount: async () => account }, plain: meta }); });
    const h = ctx.harness;
    const read = async harness => { await h.bindings.write({ version: 1, sessionId: 's', harness, cwd: root, locked: true }); return h.quota({ sessionId: 's' }); };
    try { await work(h, read); } finally { await ctx.fiber.dispose(); }
  };
  const push = (h, five, resetsAt) => h.runner.accountChanged('aione', { credits: { usedPercent: five, periodType: 'five_hour', resetsAt, productUsage: [{ product: '7-day window', usagePercent: 2, resetsAt: '2099-01-02T00:00:00.000Z' }] } });
  const settle = () => new Promise(resolve => setTimeout(resolve, 50));
  try {
    await start(async (h, read) => {
      assert.equal(await read('aione'), null, '从未收到推送时不显示误报的 0%');
      assert.deepEqual(percentages(await read('plain')), [0, 0], '其他 Harness 的 0% 照常显示');
      push(h, 16, '2099-01-01T00:00:00.000Z'); await settle();
      h.harnessQuota('aione').invalidate(); await settle();
      assert.deepEqual(percentages(await read('aione')), [16, 2], '首轮结束后即显示推送值');
    });
    await start(async (h, read) => {
      const quota = await read('aione');
      assert.deepEqual(quota.windows.map(window => [window.id, window.usedPercent, window.resetsAt]),
        [['five_hour', 16, '2099-01-01T00:00:00.000Z'], ['product:7-day window', 2, '2099-01-02T00:00:00.000Z']]);
      assert.equal(quota.plan, 'max');
      push(h, 90, '2000-01-01T00:00:00.000Z'); await settle();
    });
    await start(async (_h, read) => assert.deepEqual(percentages(await read('aione')), [0, 2], '停机期间已重置的窗口归零，另一窗口保留'));
    account = 'tenant_b';
    await start(async (_h, read) => assert.equal(await read('aione'), null, '不显示另一组织的额度'));
    account = 'tenant_a'; probe = { credits: { usedPercent: 33, periodType: 'five_hour', resetsAt: '2099-01-01T00:00:00.000Z' } };
    await start(async (_h, read) => assert.deepEqual(percentages(await read('aione')), [33], '查询带重置时间时以查询为准'));
    probe = { credits: { usedPercent: 0, periodType: 'five_hour' } };
    await writeFile(join(root, 'pushed-quotas.json'), '{broken');
    await start(async (h, read) => { assert.equal(await read('aione'), null, '记录损坏按无记录处理');
      push(h, 20, '2099-01-01T00:00:00.000Z'); await settle(); });
    await start(async (_h, read) => assert.deepEqual(percentages(await read('aione')), [20], '损坏的记录会被新推送覆盖'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('只有 aione 命令按其当前组织保存额度', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentone-wiring-')), previous = process.env.HOME;
  process.env.HOME = root;
  try {
    const custom = (id, command) => ({ id, command, kind: 'claude-code' });
    const ctx = await quotaHost(root, scope => applyHost(scope, Config({ root, customHarnesses: [custom('a', '/opt/bin/aione'), custom('b', 'reclaude')] })));
    try {
      assert.equal(await ctx.harness.metaOf('a').quotaAccount(), undefined, '读不到组织时不猜测');
      await mkdir(join(root, '.local/share/agentone'), { recursive: true });
      await writeFile(join(root, '.local/share/agentone/config.json'), JSON.stringify({ activeTenant: 'tenant_a' }));
      assert.equal(await ctx.harness.metaOf('a').quotaAccount(), 'tenant_a');
      assert.equal(ctx.harness.metaOf('b').quotaAccount, undefined);
    } finally { await ctx.fiber.dispose(); }
  } finally { if (previous === undefined) delete process.env.HOME; else process.env.HOME = previous; await rm(root, { recursive: true, force: true }); }
});
