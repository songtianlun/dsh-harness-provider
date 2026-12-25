import { test } from 'node:test';
import assert from 'node:assert/strict';

test('只为限额失败和明确的未来重置时间提供续跑，不猜测时间', async () => {
  const { limitReset } = await import('../dist/dsh-runner.js');
  const windows = [{ usedPercent: 100, resetsAt: '2030-01-01T00:00:00Z' }];
  const now = Date.parse('2029-12-31T23:00:00Z');
  assert.equal(limitReset('Usage limit reached', windows, now), now + 3600000);
  assert.equal(limitReset('connection reset', windows, now), undefined);
  assert.equal(limitReset('Usage limit reached', [{usedPercent: 99, resetsAt: windows[0].resetsAt}], now), undefined);
  assert.equal(limitReset('Usage limit reached', [...windows, {usedPercent: 100, resetsAt: null}], now), undefined);
  assert.equal(limitReset('Usage limit reached', windows, now + 3600001), undefined);
});

test('续跑授权只使用一次，取消后不发送，切换账号后失效', async () => {
  const { HarnessService } = await import('../dist/dsh.js');
  const sent = [];
  const limits = new Map(), accountStatuses = new Map([['codex',{kind:'account',account:{email:'a'}}]]);
  const service = {
    accountStatuses, runner: { limits, cancelLimit(id) {clearTimeout(limits.get(id)?.timer);limits.delete(id);} },
    ctx:{sessionController:{prompt:async request => sent.push(request)}},
    bindings:{read:async()=>({nativeRef:{},harness:'codex'})},resumeDelayMs:()=>0,
    loadedAgent:async()=>({}),hasPendingRequest:()=>false,hasActiveWork:()=>false,
    quota:async()=>({kind:'windows',windows:[{usedPercent:100,resetsAt:new Date(Date.now()+20).toISOString()}]})
  };
  const run = action => HarnessService.prototype.continuation.call(service,{sessionId:'s',action});
  for (const mode of ['cancel', 'account', 'send']) {
    limits.set('s',{harness:'codex',message:'Usage limit reached'});
    await run('schedule');
    await run('schedule');
    if (mode === 'cancel') {
      // Cancelling drops the plan but keeps the failure, so it can be planned again.
      assert.equal((await run('cancel')).scheduled, false);
      assert.equal((await run('read')).scheduled, false);
      assert.equal((await run('schedule')).scheduled, true);
      assert.equal((await run('cancel')).scheduled, false);
    }
    if (mode === 'account') accountStatuses.set('codex',{kind:'account',account:{email:'b'}});
    await new Promise(resolve=>setTimeout(resolve,60));
    assert.equal(sent.length,mode === 'send' ? 1 : 0);
  }
});

test('识别 Antigravity 的额度文案，直接用报错里的 Resets in 计算恢复时间', async () => {
  const { limitReset, messageReset, isLimitMessage } = await import('../dist/dsh-runner.js');
  const message = '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h40m40s.';
  const failedAt = Date.parse('2030-01-01T00:00:00Z');
  assert.equal(isLimitMessage(message), true);
  assert.equal(messageReset(message, failedAt), failedAt + (2 * 3600 + 40 * 60 + 40) * 1000);
  assert.equal(messageReset('quota exceeded, resets in 3 hours 5 minutes', 0), (3 * 3600 + 5 * 60) * 1000);
  assert.equal(messageReset('quota exceeded', 0), undefined);
  // The stated reset wins over the quota windows, and is clamped to now once it has passed.
  assert.equal(limitReset(message, [], failedAt + 1000, failedAt), failedAt + 9640000);
  assert.equal(limitReset(message, [], failedAt + 99999999, failedAt), failedAt + 99999999);
  assert.equal(isLimitMessage('The tests are passing now.'), false);
});

test('报错自带恢复时间时不探测额度，续跑时间为恢复时间加等待时长', async () => {
  const { HarnessService } = await import('../dist/dsh.js');
  const limits = new Map();
  let probed = false;
  const service = {
    accountStatuses: new Map(), runner: { limits, cancelLimit(id) { clearTimeout(limits.get(id)?.timer); limits.delete(id); } },
    ctx: { sessionController: { prompt: async () => {} } },
    bindings: { read: async () => ({ nativeRef: {}, harness: 'antigravity' }) }, resumeDelayMs: () => 300000,
    loadedAgent: async () => ({}), hasPendingRequest: () => false, hasActiveWork: () => false,
    quota: async () => { probed = true; return null; },
  };
  const failedAt = Date.now();
  limits.set('s', { harness: 'antigravity', message: 'Individual quota reached. Resets in 1h0m0s.', failedAt });
  const state = await HarnessService.prototype.continuation.call(service, { sessionId: 's', action: 'schedule' });
  assert.equal(probed, false);
  assert.equal(state.scheduled, true);
  assert.equal(state.at, failedAt + 3600000 + 300000);
  assert.equal((await HarnessService.prototype.continuation.call(service, { sessionId: 's', action: 'cancel' })).scheduled, false);
});
