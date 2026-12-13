import { test } from 'node:test';
import assert from 'node:assert/strict';

test('工作流默认手动、审批不跳步，拒绝空步骤和错误时间', async () => {
  const { flowTemplate, nextDaily } = await import('../dist/dsh.js');
  const flow = flowTemplate.parse({name:'检查',steps:[{text:'测试'}, {text:'处理结果', approval:true}]});
  assert.equal(flow.trigger,'manual');
  assert.equal(flow.steps[1].approval,true);
  assert.throws(()=>flowTemplate.parse({...flow,steps:[{text:'  '}]}));
  assert.throws(()=>flowTemplate.parse({...flow,trigger:'daily',time:'24:03'}));
  const now = new Date(2026, 10, 1, 10, 20);
  assert.equal(nextDaily('09:00', now.getTime()), new Date(2026, 10, 2, 9).getTime());
});

test('工作流只推进自己的轮次，失败后等待恢复，完成不会再次触发自己', async () => {
  const { Workflows } = await import('../dist/dsh.js');
  const sent = [];
  let saved = [];
  const flows = new Workflows(async () => [], async rows => { saved = structuredClone(rows); },
    async (session, id, text) => { sent.push({session, id, text}); });
  await flows.edit('s', 'add', undefined, {name:'验证', trigger:'completed',steps:[{text:'检查'},{text:'确认',approval:true}]});
  assert.equal(sent.length,0);
  await flows.end('s', 'completed', [], false);
  assert.equal(sent.length,1);
  await flows.end('s', 'completed', ['another'], false);
  assert.equal(sent.length,1);
  await flows.end('s', 'failed', [sent[0].id], false);
  assert.equal(saved[0].status,'failed');
  await flows.edit('s','resume',saved[0].id);
  await flows.end('s','completed',[sent[1].id],false);
  assert.equal(saved[0].status,'approval');
  await flows.edit('s','approve',saved[0].id);
  assert.equal(sent[2].text,'确认');
  await flows.end('s','completed',[sent[2].id],false);
  assert.equal(saved[0].status,'done');
  assert.equal(sent.length,3);
  flows.stop();
});

test('同会话的测试失败工作流串行，暂停不重放，重启不补发中断的请求', async () => {
  const { Workflows } = await import('../dist/dsh.js');
  let rows = [];
  const sent = [];
  const restore = () => new Workflows(async () => structuredClone(rows), async items => { rows = structuredClone(items); },
    async (session, rpc, text) => { sent.push({session,rpc,text}); });
  let flows = restore();
  for (const name of ['a', 'b']) await flows.edit('s','add',undefined,{ name,trigger:'testFailed',steps:[{text:name}] },'codex');
  await flows.end('s','completed',[],false);
  assert.equal(sent.length,0);
  await flows.end('s','failed',[],true);
  assert.deepEqual(sent.map(r=>r.text),['a']);
  await flows.end('s','completed',[sent[0].rpc],false);
  assert.deepEqual(sent.map(r=>r.text),['a','b']);
  flows.stop();
  flows = restore();
  const after = await flows.edit('s','list');
  assert.equal(after[1].status,'failed');
  await flows.edit('s','pause',after[0].id);
  await flows.end('s','failed',[],true);
  assert.equal(sent.length,2);
  await flows.edit('s','resume',after[0].id);
  assert.equal(sent.length,2);
  await flows.end('s','failed',[],true);
  assert.equal(sent.length,3);
  flows.stop();
});

test('请求未写入日志就失败的步骤也会结束；同一检查先失败后通过不算测试失败', async () => {
  const { HarnessService } = await import('../dist/dsh.js');
  const ended = [];
  let checks = [];
  const service = {
    flows: { edit: async () => [{}], end: async (...args) => { ended.push(args); } },
    bindings: { reports: async () => [{ turn: 2, checks }] },
    ctx: { agents: { get: () => undefined } },
    runner: { unsent: new Map([['s', [{ turn: 1, rpc: 'old' }, { turn: 2, rpc: 'workflow-x' }]]]) },
  };
  const session = { id: 's', snapshotEvents: () => [
    { seq: 0, type: 'turn/start', data: { turn: 2 } }, { seq: 1, type: 'turn/end', data: { turn: 2, reason: { kind: 'error' } } }] };
  checks = [{ name: 'npm test', code: 1 }, { name: 'npm test', code: 0 }];
  await HarnessService.prototype.onWorkflowTurn.call(service, session, 2, 'error');
  assert.deepEqual(ended[0], ['s', 'error', ['workflow-x'], false]);
  checks = [{ name: 'npm test', code: 0 }, { name: 'npm run check', code: 2 }];
  await HarnessService.prototype.onWorkflowTurn.call(service, session, 2, 'completed');
  assert.equal(ended[1][3], true);
});

test('保存失败只让本次操作报错，之后的操作恢复正常', async () => {
  const { Workflows } = await import('../dist/dsh.js');
  let fail = true;
  const flows = new Workflows(async () => [], async () => { if (fail) { fail = false; throw new Error('disk full'); } }, async () => {});
  await assert.rejects(flows.edit('s', 'add', undefined, { name: 'a', steps: [{ text: 'x' }] }, 'codex'), /disk full/);
  assert.equal((await flows.edit('s', 'list')).length, 1);
  flows.stop();
});

test('轮次在写入用户消息前失败时记下请求编号，已写入日志的消息不记', async () => {
  const { DshRunner } = await import('../dist/dsh-runner.js');
  const runner = { unsent: new Map(), start: async () => { throw new Error('只读会话无法确认只读权限，已停止'); } };
  const message = (id, rpcId) => ({ id, source: { kind: 'user', rpcId } });
  const agent = { id: 's', session: { snapshotEvents: () => [{ type: 'user/message', data: message('m1', 'logged') }] } };
  await assert.rejects(DshRunner.prototype.run.call(runner, { agent, turn: 3, messages: [message('m1', 'logged'), message('m2', 'review-1')] }, {}), /只读/);
  assert.deepEqual(runner.unsent.get('s'), [{ turn: 3, rpc: 'review-1' }]);
});
