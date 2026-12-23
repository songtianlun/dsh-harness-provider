import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';
import { stubPrimitives } from './primitives.mjs';
import { chromium, expect } from '@playwright/test';
import { Context, Service } from '@deepseek-ai/cordis';
import Typert from '@deepseek-ai/dsh-typert-registry';
import { HarnessService, inject } from '../dist/dsh.js';
import { Config, defaultSettings } from '../dist/settings.js';

test('内置 Harness 改名在名称目录和选择列表中生效，隐藏只移除选择入口，已绑定会话照常使用', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-builtin-harnesses-')), ctx = new Context();
  const agents = {};
  const agent = id => agents[id] ??= { id, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session: { header: { cwd: root }, snapshotEvents: () => [] } };
  class Commands extends Service {
    constructor(ctx) { super(ctx, 'sessionController'); }
    async resolveAgent(id) { return { agent: agent(id) }; }
    async prompt() {} async fork() {} async selectModel() {} updateQueue() {}
  }
  let settings = { ...defaultSettings(), defaultHarness: 'antigravity' };
  const adapter = { async close() {} };
  try {
    await ctx.plugin(Typert); await ctx.plugin(Commands);
    ctx.provide('agents', { get: agent }); ctx.provide('sessions', {}); ctx.provide('userQuestions', {});
    ctx.provide('attachments', {}); ctx.provide('fileUploads', {});
    await ctx.plugin({ inject, apply(scope) { new HarnessService(scope, root, { codex: adapter, 'claude-code': adapter, antigravity: adapter }, () => settings); } });
    const h = ctx.harness;
    const labels = async () => Object.fromEntries((await h.harnessCatalog({})).map(item => [item.id, item.label]));
    assert.deepEqual(await labels(), { dsh: 'DSH 原生', codex: 'Codex', 'claude-code': 'Claude Code', antigravity: 'Antigravity' }, '未配置时保持默认名称');

    assert.equal((await h.state({ sessionId: 'bound' })).harness, 'antigravity');
    settings = { ...settings, builtinHarnesses: { dsh: { label: '原生' }, 'claude-code': { label: ' Claude ' }, codex: { label: '  ' }, antigravity: { hidden: true } } };
    assert.deepEqual(await labels(), { dsh: '原生', codex: 'Codex', 'claude-code': 'Claude', antigravity: 'Antigravity' }, '改名去掉首尾空格，空白名称回落默认，隐藏项仍有名称供已绑定会话显示');
    assert.deepEqual(await h.availableHarnesses({}), ['dsh', 'codex', 'claude-code'], '隐藏项不再出现在选择列表');
    assert.deepEqual(await h.managedHarnesses({}), [{ id: 'dsh', label: '原生' }, { id: 'codex', label: 'Codex' }, { id: 'claude-code', label: 'Claude' }, { id: 'antigravity', label: 'Antigravity' }],
      '其他插件的受控会话选项不受隐藏影响，只跟随改名');
    const bound = await h.state({ sessionId: 'bound' });
    assert.equal(bound.harness, 'antigravity', '隐藏前已绑定的会话保持原 Harness');
    assert.deepEqual(bound.availableHarnesses, ['dsh', 'codex', 'claude-code']);

    assert.equal((await h.state({ sessionId: 'hidden-default' })).harness, 'dsh', '默认 Harness 被隐藏时新会话使用第一个可见项');
    settings = { ...settings, builtinHarnesses: { ...settings.builtinHarnesses, dsh: { hidden: true } } };
    assert.deepEqual(await h.availableHarnesses({}), ['codex', 'claude-code']);
    assert.equal((await h.state({ sessionId: 'hidden-native' })).harness, 'codex', 'DSH 原生也被隐藏时回落到第一个可见的外部 Harness');
    settings = { ...settings, defaultHarness: 'last' };
    await h.bindings.writeDefaults({});
    assert.equal((await h.state({ sessionId: 'no-history' })).harness, 'codex', '没有上次选择时按 DSH 原生处理，它被隐藏同样回落');

    settings = { ...settings, builtinHarnesses: { dsh: { hidden: true }, codex: { hidden: true }, 'claude-code': { hidden: true }, antigravity: { hidden: true } } };
    assert.deepEqual(await h.availableHarnesses({}), ['dsh'], '全部隐藏时保留 DSH 原生，选择列表不会为空');
  } finally { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('内置 Harness 校验显示名称和隐藏开关', () => {
  assert.deepEqual(Config({ builtinHarnesses: { codex: { label: 'Codex CLI', hidden: true } } }).builtinHarnesses.get().codex, { label: 'Codex CLI', hidden: true });
  assert.throws(() => Config({ builtinHarnesses: { codex: { hidden: 'yes' } } }));
});

test('自定义 Harness 的页面覆盖改名称和显示，YAML 名称随目录返回，内置 id 的覆盖无效', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-custom-overrides-')), ctx = new Context();
  const agents = {};
  const agent = id => agents[id] ??= { id, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session: { header: { cwd: root }, snapshotEvents: () => [] } };
  class Commands extends Service {
    constructor(ctx) { super(ctx, 'sessionController'); }
    async resolveAgent(id) { return { agent: agent(id) }; }
    async prompt() {} async fork() {} async selectModel() {} updateQueue() {}
  }
  let settings = { ...defaultSettings(), defaultHarness: 'ducx' };
  const adapter = { async close() {} };
  try {
    await ctx.plugin(Typert); await ctx.plugin(Commands);
    ctx.provide('agents', { get: agent }); ctx.provide('sessions', {}); ctx.provide('userQuestions', {});
    ctx.provide('attachments', {}); ctx.provide('fileUploads', {});
    await ctx.plugin({ inject, apply(scope) { new HarnessService(scope, root, { codex: adapter, ducx: adapter }, () => settings,
      { ducx: { label: '百度 Codex', kind: 'codex', dshModels: true } }); } });
    const h = ctx.harness;
    const yaml = { label: '百度 Codex' };
    assert.deepEqual((await h.harnessCatalog({})).slice(1), [{ id: 'codex', label: 'Codex', kind: 'codex' }, { id: 'ducx', label: '百度 Codex', kind: 'codex', custom: yaml }],
      '只有自定义项附带 YAML 原值');
    assert.equal((await h.state({ sessionId: 'bound' })).harness, 'ducx');

    settings = { ...settings, customHarnessOverrides: { ducx: { label: ' 内网 Codex ', hidden: true }, codex: { label: '不该生效', hidden: true } } };
    assert.deepEqual((await h.harnessCatalog({})).slice(1), [{ id: 'codex', label: 'Codex', kind: 'codex' }, { id: 'ducx', label: '内网 Codex', kind: 'codex', custom: yaml }],
      '覆盖名称去掉首尾空格；YAML 原值不变；内置 id 写在 customHarnessOverrides 里不生效');
    assert.deepEqual(await h.availableHarnesses({}), ['dsh', 'codex'], '隐藏的自定义项不进选择列表，内置 Codex 不受影响');
    assert.deepEqual((await h.managedHarnesses({})).map(item => item.label), ['DSH 原生', 'Codex', '内网 Codex'], '受控会话选项不受隐藏影响，只跟随改名');
    assert.equal((await h.state({ sessionId: 'bound' })).harness, 'ducx', '已绑定会话保持原 Harness');
    assert.equal((await h.state({ sessionId: 'fresh' })).harness, 'dsh', '默认的自定义 Harness 被隐藏时新会话使用第一个可见项');
  } finally { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('旧版配置残留的颜色与页面开关不再校验，配置照常加载', () => {
  assert.doesNotThrow(() => Config({ customHarnessOverrides: { ducx: { label: 'X', color: 'red', hidden: true, dshModels: false, oneApiQuota: true } } }));
  assert.doesNotThrow(() => Config({ customHarnesses: [{ id: 'ducx', kind: 'codex', command: 'ducx', color: 'red' }] }));
});

test('设置面板可改名、清空恢复默认、隐藏内置 Harness，保存后选择器随即显示新名称', async () => {
  const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
  const bundle = await build({ stdin: { contents: await readFile('src/client.tsx', 'utf8') + `
import {createRoot} from 'react-dom/client';
document.head.append(Object.assign(document.createElement('style'), {textContent: styles}));
const initial = ${JSON.stringify(defaultSettings())};
const NAMES = {dsh: 'DSH 原生', codex: 'Codex', 'claude-code': 'Claude Code', antigravity: 'Antigravity'};
window.writes = [];
window.server = {builtinHarnesses: {}, installed: ['dsh', 'codex', 'claude-code', 'antigravity'], reads: 0};
// The host side: names and choices follow the saved settings, as HarnessService computes them.
const loadHarnessCatalog = async () => { window.server.reads++; return Object.entries(NAMES).map(([id, label]) => ({id, kind: id, label: window.server.builtinHarnesses[id]?.label || label})); };
const loadAvailableHarnesses = async () => window.server.installed.filter(id => !window.server.builtinHarnesses[id]?.hidden);
function App() {
  const [snapshot, setSnapshot] = useState({status: 'ready', value: initial, writable: true, user: {}});
  const form = {set: async (field, value) => { window.writes.push([field, value]); if (field === 'builtinHarnesses') window.server.builtinHarnesses = value;
    setSnapshot(current => ({...current, value: {...current.value, [field]: value}, user: {...current.user, [field]: value}})); return true; },
    unset: async field => { if (field === 'builtinHarnesses') window.server.builtinHarnesses = initial.builtinHarnesses;
      setSnapshot(current => ({...current, value: {...current.value, [field]: initial[field]}, user: {}})); return true; }};
  const t = (key, params = {}) => (zh[key] ?? key).replace(/\\{(\\w+)\\}/g, (_, name) => params[name]);
  const idle = async () => null;
  const base = {locked: false, model: null, thinking: null, permission: null, configs: {}, linked: [], linkedPaths: [], recoveryRequired: false, rewindRecoveryToken: null, rewindableTurns: [], editableTurns: [], supersededTurns: []};
  // Each switcher reads its session once, before any settings change: what follows must come from the shared lists.
  const read = async id => ({...base, harness: id === 'bound' ? 'antigravity' : 'dsh', availableHarnesses: await loadAvailableHarnesses(), harnessCatalog: await loadHarnessCatalog()});
  const useSessions = pick => pick({byId: {fresh: {running: false, blank: true, retainedBy: {mainView: 1}}, bound: {running: false, blank: false, retainedBy: {mainView: 1}}}});
  const switcher = id => <div id={'composer-' + id} style={{paddingTop: 140}}><HarnessSelect sessionId={id} useSessions={useSessions} read={read} select={async () => null}
    quota={idle} viewing={idle} modelProvider={() => null} changed={() => {}} subscribe={() => () => {}} secretStatus={idle} answerSecret={idle} recover={idle} confirmRewind={idle} t={t} /></div>;
  return <div>
    <div id="settings"><HarnessSettingsSection useHarnessSettings={pick => pick(snapshot)} form={form} loadHarnessCatalog={loadHarnessCatalog} loadAvailableHarnesses={loadAvailableHarnesses} t={t} /></div>
    {switcher('fresh')}{switcher('bound')}
  </div>;
}
createRoot(document.querySelector('#root')).render(<App />);
`, resolveDir: resolve('src'), loader: 'tsx' }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
  alias: { react: require.resolve('react'), 'react/jsx-runtime': require.resolve('react/jsx-runtime'), 'react-dom': require.resolve('react-dom'), 'react-dom/client': require.resolve('react-dom/client') },
  plugins: [stubPrimitives] });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.setContent('<style>:root{--dsw-alias-label-primary:#eee;--dsw-alias-label-secondary:#bbb;--dsw-alias-label-tertiary:#999;--dsw-alias-border-l2:#333;--dsw-alias-border-l4:#555;--dsw-alias-bg-layer-3:#29292c;--dsw-alias-border-l3:#555;--dsw-alias-brand-primary:#4d6bfe;--dsw-alias-label-primary-foreground:#fff;--dsw-alias-interactive-bg-hover:#2c2c30;--dsw-specific-menu:#3a3a3f}body{margin:24px;background:#1b1b1b;color:#eee;font:14px sans-serif}</style><div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const row = page.locator('.hp-set-row').filter({ hasText: '内置 Harness' });
    await expect(row).toHaveCount(1).catch(error => { throw new Error(`${error.message}\npage errors: ${errors.join('\n')}`); });
    await expect(row.locator('.hp-set-builtin-name')).toHaveText(['DSH 原生', 'Codex', 'Claude Code', 'Antigravity', 'Pi', 'OpenCode', 'WorkBuddy', 'Devin']);
    const name = label => row.getByRole('textbox', { name: `${label} 显示名称`, exact: true });
    const shown = label => row.getByRole('switch', { name: `在选择列表中显示 ${label}`, exact: true });
    const last = () => page.evaluate(() => window.writes.at(-1));
    const defaultMenu = async () => {
      await page.getByRole('button', { name: '新会话默认 Harness', exact: true }).click();
      const items = await page.getByRole('menu', { name: '新会话默认 Harness' }).getByRole('menuitemradio').allTextContents();
      await page.keyboard.press('Escape');
      return items;
    };
    await expect(name('Claude Code')).toHaveAttribute('placeholder', 'Claude Code');

    await name('Claude Code').fill('Claude');
    await name('Claude Code').press('Enter');
    assert.deepEqual(await last(), ['builtinHarnesses', { 'claude-code': { label: 'Claude' } }]);
    await name('DSH 原生').fill('原生');
    await name('DSH 原生').press('Enter');
    await shown('Antigravity').click();
    assert.deepEqual(await last(), ['builtinHarnesses', { 'claude-code': { label: 'Claude' }, dsh: { label: '原生' }, antigravity: { hidden: true } }]);
    await expect.poll(defaultMenu).toEqual(['沿用上次选择', '原生', 'Codex', 'Claude']);
    await expect(shown('Antigravity')).toHaveAttribute('aria-checked', 'false');
    // The composer switchers follow without reading their sessions again; a session on the hidden Harness keeps it.
    const menu = async id => {
      const chip = page.locator(`#composer-${id} button.hp-chip`);
      await chip.click();
      const items = await page.locator(`#composer-${id} [role="menuitemradio"]`).allTextContents();
      await chip.click();
      return items;
    };
    await expect.poll(() => menu('fresh')).toEqual(['原生', 'Codex', 'Claude']);
    await expect(page.locator('#composer-fresh button.hp-chip')).toHaveText('原生');
    await expect(page.locator('#composer-bound button.hp-chip')).toHaveText('Antigravity');
    assert.deepEqual(await menu('bound'), ['原生', 'Codex', 'Claude', 'Antigravity']);

    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${width}px 下不应出现横向滚动`);
      for (const box of await row.getByRole('switch').evaluateAll(items => items.map(item => item.getBoundingClientRect().right)))
        assert.ok(box <= width, `${width}px 下开关不应被裁切`);
      await mkdir('.cache', { recursive: true });
      await row.screenshot({ path: resolve(`.cache/builtin-harnesses-${width === 390 ? 'mobile' : 'desktop'}.png`) });
    }

    await name('Claude Code').fill('');
    await name('Claude Code').blur();
    await shown('Antigravity').click();
    await name('DSH 原生').fill(' ');
    await name('DSH 原生').press('Enter');
    assert.deepEqual(await last(), ['builtinHarnesses', {}], '清空名称、重新显示后不留下任何配置');
    await expect.poll(defaultMenu).toEqual(['沿用上次选择', 'DSH 原生', 'Codex', 'Claude Code', 'Antigravity']);

    // "Reset" goes through unset, not this editor's save: names and choices still follow.
    await name('Codex').fill('Codex CLI');
    await name('Codex').press('Enter');
    await expect.poll(() => menu('fresh')).toEqual(['DSH 原生', 'Codex CLI', 'Claude Code', 'Antigravity']);
    await row.getByRole('button', { name: '恢复默认' }).click();
    await expect(name('Codex')).toHaveValue('');
    await expect.poll(() => menu('fresh')).toEqual(['DSH 原生', 'Codex', 'Claude Code', 'Antigravity']);

    // Only Codex is still offered: its switch cannot hide the last choice.
    await page.evaluate(() => { window.server.installed = ['dsh', 'codex']; });
    await shown('DSH 原生').click();
    await expect(shown('Codex')).toBeDisabled();
    await expect(shown('Claude Code')).toBeEnabled();
  } finally { await browser.close(); }
});

test('设置面板只维护自定义 Harness 的名称和显示，圆点沿用底座颜色，只保存与 YAML 不同的值，名称框随宽度伸展并与开关同行', async () => {
  const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
  const bundle = await build({ stdin: { contents: await readFile('src/client.tsx', 'utf8') + `
import {createRoot} from 'react-dom/client';
document.head.append(Object.assign(document.createElement('style'), {textContent: styles}));
// An older version saved a color and the two switches here; the next edit drops them.
const legacy = {ducx: {color: '#112233', dshModels: false, oneApiQuota: true}};
const initial = {...${JSON.stringify(defaultSettings())}, customHarnessOverrides: legacy};
const YAML = {label: '百度 Codex'};
window.writes = [];
window.server = {customHarnessOverrides: legacy};
const loadHarnessCatalog = async () => { const o = window.server.customHarnessOverrides.ducx ?? {};
  return [{id: 'dsh', kind: 'dsh', label: 'DSH 原生'}, {id: 'codex', kind: 'codex', label: 'Codex'}, {id: 'claude-code', kind: 'claude-code', label: 'Claude Code'}, {id: 'antigravity', kind: 'antigravity', label: 'Antigravity'},
    {id: 'ducx', kind: 'codex', label: o.label || YAML.label, custom: YAML}]; };
const loadAvailableHarnesses = async () => ['dsh', 'codex', 'claude-code', 'antigravity', 'ducx'].filter(id => !(id === 'ducx' && window.server.customHarnessOverrides.ducx?.hidden));
function App() {
  const [snapshot, setSnapshot] = useState({status: 'ready', value: initial, writable: true, user: {}});
  const form = {set: async (field, value) => { window.writes.push([field, value]); if (field === 'customHarnessOverrides') window.server.customHarnessOverrides = value;
    setSnapshot(current => ({...current, value: {...current.value, [field]: value}, user: {...current.user, [field]: value}})); return true; }, unset: async () => true};
  const t = (key, params = {}) => (zh[key] ?? key).replace(/\\{(\\w+)\\}/g, (_, name) => params[name]);
  return <HarnessSettingsSection useHarnessSettings={pick => pick(snapshot)} form={form} loadHarnessCatalog={loadHarnessCatalog} loadAvailableHarnesses={loadAvailableHarnesses} t={t} />;
}
createRoot(document.querySelector('#root')).render(<App />);
`, resolveDir: resolve('src'), loader: 'tsx' }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
  alias: { react: require.resolve('react'), 'react/jsx-runtime': require.resolve('react/jsx-runtime'), 'react-dom': require.resolve('react-dom'), 'react-dom/client': require.resolve('react-dom/client') },
  plugins: [stubPrimitives] });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.setContent('<style>:root{--dsw-alias-label-primary:#eee;--dsw-alias-label-secondary:#bbb;--dsw-alias-label-tertiary:#999;--dsw-alias-border-l2:#333;--dsw-alias-border-l4:#555;--dsw-alias-bg-layer-3:#29292c;--dsw-alias-border-l3:#555;--dsw-alias-brand-primary:#4d6bfe;--dsw-alias-label-primary-foreground:#fff;--dsw-alias-interactive-bg-hover:#2c2c30;--dsw-specific-menu:#3a3a3f}body{margin:24px;background:#1b1b1b;color:#eee;font:14px sans-serif}</style><div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const row = page.locator('.hp-set-row').filter({ hasText: '自定义 Harness' });
    await expect(row).toHaveCount(1).catch(error => { throw new Error(`${error.message}\npage errors: ${errors.join('\n')}`); });
    const last = () => page.evaluate(() => window.writes.at(-1));
    const name = row.getByRole('textbox', { name: '百度 Codex 显示名称', exact: true });
    const shown = row.getByRole('switch', { name: '在选择列表中显示 百度 Codex', exact: true });
    await expect(name).toHaveAttribute('placeholder', '百度 Codex');
    // One line like a built-in Harness: only the config picker button (no legacy options/color/flag controls); the dot takes the Codex color.
    await expect(row.locator('.hp-set-builtins').getByRole('button')).toHaveCount(1);
    await expect(row.locator('input[type=color], .hp-set-swatch')).toHaveCount(0);
    await expect(row.getByRole('switch')).toHaveCount(1);
    assert.equal(await row.locator('.hp-set-dot').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(16, 163, 127)');
    await expect(row.locator('.hp-set-base')).toHaveText('Codex 底座');
    await expect(row.locator('.hp-set-note')).toContainText('只能在 YAML 中修改');

    await name.fill('内网 Codex');
    await name.press('Enter');
    assert.deepEqual(await last(), ['customHarnessOverrides', { ducx: { label: '内网 Codex' } }]);
    await shown.click();
    assert.deepEqual(await last(), ['customHarnessOverrides', { ducx: { label: '内网 Codex', hidden: true } }]);
    await expect(shown).toHaveAttribute('aria-checked', 'false');

    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${width}px 下不应出现横向滚动`);
      for (const right of await page.locator('.hp-set-builtins').getByRole('switch').evaluateAll(items => items.map(item => item.getBoundingClientRect().right)))
        assert.ok(right <= width, `${width}px 下开关不应被裁切`);
      const lines = await page.locator('.hp-set-builtin-edit:has(input)').evaluateAll(items => items.map(item => {
        const [input, toggle] = [item.querySelector('input'), item.querySelector('[role=switch]')].map(node => node.getBoundingClientRect());
        return {width: input.width, aligned: Math.abs(input.top + input.height / 2 - (toggle.top + toggle.height / 2)) < 2};
      }));
      assert.ok(lines.length === await page.locator('.hp-set-builtin:has(input)').count() && lines.length > 0 && lines.every(line => line.aligned && line.width >= 96), `名称输入框应伸展并与开关同行：${JSON.stringify(lines)}`);
      await mkdir('.cache', { recursive: true });
      await page.locator('.hp-set-row').filter({ hasText: 'Harness' }).filter({ has: page.locator('.hp-set-builtins') }).first().locator('xpath=..').screenshot({ path: resolve(`.cache/custom-harnesses-${width === 390 ? 'mobile' : 'desktop'}.png`) });
    }

    // Set back to the YAML values: nothing is left over.
    await name.fill('');
    await name.blur();
    await shown.click();
    assert.deepEqual(await last(), ['customHarnessOverrides', {}], '改回 YAML 的值后不留任何覆盖');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
