import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

async function probeAuthStatus(payload, exitCode = 0) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-claude-auth-'));
  const cli = join(dir, 'claude');
  await writeFile(cli, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(payload).replace(/'/g, "'\\''")}'\nexit ${exitCode}\n`);
  await chmod(cli, 0o755);
  const child = spawn(process.execPath, ['dist/claude-agent-acp.mjs'], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...process.env, CLAUDE_CODE_EXECUTABLE: cli, CLAUDE_AGENT_ACP_PROTOCOL: 'v2' },
  });
  try {
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 2, info: { name: 'test', version: '1.0.0' }, capabilities: {} } }) + '\n');
    while (true) {
      const next = await lines.next();
      assert.equal(next.done, false);
      const message = JSON.parse(next.value);
      if (message.method === '_auth/status_update') return message.params?.authStatus;
    }
  } finally {
    child.kill();
    await rm(dir, { recursive: true, force: true });
  }
}

test('claude-agent-acp 将无订阅类型的已登录 OAuth（API Usage Billing）识别为已登录', { timeout: 15000 }, async () => {
  const oauthToken = await probeAuthStatus({
    loggedIn: true,
    authMethod: 'oauth_token',
    apiProvider: 'firstParty',
  });
  assert.equal(oauthToken?.kind, 'account');
  assert.equal(oauthToken?.label, 'Claude subscription');
  assert.equal(oauthToken?.detail, 'OAuth token');

  const consoleOauth = await probeAuthStatus({
    loggedIn: true,
    authMethod: 'claude.ai',
    apiProvider: 'firstParty',
    email: 'billing@example.com',
  });
  assert.equal(consoleOauth?.kind, 'account');
  assert.equal(consoleOauth?.label, 'Claude');
  assert.equal(consoleOauth?.detail, 'claude.ai');
  assert.equal(consoleOauth?.account?.email, 'billing@example.com');
});

test('claude-agent-acp 对未登录与订阅登录保持原有判定', { timeout: 15000 }, async () => {
  const loggedOut = await probeAuthStatus({
    loggedIn: false,
    authMethod: 'none',
    apiProvider: 'firstParty',
  }, 1);
  assert.deepEqual(loggedOut, { kind: 'none', label: 'Not logged in' });

  const subscribed = await probeAuthStatus({
    loggedIn: true,
    authMethod: 'claude.ai',
    apiProvider: 'firstParty',
    subscriptionType: 'max',
    email: 'a@example.com',
  });
  assert.deepEqual(subscribed, {
    kind: 'account',
    label: 'Claude Max',
    account: { plan: 'max', email: 'a@example.com' },
  });
});
