import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { stubPrimitives } from './primitives.mjs';
import { chromium, expect } from '@playwright/test';
import { Context, Service } from '@deepseek-ai/cordis';
import Typert from '@deepseek-ai/dsh-typert-registry';
import { HarnessService, inject } from '../dist/dsh.js';
import { Bindings } from '../dist/bindings.js';
import { Config, defaultSettings, settingsOf } from '../dist/settings.js';

test('新会话默认 Harness 配置保留沿用上次，并校验可选值', () => {
  assert.equal(defaultSettings().defaultHarness, 'last');
  for (const defaultHarness of ['last', 'dsh', 'codex', 'claude-code', 'antigravity', 'devin']) {
    assert.equal(settingsOf(Config({ defaultHarness }))().defaultHarness, defaultHarness);
  }
  for (const invalid of ['bad id!', 'harness', '']) {
    assert.ok(Config['~standard'].validate({ defaultHarness: invalid }).issues?.length, invalid);
  }
});

test('固定默认 Harness 仅初始化新会话，手动选择和冷恢复保持，配置修改对后续会话生效', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-default-harness-')), ctx = new Context();
  const agents = {};
  const agent = id => agents[id] ??= { id, status: 'idle', inbox: {nextTurn: [], nextStep: []},
    session: { header: {cwd: root}, snapshotEvents: () => [] } };
  class Commands extends Service {
    constructor(ctx) { super(ctx, 'sessionController'); }
    async resolveAgent(id) { return {agent: agent(id)}; }
    async prompt() {} async fork() {} async selectModel() {} updateQueue() {}
  }
  let settings = {...defaultSettings(), defaultHarness: 'codex'};
  const adapter = { async close() {} };
  try {
    await ctx.plugin(Typert); await ctx.plugin(Commands);
    ctx.provide('agents', {get: agent}); ctx.provide('sessions', {}); ctx.provide('userQuestions', {});
    ctx.provide('attachments', {}); ctx.provide('fileUploads', {});
    await ctx.plugin({inject, apply(scope) { new HarnessService(scope, root, {codex: adapter, 'claude-code': adapter}, () => settings); }});
    const h = ctx.harness, state = async id => (await h.state({sessionId: id})).harness;
    await h.bindings.writeDefaults({harness: 'claude-code'});
    assert.equal(await state('fixed'), 'codex', '配置优先于上次选择');
    await h.select({sessionId: 'fixed', harness: 'dsh'});
    h.bindings = new Bindings(root);
    assert.equal(await state('fixed'), 'dsh', '显式 DSH 选择在冷恢复后保留');
    assert.equal(await h.bindings.read('fixed'), undefined, 'DSH 选择不变成外部绑定');
    assert.equal(await h.bindings.readDelegated('fixed'), undefined, '普通 DSH 选择不被视为委派');
    assert.equal(await state('next'), 'codex', '单次选择不改变固定默认值');
    await Promise.all([state('racing'), h.select({sessionId: 'racing', harness: 'dsh'})]);
    assert.equal(await state('racing'), 'dsh', '并发初始化不覆盖手动选择');
    await h.select({sessionId: 'fixed', harness: 'claude-code'});
    assert.equal(await state('fixed'), 'claude-code', '显式选择外部 Harness 后保持');
    settings = {...settings, defaultHarness: 'dsh'};
    assert.equal(await state('native-default'), 'dsh');
    settings = {...settings, defaultHarness: 'claude-code'};
    assert.equal(await state('claude-default'), 'claude-code');
    assert.equal(await state('next'), 'codex', '配置变化不覆盖已有外部绑定');
    assert.equal(await state('native-default'), 'dsh', '配置变化不覆盖已初始化的原生会话');
    agent('started').session.snapshotEvents = () => [{type: 'user/message'}];
    assert.equal(await state('started'), 'dsh', '已开始的原生会话保持');
    agent('no-directory').session.header.cwd = undefined;
    assert.equal(await state('no-directory'), 'dsh', '无目录时不创建外部绑定');
    settings = {...settings, defaultHarness: 'last'};
    await h.bindings.writeDefaults({harness: 'codex'});
    assert.equal(await state('remembered'), 'codex');
    await h.bindings.writeDefaults({harness: 'dsh'});
    assert.equal(await state('remembered-native'), 'dsh');
    await h.bindings.writeDefaults({});
    assert.equal(await state('no-history'), 'dsh');
  } finally { await ctx.fiber.dispose(); await rm(root, {recursive: true, force: true}); }
});

