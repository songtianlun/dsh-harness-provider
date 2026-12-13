import { test } from 'node:test';
import assert from 'node:assert/strict';

test('报告只识别实际执行的测试命令，不从文字或组合命令猜测通过', async () => {
  const { testEvidence } = await import('../dist/dsh-runner.js');
  assert.equal(testEvidence({ type:'commandExecution', command:'echo npm test', exitCode:0 }), undefined);
  assert.equal(testEvidence({ type:'commandExecution', command:'npm test || true', exitCode:0 }), undefined);
  assert.deepEqual(testEvidence({type:'commandExecution', command:'npm run check',exitCode:1}), {name:'npm run check', code:1});
  assert.deepEqual(testEvidence({type:'commandExecution', command:'node --test tests/a.mjs'}), {name:'node --test', code:null});
});
