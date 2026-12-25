import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { stubPrimitives } from './primitives.mjs';
import { chromium, expect } from '@playwright/test';
import { AcpAdapter, modelRef } from '../dist/acp-adapter.js';
import { defaultSettings } from '../dist/settings.js';

test('AcpAdapter 允许 Antigravity 以 plan 模式打开只读讨论并启用 sandbox，仍拒绝未授权或错误权限', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-agy-acp-discuss-'));
  const script = join(root, 'agy-peer.mjs');
  const log = join(root, 'log.jsonl');
  await writeFile(script, `
import { agent, ndJsonStream } from '${import.meta.resolve('@agentclientprotocol/sdk/unstable')}';
import { appendFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
const note = value => appendFileSync(${JSON.stringify(log)}, JSON.stringify(value) + '\\n');
let mode = 'default', sandbox = false, model = 'gemini-4-neon-high';
const configOptions = () => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }, { value: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash (Low)' }] },
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode, options: [{ value: 'default', name: 'Standard' }, { value: 'plan', name: 'Plan Mode' }] },
  { id: 'sandbox', name: 'Sandbox', category: 'security', type: 'boolean', currentValue: sandbox },
];
agent({ name: 'agy-fixture' })
  .onRequest('initialize', () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } }, authMethods: [] }))
  .onRequest('session/new', () => ({ sessionId: 'agy-session', configOptions: configOptions() }))
  .onRequest('session/set_config_option', ({ params }) => {
    note({ set: params });
    if (params.configId === 'mode') mode = params.value;
    if (params.configId === 'sandbox') sandbox = params.value;
    if (params.configId === 'model') model = params.value;
    return { configOptions: configOptions() };
  })
  .onRequest('session/close', () => ({}))
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
`);
  await chmod(script, 0o755);
  let launches = 0;
  const adapter = new AcpAdapter({
    environment: {},
    profile: { harnessId: 'antigravity', spawn: env => { launches++; return { command: process.execPath, args: [script], env }; } },
  });
  try {
    // 未授权或讨论权限不匹配时不能启动进程
    for (const hints of [{ permissionModeId: 'blocked' }, { discussion: true }, { discussion: true, permissionModeId: 'default' }]) {
      const denied = await adapter.open({ kind: 'create', cwd: root, ...hints });
      assert.equal(denied.ok, false, JSON.stringify(hints));
    }
    assert.equal(launches, 0);

    // 讨论会话以 plan 模式打开时，设置 mode=plan 并开启 sandbox=true
    const opened = await adapter.open({ kind: 'create', cwd: root, discussion: true, permissionModeId: 'plan', model: modelRef('gemini-3.8-flash'), thinkingOptionId: 'low' });
    assert.equal(opened.ok, true, opened.ok ? '' : opened.error.message);
    assert.equal(opened.value.initialState.effectivePermissionModeId, 'plan');
    assert.equal(opened.value.initialState.effectiveModel.id, 'gemini-3.8-flash');
    assert.equal(opened.value.initialState.effectiveThinkingOptionId, 'low');
    assert.equal(opened.value.initialState.configValues.sandbox, true);
    const sets = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line).set);
    assert.ok(sets.some(entry => entry.configId === 'model' && entry.value === 'gemini-3.8-flash-low'));
    assert.ok(sets.some(entry => entry.configId === 'mode' && entry.value === 'plan'));
    assert.ok(sets.some(entry => entry.configId === 'sandbox' && entry.value === true && entry.type === 'boolean'));
    await opened.value.close();
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Antigravity 将复合模型选项拆分为模型与推理强度，并支持实时切换和旧模型 ID 兼容', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-agy-split-'));
  const script = join(root, 'agy-split-peer.mjs');
  const log = join(root, 'log.jsonl');
  await writeFile(script, `
import { agent, ndJsonStream } from '${import.meta.resolve('@agentclientprotocol/sdk/unstable')}';
import { appendFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
const note = value => appendFileSync(${JSON.stringify(log)}, JSON.stringify(value) + '\\n');
let mode = 'default', model = 'gemini-4-neon-high';
const configOptions = () => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [
    { value: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    { value: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
    { value: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
    { value: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
    { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
    { value: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
    { value: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
    { value: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
  ] },
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode, options: [{ value: 'default', name: 'Standard' }, { value: 'plan', name: 'Plan Mode' }] },
];
agent({ name: 'agy-split-fixture' })
  .onRequest('initialize', () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } }, authMethods: [] }))
  .onRequest('session/new', () => ({ sessionId: 'agy-split', configOptions: configOptions() }))
  .onRequest('session/set_config_option', ({ params }) => {
    note({ set: params });
    if (params.configId === 'mode') mode = params.value;
    if (params.configId === 'model') model = params.value;
    return { configOptions: configOptions() };
  })
  .onRequest('session/close', () => ({}))
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
`);
  await chmod(script, 0o755);
  const adapter = new AcpAdapter({
    environment: {},
    profile: { harnessId: 'antigravity', spawn: env => ({ command: process.execPath, args: [script], env }) },
  });
  try {
    const inspected = await adapter.inspect({ cwd: root });
    assert.equal(inspected.status, 'ready');
    assert.equal(inspected.capabilities.configuration.selectThinkingOption, true);
    assert.deepEqual(inspected.catalog.models.map(m => [m.ref.id, m.label, m.supportedThinkingOptionIds, m.defaultThinkingOptionId]), [
      ['gemini-4-neon', 'Gemini 4 Neon', ['low', 'medium', 'high', 'xhigh'], 'high'],
      ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', [], undefined],
      ['claude-opus-5-5', 'Claude Opus 5.5', ['low', 'medium', 'high'], 'low'],
    ]);
    assert.deepEqual(inspected.catalog.thinkingOptions.map(o => o.id), ['low', 'medium', 'high', 'xhigh']);
    assert.equal(inspected.catalog.defaultModel?.id, 'gemini-4-neon');
    assert.equal(inspected.catalog.defaultThinkingOptionId, 'high');

    // 打开时组合基础模型与强度，实时切换强度与模型映射回底层复合 ID
    const opened = await adapter.open({ kind: 'create', cwd: root, permissionModeId: 'default', model: modelRef('gemini-4-neon'), thinkingOptionId: 'xhigh' });
    assert.equal(opened.ok, true, opened.ok ? '' : opened.error.message);
    const session = opened.value;
    assert.equal(session.initialState.effectiveModel.id, 'gemini-4-neon');
    assert.equal(session.initialState.resolvedModelLabel, 'Gemini 4 Neon');
    assert.equal(session.initialState.effectiveThinkingOptionId, 'xhigh');

    // 切到不支持 xhigh 的 Claude Opus 5.5 时回退到该模型默认强度
    assert.equal((await session.execute({ type: 'model.select', model: modelRef('claude-opus-5-5') })).ok, true);
    assert.equal((await session.execute({ type: 'thinking.select', thinkingOptionId: 'high' })).ok, true);
    // 不支持的强度被拒绝
    assert.equal((await session.execute({ type: 'thinking.select', thinkingOptionId: 'xhigh' })).ok, false);
    // 无强度的模型可正常选择且拒绝强度切换
    assert.equal((await session.execute({ type: 'model.select', model: modelRef('gemini-pro-orchestrator-neon') })).ok, true);
    assert.equal((await session.execute({ type: 'thinking.select', thinkingOptionId: 'high' })).ok, false);
    await session.close();

    // 旧版已保存的原始复合模型 ID 仍能无损打开并归一化
    const legacy = await adapter.open({ kind: 'create', cwd: root, permissionModeId: 'default', model: modelRef('gemini-4-neon-medium') });
    assert.equal(legacy.ok, true, legacy.ok ? '' : legacy.error.message);
    assert.equal(legacy.value.initialState.effectiveModel.id, 'gemini-4-neon');
    assert.equal(legacy.value.initialState.effectiveThinkingOptionId, 'medium');
    await legacy.value.close();

    const modelSets = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line).set).filter(s => s.configId === 'model').map(s => s.value);
    assert.deepEqual(modelSets, ['gemini-4-neon-xhigh', 'claude-opus-5-5-low', 'claude-opus-5-5-high', 'gemini-pro-orchestrator-neon', 'gemini-4-neon-medium']);
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('派发模型选择器支持 Antigravity，且设置页在桌面与手机均无横向溢出', async () => {
  const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
  const nodePaths = [dirname(dirname(require.resolve('react/package.json'))), dirname(dirname(require.resolve('react-dom/package.json')))];
  const bundle = await build({
    stdin: {
      contents: `${await readFile('src/client.tsx', 'utf8')}
import { createRoot } from 'react-dom/client';
document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
const initial = ${JSON.stringify(defaultSettings())};
window.writes = [];
function App() {
  const [snapshot, setSnapshot] = useState({ status: 'ready', value: initial, writable: true, user: {} });
  const form = {
    set: async (field, value) => {
      window.writes.push([field, value]);
      setSnapshot(current => ({ ...current, value: { ...current.value, [field]: value }, user: { ...current.user, [field]: value } }));
      return true;
    },
    unset: async field => {
      setSnapshot(current => ({ ...current, value: { ...current.value, [field]: initial[field] }, user: {} }));
      return true;
    },
  };
  const catalog = {
    models: [
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', resolved: null, thinkingOptionIds: ['low', 'medium', 'high', 'xhigh'] },
      { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', resolved: null, thinkingOptionIds: [] },
    ],
    defaultModel: { id: 'gemini-4-neon', label: 'Gemini 4 Neon', resolved: null },
    thinkingOptions: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }, { id: 'xhigh', label: 'XHigh' }],
    defaultThinkingOptionId: 'high', permissionModes: [], defaultPermissionModeId: null, configOptions: [], error: null,
  };
  return <>
    <HarnessSettingsSection useHarnessSettings={pick => pick(snapshot)} form={form} t={key => zh[key] ?? key} />
    <div id="pick-host"><DispatchPick harness="antigravity" pick={{}} load={async () => catalog} disabled={false} onChange={() => {}} t={key => zh[key] ?? key} /></div>
  </>;
}
createRoot(document.querySelector('#root')).render(<App />);`,
      resolveDir: resolve('src'), loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', nodePaths, logLevel: 'warning',
    plugins: [stubPrimitives],
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<style>:root{--dsw-alias-label-primary:#eee;--dsw-alias-label-secondary:#bbb;--dsw-alias-label-tertiary:#999;--dsw-alias-border-l2:#333;--dsw-alias-border-l4:#555;--dsw-alias-bg-layer-3:#29292c;--dsw-alias-interactive-bg-hover:#262629;--dsw-specific-menu:#2c2c30}body{margin:24px;background:#1b1b1b;color:#eee;font:14px sans-serif}</style><div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });

    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `overflow at ${width}px`);
    }

    const pickChip = page.locator('#pick-host button.hp-chip');
    assert.equal((await pickChip.textContent()).trim(), '默认');
    await pickChip.click();
    await page.waitForFunction(() => document.querySelector('#pick-host .hp-cell-value')?.textContent === '默认 · Gemini 4 Neon', undefined, { timeout: 5000 });
    assert.deepEqual(await page.locator('#pick-host .hp-cell-label').allTextContents(), ['模型', '强度']);
    assert.deepEqual(await page.locator('#pick-host .hp-cell-value').allTextContents(), ['默认 · Gemini 4 Neon', '默认 · 高']);
  } finally {
    await browser.close();
  }
});

test('Antigravity 账户额度默认优先展示 Gemini 5 小时窗口并在面板保留其余分组', async () => {
  const { antigravityAccountSnapshot } = await import('../dist/acp-profiles.js');
  const { accountQuota } = await import('../dist/dsh.js');
  const raw = [
    'Gemini Models\tWeekly Limit Remaining\t93%\t2026-11-30T09:50:04Z',
    'Gemini Models\tFive Hour Limit Remaining\t74%\t2026-11-23T14:50:04Z',
    'Claude and GPT models\tWeekly Limit Remaining\t46%\t2026-11-30T10:26:13Z',
    'Claude and GPT models\tFive Hour Limit Remaining\t0%\t2026-11-23T15:26:13Z',
    'Gemini 4 Argon\tGemini 4 Argon Weekly Limit\t94%\t2026-11-30T10:27:15Z',
  ].join('\n');
  const account = antigravityAccountSnapshot(raw);
  assert.equal(account.credits.label, 'Gemini Models · Five Hour Limit');
  assert.equal(account.credits.periodType, 'five_hour');
  assert.equal(account.credits.usedPercent, 26);
  assert.equal(account.credits.resetsAt, '2026-11-23T14:50:04Z');
  assert.deepEqual(account.credits.productUsage.map(item => item.product), [
    'Gemini Models · Weekly Limit',
    'Claude and GPT models · Weekly Limit',
    'Claude and GPT models · Five Hour Limit',
    'Gemini 4 Argon · Gemini 4 Argon Weekly Limit',
  ]);
  const quota = accountQuota(account, 'antigravity');

  const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
  const nodePaths = [dirname(dirname(require.resolve('react/package.json'))), dirname(dirname(require.resolve('react-dom/package.json')))];
  const bundle = await build({
    stdin: {
      contents: `${await readFile('src/client.tsx', 'utf8')}
import { createRoot } from 'react-dom/client';
document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
const t = (key, params = {}) => Object.entries(params).reduce((text, [name, value]) => text.replaceAll('{' + name + '}', value), zh[key] ?? key);
createRoot(document.querySelector('#root')).render(<QuotaChip quota={${JSON.stringify(quota)}} t={t} />);`,
      resolveDir: resolve('src'), loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', nodePaths, logLevel: 'warning',
    plugins: [stubPrimitives],
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const chip = page.locator('.hp-chip');
    assert.equal((await chip.textContent()).trim(), 'Gemini 5 小时 74%');
    await chip.click();
    assert.deepEqual(await page.locator('.hp-panel-title').allTextContents(), [
      'Gemini 5 小时',
      'Gemini 本周',
      'Claude / GPT 本周',
      'Claude / GPT 5 小时',
      'Gemini 4 Argon 本周',
    ]);
  } finally {
    await browser.close();
  }
});

test('Antigravity 原生 agy acp 透传进展反馈系统提示、流式过程事件、工具映射、原生模型强度与恢复轮次一致性', async () => {
  const { antigravityProfile } = await import('../dist/acp-profiles.js');
  const root = await mkdtemp(join(tmpdir(), 'dsh-agy-native-acp-'));
  const script = join(root, 'native-agy-peer.mjs');
  const log = join(root, 'log.jsonl');
  const historyFile = join(root, 'history.jsonl');
  await writeFile(script, `
import { agent, ndJsonStream } from '${import.meta.resolve('@agentclientprotocol/sdk/unstable')}';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
const note = value => appendFileSync(${JSON.stringify(log)}, JSON.stringify(value) + '\\n');
const saveHistory = update => appendFileSync(${JSON.stringify(historyFile)}, JSON.stringify(update) + '\\n');
const loadHistory = () => existsSync(${JSON.stringify(historyFile)}) ? readFileSync(${JSON.stringify(historyFile)}, 'utf8').trim().split('\\n').filter(Boolean).map(line => JSON.parse(line)) : [];
let mode = 'default', model = 'gemini-4-neon', effort = 'high';
const availableModels = [
  { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
  { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
  { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
  { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
  { modelId: 'gemini-4-argon-low', name: 'Gemini 4 Argon (Low)' },
  { modelId: 'gemini-4-argon-medium', name: 'Gemini 4 Argon (Medium)' },
  { modelId: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' },
  { modelId: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
  { modelId: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)' },
];
const effortOpts = () => model === 'gemini-4-neon'
  ? [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra' }]
  : model === 'gemini-4-argon'
    ? [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }]
    : [];
const configOptions = () => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [
    { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
    { value: 'gemini-4-argon', name: 'Gemini 4 Argon' },
    { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
    { value: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)' },
  ] },
  ...(effortOpts().length ? [{ id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: effort, options: effortOpts() }] : []),
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode, options: [
    { value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' },
  ] },
];
const conn = agent({ name: 'Antigravity ACP Server' })
  .onRequest('initialize', () => ({
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, sessionCapabilities: { load: {}, close: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } },
    authMethods: [],
  }))
  .onRequest('session/new', ({ params }) => {
    note({ newMeta: params._meta });
    return { sessionId: 'agy-native-1', models: { availableModels, currentModelId: 'gemini-4-neon-high' }, configOptions: configOptions() };
  })
  .onRequest('session/load', async ({ params }) => {
    note({ loadMeta: params._meta });
    for (const update of loadHistory()) await conn.client.notify('session/update', { sessionId: params.sessionId, update });
    return { sessionId: params.sessionId, models: { availableModels, currentModelId: 'gemini-4-neon-high' }, configOptions: configOptions() };
  })
  .onRequest('session/set_config_option', ({ params }) => {
    note({ set: params });
    if (params.configId === 'model') {
      model = params.value;
      const allowed = effortOpts().map(o => o.value);
      if (allowed.length && !allowed.includes(effort)) effort = allowed[allowed.length - 1];
    }
    if (params.configId === 'thought_level') effort = params.value;
    if (params.configId === 'mode') mode = params.value;
    return { configOptions: configOptions() };
  })
  .onRequest('session/prompt', async ({ params }) => {
    const promptText = params.prompt.filter(b => b.type === 'text').map(b => b.text).join('');
    saveHistory({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: promptText } });
    const send = async update => {
      if (update.sessionUpdate !== 'agent_thought_chunk' && update.sessionUpdate !== 'usage_update') saveHistory(update);
      await conn.client.notify('session/update', { sessionId: params.sessionId, update });
    };
    await send({ sessionUpdate: 'usage_update', used: 1200, size: 1048576 });
    await send({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先检查文件并执行命令。' } });
    await send({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '先查看 package.json 并运行检查命令。' } });
    await send({ sessionUpdate: 'tool_call', toolCallId: 'c-read', name: 'read_file', kind: 'read', status: 'in_progress', title: 'File package.json', locations: [{ path: '/repo/package.json' }], rawInput: { Path: '/repo/package.json', StartLine: 5, EndLine: 14 } });
    await send({ sessionUpdate: 'tool_call_update', toolCallId: 'c-read', name: 'read_file', kind: 'read', status: 'completed', rawOutput: { output: '{"version":"0.2.8"}' } });
    await send({ sessionUpdate: 'tool_call', toolCallId: 'c-cmd', name: 'run_command', kind: 'execute', status: 'in_progress', title: 'echo ok', rawInput: { CommandLine: 'echo ok', toolSummary: '输出验证文本' } });
    await send({ sessionUpdate: 'tool_call_update', toolCallId: 'c-cmd', name: 'run_command', kind: 'execute', status: 'completed', rawOutput: { output: 'ok\\n', exit_code: 0 } });
    await send({ sessionUpdate: 'tool_call', toolCallId: 'c-edit', name: 'edit_file', kind: 'edit', status: 'in_progress', title: 'Edit a.ts', rawInput: { Path: '/repo/a.ts', Target: 'old', Replacement: 'new' } });
    await send({ sessionUpdate: 'tool_call_update', toolCallId: 'c-edit', name: 'edit_file', kind: 'edit', status: 'completed', rawOutput: { output: 'edited' } });
    await send({ sessionUpdate: 'tool_call', toolCallId: 'c-write', name: 'write_file', kind: 'edit', status: 'in_progress', title: 'Write b.ts', rawInput: { Path: '/repo/b.ts', Content: 'export const b = 1;' } });
    await send({ sessionUpdate: 'tool_call_update', toolCallId: 'c-write', name: 'write_file', kind: 'edit', status: 'completed', rawOutput: { output: 'written' } });
    await send({ sessionUpdate: 'tool_call', toolCallId: 'c-web', name: 'search_web', kind: 'search', status: 'in_progress', title: 'Search docs', rawInput: { query: 'dsh harness' } });
    await send({ sessionUpdate: 'tool_call_update', toolCallId: 'c-web', name: 'search_web', kind: 'search', status: 'completed', rawOutput: { output: 'results' } });
    await send({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已完成全部检查。' } });
    return { stopReason: 'end_turn', usage: { inputTokens: 1000, outputTokens: 80, cachedReadTokens: 200, cachedWriteTokens: 0 } };
  })
  .onRequest('session/close', () => ({}))
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
`);
  await chmod(script, 0o755);
  const base = antigravityProfile(defaultSettings, {});
  const adapter = new AcpAdapter({
    environment: {},
    profile: { ...base, spawn: env => ({ command: process.execPath, args: [script], env }) },
  });
  try {
    // 1. 原生拆分目录按模型列出各自支持的推理强度，不误拆 gpt-oss-120b-medium
    const inspected = await adapter.inspect({ cwd: root });
    assert.equal(inspected.status, 'ready');
    assert.deepEqual(inspected.catalog.models.map(m => [m.ref.id, m.supportedThinkingOptionIds]), [
      ['gemini-4-neon', ['low', 'medium', 'high', 'xhigh']],
      ['gemini-4-argon', ['low', 'medium', 'high']],
      ['gemini-pro-orchestrator-neon', []],
      ['gpt-oss-120b-medium', []],
    ]);

    // 2. 打开会话（带旧复合模型 ID 归一化 + 宿主说明），验证 sessionMeta 与流式过程事件
    const opened = await adapter.open({
      kind: 'create', cwd: root, permissionModeId: 'default',
      model: modelRef('gemini-4-neon-medium'), instructions: '\n\n[HOST-INSTR]',
    });
    assert.equal(opened.ok, true, opened.ok ? '' : opened.error.message);
    const session = opened.value;
    assert.equal(session.initialState.effectiveModel.id, 'gemini-4-neon');
    assert.equal(session.initialState.effectiveThinkingOptionId, 'medium');

    // 切到无 thought_level 的 orchestrator 不应误把 gpt-oss-120b-medium 当复合目录拆开
    assert.equal((await session.execute({ type: 'model.select', model: modelRef('gemini-pro-orchestrator-neon') })).ok, true);
    assert.equal(session.inspect().catalog.models.some(m => m.ref.id === 'gpt-oss-120b-medium'), true);
    assert.equal((await session.execute({ type: 'model.select', model: modelRef('gemini-4-neon') })).ok, true);

    const events = [];
    const reader = (async () => {
      for await (const out of session.outputs) {
        if (out.kind === 'event') events.push(out.event);
      }
    })();
    const started = await session.execute({ type: 'turn.start', turnId: 'dsh:test:1', input: [{ type: 'text', text: '检查项目状态' }] });
    assert.equal(started.ok, true);
    while (!events.some(e => e.type === 'turn.completed')) await new Promise(r => setTimeout(r, 15));

    const completedItems = events.filter(e => e.type === 'item.completed').map(e => e.snapshot.item);
    assert.equal(completedItems[0].type, 'reasoning');
    assert.match(completedItems[0].text, /先检查文件/);
    assert.equal(completedItems[1].type, 'agentMessage');
    assert.equal(completedItems[1].text, '先查看 package.json 并运行检查命令。');
    const readItem = completedItems.find(i => i.type === 'toolExecution' && i.toolName === 'read');
    assert.deepEqual(readItem.arguments, { file_path: '/repo/package.json', offset: 5, limit: 10 });
    const cmdItem = completedItems.find(i => i.type === 'commandExecution');
    assert.equal(cmdItem.command, 'echo ok');
    assert.equal(cmdItem.description, '输出验证文本');
    assert.equal(cmdItem.exitCode, 0);
    const editItem = completedItems.find(i => i.type === 'toolExecution' && i.toolName === 'edit');
    assert.deepEqual(editItem.arguments, { file_path: '/repo/a.ts', old_string: 'old', new_string: 'new' });
    const writeItem = completedItems.find(i => i.type === 'toolExecution' && i.toolName === 'write');
    assert.deepEqual(writeItem.arguments, { file_path: '/repo/b.ts', content: 'export const b = 1;' });
    const webItem = completedItems.find(i => i.type === 'toolExecution' && i.toolName === 'web_search');
    assert.deepEqual(webItem.arguments, { queries: ['dsh harness'] });
    assert.equal(completedItems.at(-1).type, 'agentMessage');
    assert.equal(completedItems.at(-1).text, '已完成全部检查。');

    const usageEvent = events.filter(e => e.type === 'session.usage.changed').at(-1);
    assert.equal(usageEvent.usage.contextWindowTokens, 1048576);
    assert.equal(usageEvent.usage.outputTokens, 80);

    const liveTurnKey = events.find(e => e.type === 'turn.completed').nativeTurnRef.nativeTurnKey;
    const nativeRef = session.initialState.nativeRef;
    await session.close();
    await reader;

    // 3. 关掉再恢复会话后，轮次标识必须与实时轮次一致，且 session/new 与 session/load 均传入进展反馈系统提示
    const resumed = await adapter.open({ kind: 'resume', cwd: root, nativeRef, permissionModeId: 'default' });
    assert.equal(resumed.ok, true, resumed.ok ? '' : resumed.error.message);
    const snapshot = await resumed.value.readSnapshot();
    assert.equal(snapshot.ok, true, snapshot.ok ? '' : snapshot.error.message);
    assert.equal(snapshot.value.turns.length, 1);
    assert.equal(snapshot.value.turns[0].nativeTurnRef.nativeTurnKey, liveTurnKey);
    await resumed.value.close();

    const notes = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const newMeta = notes.filter(n => n.newMeta).at(-1)?.newMeta;
    assert.match(newMeta?.antigravity?.systemPrompt?.append ?? '', /\[DSH 进展反馈\][\s\S]*\[HOST-INSTR\]/);
    const loadMeta = notes.find(n => n.loadMeta)?.loadMeta;
    assert.match(loadMeta?.antigravity?.systemPrompt?.append ?? '', /\[DSH 进展反馈\]/);
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Antigravity 旧绑定中的自动模式在当前 agy 不提供时回退到默认模式，未知模式仍被拒绝', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-agy-auto-fallback-'));
  const script = join(root, 'agy-no-auto-peer.mjs');
  const log = join(root, 'log.jsonl');
  await writeFile(script, `
import { agent, ndJsonStream } from '${import.meta.resolve('@agentclientprotocol/sdk/unstable')}';
import { appendFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
const note = value => appendFileSync(${JSON.stringify(log)}, JSON.stringify(value) + '\\n');
let mode = 'default';
const configOptions = () => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [
    { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
  ] },
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode, options: [
    { value: 'default', name: 'Default' },
    { value: 'accept-edits', name: 'Accept edits' },
    { value: 'plan', name: 'Plan' },
  ] },
];
agent({ name: 'agy-no-auto' })
  .onRequest('initialize', () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { load: {}, close: {} } }, authMethods: [] }))
  .onRequest('session/new', () => ({ sessionId: 'agy-no-auto-1', configOptions: configOptions() }))
  .onRequest('session/load', () => ({ sessionId: 'agy-no-auto-1', configOptions: configOptions() }))
  .onRequest('session/set_config_option', ({ params }) => {
    note({ set: params });
    if (params.configId === 'mode') mode = params.value;
    return { configOptions: configOptions() };
  })
  .onRequest('session/close', () => ({}))
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
`);
  await chmod(script, 0o755);
  const adapter = new AcpAdapter({
    environment: {},
    profile: { harnessId: 'antigravity', spawn: env => ({ command: process.execPath, args: [script], env }) },
  });
  try {
    const opened = await adapter.open({ kind: 'create', cwd: root, permissionModeId: 'auto' });
    assert.equal(opened.ok, true, opened.ok ? '' : opened.error.message);
    assert.equal(opened.value.initialState.effectivePermissionModeId, 'default');
    const nativeRef = opened.value.initialState.nativeRef;
    await opened.value.close();

    const resumed = await adapter.open({ kind: 'resume', cwd: root, nativeRef, permissionModeId: 'auto' });
    assert.equal(resumed.ok, true, resumed.ok ? '' : resumed.error.message);
    assert.equal(resumed.value.initialState.effectivePermissionModeId, 'default');
    await resumed.value.close();

    const sets = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line).set);
    assert.ok(sets.some(entry => entry.configId === 'mode' && entry.value === 'default'));
    assert.equal((await adapter.open({ kind: 'create', cwd: root, permissionModeId: 'unknown-mode' })).ok, false);
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Antigravity 支持五档权限选择、原生模式实时切换、工具审批与跳过审批重启切换', async () => {
  const { antigravityProfile } = await import('../dist/acp-profiles.js');
  // 1. spawn 参数：仅 bypassPermissions 传 --dangerously-skip-permissions，讨论传 --sandbox，其余无额外标志
  const base = antigravityProfile(defaultSettings, {});
  assert.deepEqual(base.spawn({ AGY_BIN: 'agy' }).args, ['acp', '--stdio']);
  assert.deepEqual(base.spawn({ AGY_BIN: 'agy', DSH_PERMISSION_MODE: 'auto' }).args, ['acp', '--stdio']);
  assert.deepEqual(base.spawn({ AGY_BIN: 'agy', DSH_PERMISSION_MODE: 'bypassPermissions' }).args, ['acp', '--stdio', '--dangerously-skip-permissions']);
  assert.deepEqual(base.spawn({ AGY_BIN: 'agy', DSH_DISCUSSION_READ_ONLY: '1', DSH_PERMISSION_MODE: 'bypassPermissions' }).args, ['acp', '--stdio', '--sandbox']);

  const root = await mkdtemp(join(tmpdir(), 'dsh-agy-perm-'));
  const script = join(root, 'agy-perm-peer.mjs');
  const log = join(root, 'log.jsonl');
  await writeFile(script, `
import { agent, ndJsonStream } from '${import.meta.resolve('@agentclientprotocol/sdk/unstable')}';
import { appendFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
const note = value => appendFileSync(${JSON.stringify(log)}, JSON.stringify(value) + '\\n');
note({ spawn: { modeEnv: process.env.DSH_PERMISSION_MODE ?? null, discussion: process.env.DSH_DISCUSSION_READ_ONLY ?? null } });
let mode = 'default', model = 'gemini-4-neon';
const configOptions = () => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [
    { value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
  ] },
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode, options: [
    { value: 'default', name: 'Default' },
    { value: 'accept-edits', name: 'Accept edits' },
    { value: 'auto', name: 'Auto' },
    { value: 'plan', name: 'Plan' },
  ] },
];
const conn = agent({ name: 'Antigravity Perm Fixture' })
  .onRequest('initialize', () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { load: {}, close: {} } }, authMethods: [] }))
  .onRequest('session/new', () => ({ sessionId: 'agy-perm-1', configOptions: configOptions() }))
  .onRequest('session/load', ({ params }) => ({ sessionId: params.sessionId, configOptions: configOptions() }))
  .onRequest('session/set_config_option', async ({ params }) => {
    note({ set: params });
    if (params.configId === 'mode') mode = params.value;
    if (params.configId === 'model') model = params.value;
    await conn.client.notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: mode } });
    return { configOptions: configOptions() };
  })
  .onRequest('session/prompt', async ({ params }) => {
    const decision = await conn.client.request('session/request_permission', {
      sessionId: params.sessionId,
      toolCall: { toolCallId: 'cmd-1', name: 'run_command', kind: 'execute', status: 'pending', title: 'echo ok', rawInput: { CommandLine: 'echo ok' } },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
    });
    note({ decision });
    await conn.client.notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done:' + decision.outcome.optionId } } });
    return { stopReason: 'end_turn' };
  })
  .onRequest('session/close', () => ({}))
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
`);
  await chmod(script, 0o755);
  const adapter = new AcpAdapter({
    environment: {},
    profile: { ...base, spawn: env => ({ command: process.execPath, args: [script], env }) },
  });
  try {
    // 2. inspect 暴露原生 4 档 + bypassPermissions（dangerous: true）
    const inspected = await adapter.inspect({ cwd: root });
    assert.equal(inspected.status, 'ready');
    assert.deepEqual(inspected.permissionModes.modes.map(m => [m.id, !!m.dangerous]), [
      ['default', false], ['accept-edits', false], ['auto', false], ['plan', false], ['bypassPermissions', true],
    ]);
    const skip = inspected.permissionModes.modes.find(mode => mode.id === 'bypassPermissions');
    assert.equal(skip?.label, '跳过审批');
    assert.equal(skip?.description, '以 --dangerously-skip-permissions 启动 agy：文件修改、命令和 MCP 工具调用都会自动批准，不再询问。下次启动 agy 进程时生效。');

    // 3. 拒绝 blocked 与未知权限模式
    assert.equal((await adapter.open({ kind: 'create', cwd: root, permissionModeId: 'blocked' })).ok, false);
    assert.equal((await adapter.open({ kind: 'create', cwd: root, permissionModeId: 'unknown-mode' })).ok, false);

    // 4. 以 auto 打开、实时切换 accept-edits -> default（不重启），并在 default 下走通工具审批
    const opened = await adapter.open({ kind: 'create', cwd: root, permissionModeId: 'auto' });
    assert.equal(opened.ok, true, opened.ok ? '' : opened.error.message);
    const session = opened.value;
    assert.equal(session.initialState.effectivePermissionModeId, 'auto');
    assert.equal((await session.execute({ type: 'permissionMode.select', permissionModeId: 'accept-edits' })).ok, true);
    assert.equal((await session.execute({ type: 'permissionMode.select', permissionModeId: 'default' })).ok, true);

    const output = session.outputs[Symbol.asyncIterator]();
    assert.equal((await session.execute({ type: 'turn.start', turnId: 'dsh:perm:1', input: [{ type: 'text', text: 'run' }] })).ok, true);
    let interaction;
    while (!interaction) {
      const next = await output.next();
      assert.equal(next.done, false);
      if (next.value.kind === 'interaction') interaction = next.value.interaction;
    }
    assert.equal(interaction.type, 'approval');
    assert.equal(interaction.title, 'echo ok');
    assert.equal((await session.execute({ type: 'interaction.respond', interactionId: interaction.interactionId, response: { type: 'approval', actionId: 'allow' } })).ok, true);
    for (;;) {
      const next = await output.next();
      if (next.done || (next.value.kind === 'event' && next.value.event.type === 'turn.completed')) break;
    }

    // 5. 切换到 bypassPermissions 会关闭当前进程以便下次带 --dangerously-skip-permissions 启动
    assert.equal((await session.execute({ type: 'permissionMode.select', permissionModeId: 'bypassPermissions' })).ok, true);
    let ended = false;
    for (;;) { const next = await output.next(); if (next.done) { ended = true; break; } }
    assert.equal(ended, true, '切入跳过审批必须关闭旧进程');

    // 6. 以 bypassPermissions 恢复会话后，切换模型不会把有效权限覆盖回 default；切回 auto 再次关闭进程
    const resumed = await adapter.open({ kind: 'resume', cwd: root, nativeRef: session.initialState.nativeRef, permissionModeId: 'bypassPermissions' });
    assert.equal(resumed.ok, true, resumed.ok ? '' : resumed.error.message);
    assert.equal(resumed.value.initialState.effectivePermissionModeId, 'bypassPermissions');
    assert.equal((await resumed.value.execute({ type: 'model.select', model: modelRef('gemini-4-carbon') })).ok, true);
    assert.equal(resumed.value.inspect().permissionModes.defaultModeId, 'bypassPermissions');
    const out2 = resumed.value.outputs[Symbol.asyncIterator]();
    assert.equal((await resumed.value.execute({ type: 'permissionMode.select', permissionModeId: 'auto' })).ok, true);
    let ended2 = false;
    for (;;) { const next = await out2.next(); if (next.done) { ended2 = true; break; } }
    assert.equal(ended2, true, '切出跳过审批必须关闭旧进程');

    const entries = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const spawns = entries.filter(e => e.spawn).map(e => e.spawn);
    assert.equal(spawns.at(-1).modeEnv, 'bypassPermissions');
    assert.equal(spawns.at(-2).modeEnv, null);
    assert.equal(entries.find(e => e.decision)?.decision.outcome.optionId, 'allow');
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Antigravity 前端权限菜单展示五档中文与英文选项，并支持连续切换权限与模型', async () => {
  const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
  const nodePaths = [dirname(dirname(require.resolve('react/package.json'))), dirname(dirname(require.resolve('react-dom/package.json')))];
  const bundle = await build({
    stdin: {
      contents: `import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
${await readFile('src/client.tsx', 'utf8')}
window.__AgyPermTest = { React, useState, createRoot, HarnessPermission, zh, en, styles };`,
      resolveDir: resolve('src'), loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', nodePaths, logLevel: 'warning',
    plugins: [stubPrimitives],
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent('<style>body{margin:0;padding:300px 40px 40px;display:flex;gap:48px}</style><div id="root"></div>');
    await page.addScriptTag({ content: 'window.require = () => ({});\n' + bundle.outputFiles[0].text });
    await page.evaluate(() => {
      const { React, createRoot, HarnessPermission, zh, en, styles } = window.__AgyPermTest;
      document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
      const modes = [
        { id: 'default', label: 'Default', dangerous: false },
        { id: 'accept-edits', label: 'Accept edits', dangerous: false },
        { id: 'auto', label: 'Auto', dangerous: false },
        { id: 'plan', label: 'Plan', dangerous: false },
        { id: 'bypassPermissions', label: '跳过审批', dangerous: true },
      ];
      let permission = 'auto';
      const listeners = new Set();
      window.__picked = [];
      const props = (dict) => ({
        sessionId: 's-agy', locked: false,
        useSessions: sel => sel({ byId: { 's-agy': { running: false } } }),
        read: async () => ({ harness: 'antigravity', locked: false, model: null, thinking: null, permission, configs: {}, linked: [], linkedPaths: [], editableTurns: [], rewindableTurns: [], recoveryRequired: false, fileRewindPending: false }),
        models: async () => ({ models: [], defaultModel: null, thinkingOptions: [], defaultThinkingOptionId: null, permissionModes: modes, defaultPermissionModeId: 'default', configOptions: [], error: null }),
        selectPermission: async (_id, next) => { permission = next; window.__picked.push(next); listeners.forEach(fn => fn()); return { harness: 'antigravity', locked: false, model: null, thinking: null, permission, configs: {}, linked: [], linkedPaths: [], editableTurns: [], rewindableTurns: [], recoveryRequired: false, fileRewindPending: false }; },
        subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
        t: key => dict[key] ?? key,
      });
      createRoot(document.querySelector('#root')).render(
        React.createElement('div', null,
          React.createElement('div', { id: 'zh-seat' }, React.createElement(HarnessPermission, props(zh))),
          React.createElement('div', { id: 'en-seat' }, React.createElement(HarnessPermission, props(en))),
        )
      );
    });
    const zhChip = page.locator('#zh-seat button.hp-chip');
    await expect(zhChip).toContainText('自动');
    await zhChip.click();
    assert.deepEqual(await page.locator('#zh-seat [role="menuitemradio"] .hp-option-name').allTextContents(), ['默认', '接受编辑', '自动', '计划模式', '跳过审批']);
    await expect(page.locator('#zh-seat [role="menuitemradio"]', { hasText: '跳过审批' }).locator('.hp-option-hint')).toHaveText('以 --dangerously-skip-permissions 启动 agy：文件修改、命令和 MCP 工具调用都会自动批准，不再询问。下次启动 agy 进程时生效。');
    await page.locator('#zh-seat [role="menuitemradio"]', { hasText: '接受编辑' }).click();
    await expect(zhChip).toContainText('接受编辑');

    const enChip = page.locator('#en-seat button.hp-chip');
    await expect(enChip).toContainText('Accept edits');
    await enChip.click();
    assert.deepEqual(await page.locator('#en-seat [role="menuitemradio"] .hp-option-name').allTextContents(), ['Default', 'Accept edits', 'Auto mode', 'Plan mode', 'Skip approvals']);
    await expect(page.locator('#en-seat [role="menuitemradio"]', { hasText: 'Skip approvals' }).locator('.hp-option-hint')).toHaveText('Starts agy with --dangerously-skip-permissions: file edits, commands, and MCP tool calls are approved automatically without prompting. Takes effect on the next agy process start.');
    await page.locator('#en-seat [role="menuitemradio"]', { hasText: 'Default' }).click();
    await expect(zhChip).toContainText('默认');
    assert.deepEqual(await page.evaluate(() => window.__picked), ['accept-edits', 'default']);
  } finally {
    await browser.close();
  }
});