test('默认 Harness 设置在手机和桌面可编辑、恢复默认，并遵守只读状态', async () => {
  const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
  const bundle = await build({stdin: {contents: await readFile('src/client.tsx', 'utf8') + `
import {createRoot} from 'react-dom/client';
document.head.append(Object.assign(document.createElement('style'), {textContent: styles}));
const initial = ${JSON.stringify(defaultSettings())};
window.writes = [];
function App() {
  const [snapshot, setSnapshot] = useState({status: 'ready', value: initial, writable: true, user: {}});
  window.readonly = () => setSnapshot(current => ({...current, writable: false}));
  const form = {set: async (field, value) => { window.writes.push([field, value]); setSnapshot(current => ({...current, value: {...current.value, [field]: value}, user: {...current.user, [field]: value}})); return true; },
    unset: async field => { setSnapshot(current => ({...current, value: {...current.value, [field]: initial[field]}, user: {}})); return true; }};
  return <HarnessSettingsSection useHarnessSettings={pick => pick(snapshot)} form={form} t={(key, params = {}) => (zh[key] ?? key).replace(/\\{(\\w+)\\}/g, (_, name) => params[name])} />;
}
createRoot(document.querySelector('#root')).render(<App />);
`, resolveDir: resolve('src'), loader: 'tsx'}, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    alias: {react: require.resolve('react'), 'react/jsx-runtime': require.resolve('react/jsx-runtime'), 'react-dom': require.resolve('react-dom'), 'react-dom/client': require.resolve('react-dom/client')},
    plugins: [stubPrimitives]});
  const browser = await chromium.launch({headless: true});
  try {
    const html = '<style>:root{--dsw-alias-label-primary:#eee;--dsw-alias-label-secondary:#bbb;--dsw-alias-label-tertiary:#999;--dsw-alias-border-l2:#333;--dsw-alias-border-l4:#555;--dsw-alias-bg-layer-3:#29292c}body{margin:24px;background:#1b1b1b;color:#eee;font:14px sans-serif}</style><div id="root"></div>';
    const page = await browser.newPage();
    await page.setContent(html);
    await page.addScriptTag({content: bundle.outputFiles[0].text});
    const select = page.getByRole('button', {name: '新会话默认 Harness', exact: true});
    const menu = page.getByRole('menu', {name: '新会话默认 Harness'});
    const choose = async label => { await select.click(); await menu.getByRole('menuitemradio', {name: label}).click(); await expect(menu).toHaveCount(0); };
    await expect(select).toHaveText('沿用上次选择');
    await select.click();
    assert.deepEqual(await menu.getByRole('menuitemradio').allTextContents(), ['沿用上次选择', 'DSH 原生', 'Codex', 'Claude Code', 'Antigravity', 'Pi', 'OpenCode', 'WorkBuddy', 'Devin']);
    await expect(menu.getByRole('menuitemradio', {checked: true})).toHaveText('沿用上次选择');
    const [button, list] = [await select.boundingBox(), await menu.boundingBox()];
    assert.ok(list.y >= button.y + button.height, '菜单应在按钮下方展开');
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    {
      const row = page.locator('.hp-set-row').filter({has: page.locator('.hp-set-title', {hasText: '派发默认设置'})});
      const [box, hint, picks] = await Promise.all([row, row.locator('.hp-set-title'), row.locator('.hp-dispatch')].map(item => item.boundingBox()));
      assert.ok(picks.y >= hint.y + hint.height && Math.abs(picks.x - box.x) < 1, '派发默认模型的选择器应在标题下方左对齐');
    }
    // Explanations stay under each title instead of behind a "?"; numbers carry their unit beside the box.
    const idle = page.locator('.hp-set-row').filter({hasText: '空闲回收'});
    await expect(idle.locator('.hp-set-hint')).toContainText('会话不在屏幕上且空闲超过该时长');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await expect(idle.getByRole('textbox', {name: '空闲回收（秒）', exact: true})).toHaveValue(String(defaultSettings().idleCloseSeconds));
    await expect(idle.locator('.hp-set-unit')).toContainText('秒');
    await expect(page.locator('.hp-set-saved')).toHaveText('已自动保存');
    // Settings a native process reads only at start say so where they are, not in the intro.
    await expect(page.locator('.hp-set-row').filter({hasText: '进展反馈说明'}).last().locator('.hp-set-badge')).toHaveText('下次启动生效');
    await expect(page.locator('.hp-set-intro').first()).not.toContainText('下次启动');
    // Advanced starts folded; opening it shows the nine numbers and the debug-output callout.
    const fold = page.getByRole('button', {name: /超时、缓存与上限/});
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(fold).toContainText('9 项');
    await expect(page.getByRole('textbox', {name: 'ACP 请求超时（秒）'})).toHaveCount(0);
    await fold.click();
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.hp-set-field')).toHaveCount(9);
    await expect(page.locator('.hp-set-warn').filter({hasText: 'ACP 调试输出'}).getByRole('switch', {name: 'ACP 调试输出'})).toBeVisible();
    // The group buttons scroll to their section without touching the location hash.
    const nav = page.getByRole('navigation', {name: '设置分组'});
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['会话', '团队协作', '高级', '开源信息']);
    await nav.getByRole('button', {name: '高级'}).click();
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    assert.equal(await page.evaluate(() => location.hash), '');
    await page.evaluate(() => scrollTo(0, 0));
    for (const width of [390, 1280]) {
      await page.setViewportSize({width, height: 850});
      await choose('Antigravity');
      await expect(select).toHaveText('Antigravity');
      await select.click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await mkdir('.cache', {recursive: true});
      await page.screenshot({path: resolve('.cache/default-harness-' + (width === 390 ? 'mobile' : 'desktop') + '.png')});
      await page.keyboard.press('Escape');
      const reset = page.locator('.hp-set-row').filter({has: select}).getByRole('button', {name: '恢复默认'});
      await expect(reset).toHaveText('恢复默认');
      // A switch stays beside its title even on a phone.
      const report = page.locator('.hp-set-row').filter({hasText: '注入进展反馈说明'});
      const [copy, toggle] = await Promise.all([report.locator('.hp-set-copy'), report.getByRole('switch')].map(item => item.boundingBox()));
      assert.ok(toggle.y < copy.y + copy.height && toggle.x >= copy.x + copy.width, width + 'px 下开关应与标题同行');
      await reset.click();
      await expect(select).toHaveText('沿用上次选择');
    }
    await choose('Claude Code');
    assert.deepEqual(await page.evaluate(() => window.writes.at(-1)), ['defaultHarness', 'claude-code']);
    // On a touch phone the group nav sticks above the content, targets reach 44px and fields use 16px so iOS does not zoom.
    const phone = await browser.newPage({hasTouch: true, viewport: {width: 390, height: 850}});
    await phone.setContent(html);
    await phone.addScriptTag({content: bundle.outputFiles[0].text});
    assert.equal(await phone.evaluate(() => matchMedia('(pointer:coarse)').matches), true);
    const phoneSelect = phone.getByRole('button', {name: '新会话默认 Harness', exact: true});
    await phoneSelect.click();
    await phone.getByRole('menu', {name: '新会话默认 Harness'}).getByRole('menuitemradio', {name: 'Codex'}).click();
    await phone.getByRole('navigation', {name: '设置分组'}).getByRole('button', {name: '团队协作'}).click();
    await expect.poll(() => phone.evaluate(() => {
      const bar = document.querySelector('.hp-set-nav').getBoundingClientRect();
      const head = [...document.querySelectorAll('.hp-set-head')].find(item => item.textContent === '团队协作').getBoundingClientRect();
      return bar.top === 0 && head.top >= bar.bottom && head.top < bar.bottom + 40;
    })).toBe(true);
    await phoneSelect.click();
    const sizes = await phone.evaluate(() => Object.fromEntries(['.hp-set-nav button', '.hp-set-control .hp-dispatch .hp-chip', '.hp-set-select', '.hp-set-unit', '.hp-set-menu .hp-option']
      .map(selector => [selector, document.querySelector(selector).getBoundingClientRect().height])));
    for (const [selector, height] of Object.entries(sizes)) assert.ok(height >= 44, selector + ' 触屏高度应不低于 44px，实际 ' + height);
    await phone.keyboard.press('Escape');
    assert.equal(await phone.getByRole('textbox', {name: '空闲回收（秒）', exact: true}).evaluate(item => getComputedStyle(item).fontSize), '16px');
    assert.equal(await phone.locator('.hp-set-row').filter({has: phoneSelect}).getByRole('button', {name: '恢复默认'}).evaluate(item => {
      item.scrollIntoView({block: 'center'});
      const box = item.getBoundingClientRect();
      return [box.top - 10, box.bottom + 10].every(y => document.elementFromPoint(box.left + box.width / 2, y)?.closest('.hp-set-reset') === item);
    }), true, '恢复默认的触控热区应扩展到 44px');
    await phone.close();
    await page.evaluate(() => window.readonly());
    await expect(select).toBeDisabled();
    await expect(page.locator('.hp-set-saved')).toHaveCount(0);
    await expect(page.getByRole('note')).toHaveText('当前连接不能修改配置，以下内容只读。');
  } finally { await browser.close(); }
});
