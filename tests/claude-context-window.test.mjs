import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SessionReports } from '../node_modules/@agentclientprotocol/claude-agent-acp/dist/v2/reports.js';

test('Claude ACP v2 reads the window for a model without a 1m name suffix', async () => {
  const reports = new SessionReports({
    sessionId: 'session',
    logger: { log() {}, error() {} },
    promptSuggestions: { meta: false, update: false },
    emit() {},
    clientTitle() {},
    titledSession: () => undefined,
    isBusy: () => false,
    compact() {},
  });
  reports.query = { getContextUsage: async () => ({ rawMaxTokens: 1_000_000 }) };
  reports.seedContextWindow('claude-opus-5-5', undefined);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reports.contextWindow, 1_000_000);
  assert.equal(reports.contextWindowAuthoritative, true);
});
