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
    bindings:{read:async()=>({nativeRef:{},harness:'codex'})},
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
