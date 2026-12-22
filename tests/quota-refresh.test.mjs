import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

// Switching the session's model provider changes whose account the quota describes, so the seat must re-read at once
// instead of waiting out the 60s interval. The real component is rendered in a browser over a fake host directory that
// mirrors the host's per-session snapshot store: publishing a new provider is exactly what the host does on a switch.
/** The real client module bundled for the browser, with React's entry points alongside. */
async function clientBundle() {
 const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
 const nodePaths = [dirname(dirname(require.resolve('react/package.json'))), dirname(dirname(require.resolve('react-dom/package.json')))];
 const source = await readFile('src/client.tsx', 'utf8');
 const bundle = await build({
  stdin: { contents: `${source}\nexport { QuotaChip, styles, zh, en };\nexport { createRoot } from 'react-dom/client';\nexport { createElement, useSyncExternalStore } from 'react';`, resolveDir: resolve('src'), loader: 'tsx' },
  bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'HarnessProvider', jsx: 'automatic', nodePaths, logLevel: 'warning', external: ['@deepseek-ai/dsh-client-ui-primitives'],
 });
 return 'window.require = () => ({});\n' + bundle.outputFiles[0].text;
}

test('外部模型切换立即刷新当前账户，旧结果不覆盖订阅用量与余额', async () => {
 const script = await clientBundle(), browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await page.setContent('<style>:root{--dsw-alias-label-primary:#eee;--dsw-alias-label-secondary:#bbb;--dsw-alias-label-tertiary:#999;--dsw-alias-label-caption:#aaa;--dsw-alias-border-l2:#444;--dsw-alias-bg-layer-3:#29292c;--dsw-specific-menu:#29292c;--dsw-alias-interactive-bg-hover:#333;--dsw-alias-state-success-primary:#22c55e;--dsw-alias-state-warn-primary:#eab308;--dsw-alias-state-error-primary:#ef4444}body{margin:24px;background:#1b1b1b;color:#eee;font:14px sans-serif}#root{position:fixed;left:24px;right:24px;bottom:30px}</style><div id="root"></div>');
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, HarnessSelect, styles, zh } = window.HarnessProvider;
   document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
   const listeners = new Set(), state = { harness: 'claude-code', locked: false, model: 'dsh~balance', configs: {}, recoveryRequired: false };
   const api = { reads: 0, pending: [], state, listeners, sessionId: 's1', useSessions: pick => pick({ byId: {} }),
    read: async () => { api.reads++; return { ...state }; }, select: async () => state,
    changed: () => { for (const l of listeners) l(); }, subscribe: l => { listeners.add(l); return () => listeners.delete(l); },
    secretStatus: async () => null, recover: async () => state, viewing: async () => null, modelProvider: () => null,
    quota: async () => new Promise(resolve => api.pending.push({ model: state.model, resolve })),
    t: (key, params = {}) => Object.entries(params).reduce((text, [name, value]) => text.replaceAll('{' + name + '}', value), zh[key] ?? key) };
   window.__externalQuota = api;
   createRoot(document.getElementById('root')).render(createElement(HarnessSelect, api));
  });
  await page.waitForFunction(() => window.__externalQuota.pending.some(item => item.model === 'dsh~balance'));
  await page.evaluate(() => { const a = window.__externalQuota; a.state.model = 'dsh~subscription'; for (const l of a.listeners) l(); });
  await page.waitForFunction(() => window.__externalQuota.pending.some(item => item.model === 'dsh~subscription'), undefined, { timeout: 2000 });
  await page.evaluate(() => { for (const item of window.__externalQuota.pending.filter(item => item.model === 'dsh~subscription')) item.resolve({ kind: 'windows', source: '订阅账户', plan: 'Coding Plan', windows: [
   { id: 'seven_day', label: 'seven_day', usedPercent: 47, resetsAt: '2026-11-17T03:00:00Z' },
   { id: 'product:fable', label: 'Fable · 7-day', usedPercent: 98, resetsAt: '2026-11-17T03:00:00Z' },
   { id: 'five_hour', label: 'five_hour', usedPercent: 23, resetsAt: null } ] }); });
  const aria = await page.evaluate(() => window.HarnessProvider.zh.quotaAria);
  const button = page.getByRole('button', { name: aria, exact: true });
  await button.waitFor(); assert.match(await button.textContent(), /5 小时 77%/);
  assert.doesNotMatch(await button.textContent(), /本周|已用|47%/);
  assert.equal(await button.evaluate(node => node.classList.contains('hp-danger')), false);
  assert.ok(Math.abs(Number(await button.locator('.hp-fill').getAttribute('stroke-dashoffset')) - 2 * Math.PI * 5.5 * .23) < .001);
  await page.evaluate(() => { for (const item of window.__externalQuota.pending.filter(item => item.model === 'dsh~balance')) item.resolve({ kind: 'balance', source: '旧账户', currency: 'CNY', total: '99.99', granted: '0', toppedUp: '99.99' }); });
  await button.click(); assert.equal(await page.getByText('99.99', { exact: false }).count(), 0);
  assert.match(await page.getByRole('dialog').textContent(), /5 小时.*剩余 77%.*本周.*剩余 53%.*已用.*47%.*重置.*Fable 本周.*剩余 2%/);
  const { mkdir } = await import('node:fs/promises'); await mkdir('.cache', { recursive: true });
  for (const width of [1000, 390]) {
   await page.setViewportSize({ width, height: 700 });
   await page.waitForFunction(() => { const box = document.querySelector('.hp-panel')?.getBoundingClientRect(); return box && box.left >= 0 && box.right <= innerWidth; }, undefined, { timeout: 1000 });
   assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
   assert.equal(await button.evaluate(node => [...node.querySelectorAll('span')].every(span => span.scrollWidth <= span.clientWidth)), true, 'five-hour quota must remain visible');
   assert.equal(await page.evaluate(() => document.querySelector('.hp-panel').getBoundingClientRect().bottom <= document.querySelector('.hp-root').getBoundingClientRect().top), true, 'quota panel must stay above the entire control row');
   const bounds = await page.locator('.hp-panel').boundingBox();
   await page.screenshot({ path: resolve('.cache/external-subscription-' + width + '.png'), clip: { x: 12, y: bounds.y - 12, width: width - 24, height: 700 - bounds.y } });
  }
  await button.click();
  await page.evaluate(() => { const a = window.__externalQuota; a.state.model = 'dsh~wallet'; for (const l of a.listeners) l(); });
  await page.waitForFunction(() => window.__externalQuota.pending.some(item => item.model === 'dsh~wallet'));
  await page.evaluate(() => { for (const item of window.__externalQuota.pending.filter(item => item.model === 'dsh~wallet')) item.resolve({ kind: 'balance', source: 'baidu-oneapi', selectedModel: 'GLM-5.3-Flash', multipliers: { 'GLM-5.3-Flash': 0.2, 'other-model': 10 }, currency: 'CNY', total: '12.30', granted: '0.20', toppedUp: '12.10' }); });
  await page.waitForFunction(label => document.querySelector('[aria-label="' + label + '"]')?.textContent.includes('12.30'), aria);
  await button.click();
  assert.match(await page.getByRole('dialog').textContent(), /GLM-5.3-Flash0.2×/);
  assert.doesNotMatch(await page.getByRole('dialog').textContent(), /other-model/);
  const bounds = await page.locator('.hp-panel').boundingBox();
  await page.screenshot({ path: resolve('.cache/external-balance-mobile.png'), clip: { x: 12, y: bounds.y - 12, width: 366, height: 700 - bounds.y } });
  assert.ok(await page.evaluate(() => window.__externalQuota.reads) < 15, 'selection notifications must not loop');
 } finally { await browser.close(); }
});

test('余额入口和明细固定两位小数，补零及四舍五入不修改原始金额', async () => {
 const script = await clientBundle(), browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, QuotaChip, zh } = window.HarnessProvider;
   const root = createRoot(document.getElementById('root'));
   window.__balance = value => {
    const quota = { kind: 'balance', source: '账户', currency: 'CNY', total: value, toppedUp: '1.005', granted: '0' };
    window.__rawBalance = quota;
    root.render(createElement(QuotaChip, { quota, t: key => zh[key] }));
   };
   window.__balance('12.3');
  });
  const button = page.getByRole('button', { name: '额度', exact: true });
  await button.waitFor();
  for (const [input, expected] of [['12.3', '12.30'], ['12.345', '12.35'], ['12.34499999999999999999', '12.34'], ['123456789012345678.125', '123456789012345678.13'], ['1e-8', '0.00'], ['-1.005', '-1.01']]) {
   await page.evaluate(value => window.__balance(value), input);
   await page.waitForFunction(expected => document.querySelector('button').textContent.includes('¥' + expected), expected, { timeout: 1000 });
   assert.equal(await page.evaluate(() => window.__rawBalance.total), input);
  }
  await button.click();
  const detail = page.getByRole('dialog');
  assert.match(await detail.textContent(), /CNY -1\.01/);
  assert.equal(await detail.locator('dd').nth(0).textContent(), '1.01');
  assert.equal(await detail.locator('dd').nth(1).textContent(), '0.00');
 } finally { await browser.close(); }
});

test('switching the session model provider re-reads account quota immediately', async () => {
 const script = await clientBundle();
 const browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, HarnessSelect } = window.HarnessProvider;
   const listeners = new Set();
   const session = { provider: 'deepseek-official', model: 'first' };
   const state = { harness: 'dsh', locked: false, model: null, thinking: null, permission: null, configs: {}, recoveryRequired: false, editableTurns: [] };
   // One handle per session, as the plugin caches it: React keeps a single subscription across renders.
   const handle = { get: () => session.provider, model: () => session.model, subscribe: onChange => { listeners.add(onChange); return () => listeners.delete(onChange); } };
   const seat = {
    sessionId: 's1', useSessions: selector => selector({ byId: {} }), read: async () => state,
    select: async () => state, changed: () => {}, t: key => key,
    secretStatus: async () => null, answerSecret: async () => ({ accepted: true }), recover: async () => state,
    quota: async () => { seat.calls.push(session.provider); if (session.provider === 'zai-coding-cn') return new Promise(resolve => { seat.resolveNew = resolve; }); return { kind: 'balance', source: session.provider, currency: 'CNY', total: '1.00', granted: '0.00', toppedUp: '1.00' }; },
    modelProvider: () => handle, calls: [], viewed: 0, viewing: async () => { seat.viewed++; return null; },
   };
   window.__seat = { seat, session, listeners };
   createRoot(document.getElementById('root')).render(createElement(HarnessSelect, seat));
  });
  await page.waitForFunction(() => window.__seat.seat.calls.length >= 1, undefined, { timeout: 10_000 });
  // The seat loads its Harness state after mount, which legitimately polls once more; the switch is what follows.
  await page.getByRole('button', { name: 'quotaAria', exact: true }).waitFor();
  let settled = await page.evaluate(() => window.__seat.seat.calls.length);
  await page.evaluate(() => { window.__seat.session.model = 'second'; for (const listener of window.__seat.listeners) listener(); });
  await page.waitForFunction(count => window.__seat.seat.calls.length > count, settled, { timeout: 1000 });
  settled = await page.evaluate(() => window.__seat.seat.calls.length);
  await page.evaluate(() => { window.__seat.session.provider = 'zai-coding-cn'; for (const listener of window.__seat.listeners) listener(); });
  await page.waitForFunction(count => window.__seat.seat.calls.length > count, settled, { timeout: 5_000 });
  await page.waitForFunction(() => !document.querySelector('[aria-label="quotaAria"]'), undefined, { timeout: 1000 });
  await page.evaluate(() => window.__seat.seat.resolveNew({ kind: 'balance', source: 'zai-coding-cn', currency: 'CNY', total: '2.00', granted: '0.00', toppedUp: '2.00' }));
  await page.getByRole('button', { name: 'quotaAria', exact: true }).waitFor();
  assert.match(await page.getByRole('button', { name: 'quotaAria', exact: true }).textContent(), /2.00/u);
  // Everything before the switch read the old provider's account; the switch re-reads the new one, not a remount later.
  const calls = await page.evaluate(() => window.__seat.seat.calls);
  assert.equal(calls.at(-1), 'zai-coding-cn');
  assert.ok(calls.slice(0, -1).every(provider => provider === 'deepseek-official'), `unexpected calls: ${calls}`);
  // A DSH-native session has no Harness process to keep open.
  assert.equal(await page.evaluate(() => window.__seat.seat.viewed), 0);
 } finally { await browser.close(); }
});

// The host closes an idle Harness process unless a client keeps reporting its session on screen; a hidden page stops.
test('only the visible main-view Harness session reports itself viewed', async () => {
 const script = await clientBundle();
 const browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, HarnessSelect } = window.HarnessProvider;
   let hidden = false, current = true;
   Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' });
   const state = { harness: 'codex', locked: false, model: null, thinking: null, permission: null, configs: {}, recoveryRequired: false, editableTurns: [] };
   const seat = {
    sessionId: 's1', useSessions: selector => selector({ byId: { s1: { retainedBy: { mainView: current ? 1 : 0 } } } }), read: async () => state,
    select: async () => state, changed: () => {}, t: key => key,
    secretStatus: async () => null, answerSecret: async () => ({ accepted: true }), recover: async () => state,
    quota: async () => null, modelProvider: () => null, viewed: [], viewing: async id => { seat.viewed.push(id); return null; },
   };
   const root = createRoot(document.getElementById('root'));
   window.__view = {
    seat,
    hide: value => { hidden = value; document.dispatchEvent(new Event('visibilitychange')); },
    current: value => { current = value; root.render(createElement(HarnessSelect, { ...seat })); },
   };
   root.render(createElement(HarnessSelect, seat));
  });
  await page.waitForFunction(() => window.__view.seat.viewed.length >= 1, undefined, { timeout: 10_000 });
  assert.deepEqual(await page.evaluate(() => window.__view.seat.viewed), ['s1']);
  await page.evaluate(() => window.__view.hide(true));
  assert.equal(await page.evaluate(() => window.__view.seat.viewed.length), 1);
  // Coming back reports at once instead of waiting for the next interval.
  await page.evaluate(() => window.__view.hide(false));
  assert.equal(await page.evaluate(() => window.__view.seat.viewed.length), 2);
  // The host may retain an old conversation component; once it leaves mainView it must stop keeping its process alive.
  await page.evaluate(async () => { window.__view.current(false); await new Promise(requestAnimationFrame); await new Promise(r => setTimeout(r, 30)); document.dispatchEvent(new Event('visibilitychange')); });
  assert.equal(await page.evaluate(() => window.__view.seat.viewed.length), 2);
 } finally { await browser.close(); }
});

// Opening a menu reloads its directory; picking from it must still land the answer and free the control.
test('Pi 模型菜单保留完整服务商名称，仅输入栏按钮精简，DSH 名称不截断', async () => {
 const script = await clientBundle(), browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage({ viewport: { width: 390, height: 420 } });
  page.setDefaultTimeout(3000);
  await page.setContent('<style>body{margin:24px;font:14px sans-serif}#root{position:fixed;left:24px;right:24px;bottom:24px;display:flex;justify-content:flex-end}</style><div id="root"></div>');
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, HarnessModel, styles, zh, en } = window.HarnessProvider;
   document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
   const entries = [{ id: 'native', label: 'openai-codex/GPT-6.1 Sol' }, { id: 'other', label: 'openai/GPT-6.1 Sol' }, { id: 'dsh~fixture', label: '团队/私有模型' }].map(model => ({ ...model, resolved: null, thinkingOptionIds: ['high'] }));
   const state = { harness: 'pi', model: null, thinking: 'high', configs: {}, recoveryRequired: false };
   const view = { state, locale: 'zh', selected: [], render() {
    const words = view.locale === 'zh' ? zh : en;
    root.render(createElement(HarnessModel, { sessionId: 's1', locked: false, useSessions: pick => pick({ byId: {} }), subscribe: () => () => {}, t: key => words[key] ?? key,
     read: async () => ({ ...state }), models: async () => ({ models: entries, defaultModel: entries[0], thinkingOptions: [{ id: 'high', label: 'High' }], defaultThinkingOptionId: 'high', configOptions: [] }),
     selectModel: async (_id, model) => { state.model = model; view.selected.push(model); return { ...state }; }, selectThinking: async () => ({ ...state }), selectConfig: async () => ({ ...state }),
    }));
   } };
   const root = createRoot(document.getElementById('root'));
   window.__piMenu = view; view.render();
  });
  const trigger = page.locator('.hp-model-seat > .hp-anchor > button');
  await page.waitForFunction(() => document.querySelector('.hp-chip-label')?.textContent === 'GPT-6.1 Sol');
  assert.match(await trigger.getAttribute('title'), /openai-codex\/GPT-6.1 Sol/);
  await trigger.click();
  await page.getByRole('menuitem', { name: '模型', exact: false }).click();
  const native = page.getByRole('menuitemradio', { name: 'openai-codex/GPT-6.1 Sol', exact: true });
  assert.equal(await native.getAttribute('aria-checked'), 'true');
  await page.getByRole('menuitemradio', { name: 'openai/GPT-6.1 Sol', exact: true }).waitFor();
  await mkdir('.cache', { recursive: true });
  for (const locale of ['zh', 'en']) {
   await page.evaluate(locale => { window.__piMenu.locale = locale; window.__piMenu.render(); }, locale);
   for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => {
     const dark = theme === 'dark';
     const tokens = { '--dsw-alias-label-primary': dark ? '#eee' : '#222', '--dsw-alias-label-secondary': dark ? '#bbb' : '#555', '--dsw-alias-label-tertiary': dark ? '#aaa' : '#666', '--dsw-specific-menu': dark ? '#29292c' : '#f3f3f3', '--dsw-alias-interactive-bg-hover': dark ? '#3b3b3e' : '#ddd' };
     for (const [key, value] of Object.entries(tokens)) document.documentElement.style.setProperty(key, value);
     document.body.style.background = dark ? '#1b1b1b' : '#fff'; document.body.style.color = dark ? '#eee' : '#222';
    }, theme);
    for (const width of [390, 1000]) {
     await page.setViewportSize({ width, height: 420 });
     const box = await page.getByRole('menu').boundingBox();
     assert.ok(box.x >= 0 && box.x + box.width <= width, '菜单不能超出屏幕');
     assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
     await page.screenshot({ path: resolve(`.cache/pi-model-menu-${locale}-${theme}-${width}.png`) });
    }
   }
  }
  await page.getByRole('menuitemradio', { name: 'openai/GPT-6.1 Sol', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.__piMenu.selected), ['other']);
  assert.equal(await trigger.locator('.hp-chip-label').textContent(), 'GPT-6.1 Sol');
  await trigger.click(); await page.getByRole('menuitem', { name: 'Model', exact: false }).click();
  await page.getByRole('menuitemradio', { name: '团队/私有模型', exact: true }).click();
  assert.equal(await trigger.locator('.hp-chip-label').textContent(), '团队/私有模型');
 } finally { await browser.close(); }
});

test('picking from the permission menu shows the new mode and leaves the control usable', async () => {
 const script = await clientBundle();
 const browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, HarnessPermission } = window.HarnessProvider;
   const server = { permission: 'default', models: 0 };
   const view = () => ({ harness: 'claude-code', locked: false, model: null, thinking: null, permission: server.permission, configs: {}, recoveryRequired: false, editableTurns: [], supersededTurns: [] });
   window.__server = server;
   createRoot(document.getElementById('root')).render(createElement(HarnessPermission, {
    sessionId: 's1', locked: false, useSessions: selector => selector({ byId: {} }), t: key => key, subscribe: () => () => {}, read: async () => view(),
    models: async () => { server.models++; return { models: [], defaultModel: null, thinkingOptions: [], defaultThinkingOptionId: null, configOptions: [], error: null,
     permissionModes: [{ id: 'default', label: 'Default', dangerous: false }, { id: 'plan', label: 'Plan', dangerous: false }], defaultPermissionModeId: 'default' }; },
    // The write is serialized on the host, so it answers after the state read the menu itself triggers.
    selectPermission: async (_sessionId, mode) => { await new Promise(resolve => setTimeout(resolve, 150)); server.permission = mode; return view(); },
   }));
  });
  const chip = page.getByRole('button', { name: 'permissionAria', exact: true });
  await chip.waitFor();
  await page.waitForFunction(() => window.__server.models === 1);
  await chip.click();
  await page.waitForFunction(() => window.__server.models === 2, undefined, { timeout: 3_000 });
  await page.getByRole('menuitemradio').nth(1).click();
  await page.waitForFunction(() => window.__server.permission === 'plan');
  await page.waitForFunction(() => { const chip = document.querySelector('[aria-label="permissionAria"]'); return chip.textContent.includes('mode.plan') && !chip.disabled; }, undefined, { timeout: 3_000 });
 } finally { await browser.close(); }
});

test('a Team teammate shows its permission disabled', async () => {
 const script = await clientBundle();
 const browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage();
  await page.setContent('<style>:root{--dsw-alias-label-secondary:rgb(187, 187, 187);--dsw-alias-label-tertiary:rgb(153, 153, 153);--dsw-alias-label-caption:rgb(170, 170, 170);--dsw-alias-label-dimmed:rgb(85, 85, 85)}.host-trigger:disabled{color:var(--dsw-alias-label-dimmed)}.host-chevron{color:var(--dsw-alias-label-caption)}</style><div id="root"></div><fieldset disabled class="hp-fieldset"><button type="button" class="host-trigger"><span>Full access</span><span class="host-chevron">v</span></button></fieldset>');
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, HarnessPermission, styles } = window.HarnessProvider;
   document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
   const view = { harness: 'claude-code', locked: true, subagent: true, model: null, thinking: null, permission: 'default', configs: {}, recoveryRequired: false, editableTurns: [], supersededTurns: [] };
   createRoot(document.getElementById('root')).render(createElement(HarnessPermission, {
    sessionId: 's1', locked: false, useSessions: selector => selector({ byId: {} }), t: key => key, subscribe: () => () => {}, read: async () => view,
    models: async () => ({ models: [], defaultModel: null, thinkingOptions: [], defaultThinkingOptionId: null, configOptions: [], error: null,
     permissionModes: [{ id: 'default', label: 'Default', dangerous: false }, { id: 'plan', label: 'Plan', dangerous: false }], defaultPermissionModeId: 'default' }),
    selectPermission: async () => { throw new Error('unexpected'); },
   }));
  });
  const chip = page.getByRole('button', { name: 'permissionAria', exact: true });
  await chip.waitFor();
  await page.waitForFunction(() => document.querySelector('[aria-label="permissionAria"]')?.textContent.includes('mode.default'));
  assert.equal(await chip.isDisabled(), true);
  assert.equal(await chip.getAttribute('title'), 'teammatePermission');
  assert.equal(await chip.evaluate(node => getComputedStyle(node).color), 'rgb(153, 153, 153)');
  assert.equal(await page.locator('.host-trigger').evaluate(node => getComputedStyle(node).color), 'rgb(153, 153, 153)');
  assert.equal(await page.locator('.host-chevron').evaluate(node => getComputedStyle(node).color), 'rgb(85, 85, 85)');
 } finally { await browser.close(); }
});

// Only a different session or account makes the last reading someone else's; a turn starting or ending merely re-reads it.
test('a turn starting keeps the context reading on screen while it is re-read', async () => {
 const script = await clientBundle();
 const browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, useSyncExternalStore, HarnessContext } = window.HarnessProvider;
   const listeners = new Set(), seat = { calls: 0, store: { byId: { s1: { running: false } } } };
   window.__context = { seat, listeners };
   createRoot(document.getElementById('root')).render(createElement(HarnessContext, {
    sessionId: 's1', t: key => key,
    useSessions: selector => useSyncExternalStore(onChange => { listeners.add(onChange); return () => listeners.delete(onChange); }, () => selector(seat.store)),
    // The first reading answers at once; the one the turn start triggers stays pending.
    usage: () => ++seat.calls === 1 ? Promise.resolve({ contextUsedTokens: 500, contextWindowTokens: 1000, totalTokens: null }) : new Promise(() => {}),
   }));
  });
  const ring = page.getByRole('button', { name: 'contextUsed 50%', exact: true });
  await ring.waitFor();
  await page.evaluate(() => { const { seat, listeners } = window.__context; seat.store = { byId: { s1: { running: true } } }; for (const listener of listeners) listener(); });
  await page.waitForFunction(() => window.__context.seat.calls === 2, undefined, { timeout: 3_000 });
  await page.waitForTimeout(100);
  assert.equal(await ring.count(), 1);
 } finally { await browser.close(); }
});

test('the quota panel footer stays on one line for an external Harness plan', async () => {
 const script = await clientBundle();
 const browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, QuotaChip, styles, zh } = window.HarnessProvider;
   const style = document.createElement('style'); style.textContent = styles; document.head.append(style);
   const t = (key, params = {}) => zh[key].replace(/\{(\w+)\}/g, (_, name) => params[name]);
   const quota = { kind: 'windows', source: 'claude-code', plan: 'max', windows: [{ id: 'seven_day', label: '本周', usedPercent: 50, resetsAt: null }, { id: 'five_hour', label: '5 小时', usedPercent: 7, resetsAt: null }] };
   createRoot(document.getElementById('root')).render(createElement(QuotaChip, { quota, t }));
  });
  assert.match(await page.locator('.hp-chip').textContent(), /5 小时 93%/);
  assert.doesNotMatch(await page.locator('.hp-chip').textContent(), /本周/);
  await page.locator('.hp-chip').click();
  const foot = page.locator('.hp-foot');
  const box = await foot.evaluate(element => ({ height: element.clientHeight - parseFloat(getComputedStyle(element).paddingTop) - parseFloat(getComputedStyle(element).paddingBottom), line: parseFloat(getComputedStyle(element).lineHeight),
   overflow: element.scrollWidth > element.clientWidth, text: element.textContent }));
  assert.ok(box.height <= box.line, `footer wraps: ${JSON.stringify(box)}`);
  assert.ok(!box.overflow, `footer is cut off: ${JSON.stringify(box)}`);
  assert.match(box.text, /claude-code · max/u);
 } finally { await browser.close(); }
});

test('command/executed for /clear notifies HarnessContext to clear the context ring immediately without waiting for the 30s poll', async () => {
 const { readFile, mkdir } = await import('node:fs/promises');
 const { createRequire } = await import('node:module');
 const { resolve } = await import('node:path');
 const { runInNewContext } = await import('node:vm');

 // 1. Built client entry wires `command/executed` for `clear` into the shared seat subscription.
 const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
 let client;
 runInNewContext(await readFile('dist/client.js', 'utf8'), {
  window: { __ModuleLoader__: { load: ({ factory }) => { client = factory(name => name === '@deepseek-ai/dsh-client-ui-primitives' ? {} : require(name)); } } },
  document: { createElement: () => ({ setAttribute() {}, remove() {} }), head: { append() {} }, body: {}, querySelectorAll: () => [] },
  MutationObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, setInterval: () => 1, clearInterval() {},
 });
 const events = new Map(), registered = [];
 const slots = { inject: (_name, register) => register(), entries: () => [], subscribe: () => () => {}, register(options, component) { registered.push({ options, component }); return () => {}; } };
 const sessions = { list: { getSnapshot: () => ({ byId: { s1: { id: 's1', running: false, retainedBy: { mainView: 1 } } } }), subscribe: () => () => {} } };
 const remote = { harness: { harnesses: async () => ({ ok: true, value: {} }) }, async $mount() { return () => {}; }, $on: () => () => {} };
 const scope = {
  slots, sessions, remote, get: () => undefined, effect(fn) { fn(); },
  on(name, listener) { events.set(name, listener); return () => {}; },
 };
 await client.apply({
  remote, locale: { register: () => () => {}, bind: () => key => key }, effect(fn) { fn(); }, on() { return () => {}; },
  inject(keys, apply) { if (keys.includes('sessions') && keys.includes('remote.harness')) apply(scope); },
 });
 const left = registered.find(entry => entry.options.id === 'harness-selector');
 assert.ok(left, 'harness-selector slot must be registered');
 const api = left.options.inject();
 let notified = 0;
 api.subscribe(() => { notified++; });
 const onCommand = events.get('command/executed');
 assert.equal(typeof onCommand, 'function');
 onCommand('s1', 'clear', { kind: 'success' });
 assert.equal(notified, 1, 'command/executed(clear) must trigger subscribed seats immediately');

 // 2. HarnessContext immediately drops the context ring on subscription notification while idle (instead of waiting 30s).
 const script = await clientBundle();
 const browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage({ viewport: { width: 420, height: 180 } });
  await page.setContent('<style>:root{--dsw-alias-label-primary:#eee;--dsw-alias-label-secondary:#bbb;--dsw-alias-label-tertiary:#999;--dsw-alias-border-l2:#333;--dsw-alias-bg-layer-3:#29292c}body{margin:24px;background:#1b1b1b;color:#eee;font:14px sans-serif}</style><div id="root"></div>');
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, useSyncExternalStore, HarnessContext, styles, zh } = window.HarnessProvider;
   const style = document.createElement('style'); style.textContent = styles; document.head.append(style);
   const sessionListeners = new Set(), seatListeners = new Set();
   const state = { calls: 0, cleared: false, store: { byId: { s1: { running: false } } } };
   window.__clearContext = { state, notify: () => { state.cleared = true; for (const listener of seatListeners) listener(); } };
   createRoot(document.getElementById('root')).render(createElement(HarnessContext, {
    sessionId: 's1', t: key => zh[key] ?? key,
    useSessions: selector => useSyncExternalStore(onChange => { sessionListeners.add(onChange); return () => sessionListeners.delete(onChange); }, () => selector(state.store)),
    subscribe: listener => { seatListeners.add(listener); return () => seatListeners.delete(listener); },
    usage: () => { state.calls++; return Promise.resolve(state.cleared ? null : { contextUsedTokens: 50_000, contextWindowTokens: 100_000, totalTokens: 60_000 }); },
   }));
  });
  const ring = page.getByRole('button', { name: '上下文已用 50%', exact: true });
  await ring.waitFor();
  await mkdir('.cache', { recursive: true });
  await page.screenshot({ path: resolve('.cache/clear-context-before.png') });
  await page.evaluate(() => window.__clearContext.notify());
  await page.waitForFunction(() => window.__clearContext.state.calls === 2, undefined, { timeout: 2_000 });
  await ring.waitFor({ state: 'detached', timeout: 2_000 });
  await page.screenshot({ path: resolve('.cache/clear-context-after.png') });
 } finally { await browser.close(); }
});

test('切换 Harness 请求未返回时切到另一会话，选择器不会一直保持禁用', async () => {
 const script = await clientBundle(), browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, useSyncExternalStore, HarnessSelect, zh } = window.HarnessProvider;
   const view = harness => ({ harness, availableHarnesses: ['dsh', 'codex', 'claude-code'], locked: false, model: null, thinking: null, permission: null, configs: {}, linked: [], linkedPaths: [],
    recoveryRequired: false, rewindRecoveryToken: null, rewindableTurns: [], editableTurns: [], supersededTurns: [] });
   const harnesses = { s1: 'codex', s2: 'dsh' };
   let current = 's1'; const listeners = new Set();
   window.__show = id => { current = id; for (const listener of listeners) listener(); };
   window.__finish = () => {};
   const props = {
    useSessions: pick => pick({ byId: { s1: { running: false, blank: false, retainedBy: { mainView: 1 } }, s2: { running: false, blank: false, retainedBy: { mainView: 1 } } } }),
    read: async id => view(harnesses[id]),
    // The host answers the switch only after the user has moved on to another session.
    select: (id, harness) => new Promise(resolve => { window.__selecting = true; window.__finish = () => resolve(view(harness)); }),
    quota: async () => null, viewing: async () => null, modelProvider: () => null, changed: () => {},
    secretStatus: async () => null, answerSecret: async () => ({ accepted: true }), recover: async id => view(harnesses[id]), confirmRewind: async id => view(harnesses[id]), t: key => zh[key] ?? key,
   };
   function App() {
    const sessionId = useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => current);
    return createElement(HarnessSelect, { sessionId, ...props });
   }
   createRoot(document.getElementById('root')).render(createElement(App));
  });
  const chip = page.getByRole('button', { name: await page.evaluate(() => window.HarnessProvider.zh.harness), exact: true });
  await expectEnabled(page, chip);
  await chip.click();
  await page.getByRole('menuitemradio', { name: /Claude/ }).click();
  await page.waitForFunction(() => window.__selecting === true);
  assert.equal(await chip.isDisabled(), true);
  await page.evaluate(() => window.__show('s2'));
  await page.evaluate(() => window.__finish());
  await expectEnabled(page, chip);
 } finally { await browser.close(); }
});

async function expectEnabled(page, chip) {
 await chip.waitFor();
 for (let i = 0; i < 30 && await chip.isDisabled(); i++) await page.waitForTimeout(50);
 assert.equal(await chip.isDisabled(), false, '选择器应恢复可用');
}

test('余额与倍率面板在当前模型旁展示繁忙状态，切换后更新，缺失状态显示灰点', async () => {
 const script = await clientBundle(), browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage({ viewport: { width: 900, height: 520 } });
  await page.setContent('<style>:root{--dsw-alias-label-primary:#eee;--dsw-alias-label-secondary:#bbb;--dsw-alias-label-tertiary:#999;--dsw-alias-border-l2:#444;--dsw-specific-menu:#29292c}body{background:#1b1b1b;color:#eee;font:14px sans-serif}#root{position:fixed;left:24px;bottom:24px}</style><div id="root"></div>');
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, QuotaChip, styles, zh } = window.HarnessProvider;
   document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
   const root = createRoot(document.getElementById('root'));
   const t = (key, params = {}) => Object.entries(params).reduce((text, [name, value]) => text.replaceAll('{' + name + '}', value), zh[key] ?? key);
   window.__quotaStatus = (status, kind = 'balance', source = 'baidu-oneapi', selectedModel = 'Fable 5.2 尝鲜') => root.render(createElement(QuotaChip, {
    quota: { kind, source, currency: 'CNY', total: '12.30', toppedUp: '12.10', granted: '0.20', selectedModel,
     multipliers: { 'Fable 5.2 尝鲜': 10.2, 'Kimi K2.6': 0.6 }, modelStatuses: status ? { 'Fable 5.2 尝鲜': { status, updatedAt: '2026-12-05 16:00:00' }, 'Kimi K2.6': { status: 'red' } } : undefined }, t,
   }));
   window.__quotaStatus('yellow');
  });
  await page.getByRole('button', { name: '额度', exact: true }).click();
  for (const [status, label] of [['yellow', '繁忙'], ['red', '不稳定'], ['green', '正常'], [null, '暂无繁忙度数据']]) {
   await page.evaluate(status => window.__quotaStatus(status), status);
   const indicator = page.getByRole('dialog').getByRole('img', { name: label, exact: true });
   await indicator.waitFor({ timeout: 2000 });
   assert.equal(await indicator.getAttribute('data-status'), status ?? 'gray');
   assert.equal(await indicator.getAttribute('title'), status ? `${label} · 更新于 2026-12-05 16:00:00` : label);
  }
  await page.evaluate(() => window.__quotaStatus('yellow'));
  await page.getByRole('img', { name: '繁忙', exact: true }).waitFor();
  await mkdir('.cache', { recursive: true });
  for (const width of [900, 390]) {
   await page.setViewportSize({ width, height: 520 });
   assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
   await page.screenshot({ path: resolve(`.cache/quota-model-status-${width}.png`) });
  }
  await page.evaluate(() => window.__quotaStatus('yellow', 'balance', 'baidu-oneapi', 'Kimi K2.6'));
  await page.getByRole('img', { name: '不稳定', exact: true }).waitFor();
  assert.match(await page.getByRole('dialog').textContent(), /Kimi K2.60.6×/);
  await page.evaluate(() => window.__quotaStatus('red', 'multipliers'));
  await page.getByRole('img', { name: '不稳定', exact: true }).waitFor();
  assert.match(await page.getByRole('dialog').textContent(), /Fable 5.2 尝鲜10.2×/);
  await page.evaluate(() => window.__quotaStatus(null, 'balance', 'deepseek-account'));
  await page.waitForFunction(() => !document.querySelector('.hp-model-status'));
 } finally { await browser.close(); }
});

test('仅有计费倍率而当前模型没有倍率时不显示空的额度入口', async () => {
 const script = await clientBundle(), browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, QuotaChip, zh } = window.HarnessProvider;
   const root = createRoot(document.getElementById('root'));
   window.__quota = selectedModel => root.render(createElement(QuotaChip, { quota: { kind: 'multipliers', source: 'baidu-oneapi', multipliers: { priced: 2 }, selectedModel }, t: key => zh[key] ?? key }));
   window.__quota('priced');
  });
  const button = page.getByRole('button', { name: '额度', exact: true });
  await button.waitFor();
  await page.evaluate(() => window.__quota('unpriced'));
  await button.waitFor({ state: 'detached', timeout: 2_000 });
 } finally { await browser.close(); }
});

test('手机宽度下 DSH 原生权限保留文字，额度按钮只留数值', async () => {
 const script = await clientBundle(), browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage({ viewport: { width: 390, height: 300 } });
  // The desktop host's composer row: an anonymous size container, its `.modes` group and the permission trigger, with the
  // host's own narrow rule (copied from DeepSeek Harness.app) that hides the mode text below 460px.
  await page.setContent(`<style>
   .row{container-type:inline-size;display:flex;align-items:center;gap:8px;width:var(--w)}
   .SJRB_q_trigger{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:220px;font-size:13px}
   .SJRB_q_triggerLabel{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
   @container (width<=460px){.SJRB_q_trigger:has(.SJRB_q_triggerIcon) .SJRB_q_triggerLabel{display:none}}
  </style><div class="row" style="--w:358px"><div class="JZLxKW_modes"><button class="SJRB_q_trigger"><span class="SJRB_q_triggerIcon">◈</span><span class="SJRB_q_triggerLabel">完全权限</span></button></div><div id="windows"></div><div id="balance"></div></div>`);
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
   const { createElement, createRoot, QuotaChip, styles, zh } = window.HarnessProvider;
   document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
   const t = key => zh[key] ?? key;
   createRoot(document.getElementById('windows')).render(createElement(QuotaChip, { quota: { kind: 'windows', source: 'kimi', plan: null, windows: [{ id: 'five_hour', label: '5 小时', usedPercent: 0, resetsAt: null }] }, t }));
   createRoot(document.getElementById('balance')).render(createElement(QuotaChip, { quota: { kind: 'balance', source: 'deepseek-account', currency: 'CNY', total: '94.17', toppedUp: '94.17', granted: '0' }, t }));
  });
  const shown = selector => page.locator(selector).evaluate(element => element.innerText.trim());
  await page.locator('#balance .hp-chip').waitFor();
  assert.ok(await page.locator('.SJRB_q_triggerLabel').isVisible(), '窄屏应保留权限文字');
  assert.equal(await shown('#windows .hp-chip'), '100%');
  assert.equal(await shown('#balance .hp-chip'), '¥94.17');
  await page.screenshot({ path: '.cache/narrow-composer-mobile.png' });

  await page.locator('.row').evaluate(row => row.style.setProperty('--w', '800px'));
  assert.equal(await shown('#windows .hp-chip'), '5 小时 100%');
  assert.equal(await shown('#balance .hp-chip'), '余额 ¥94.17');
 } finally { await browser.close(); }
});

test('WorkBuddy 旧档位提示重选，零倍率选项提交实际模型 ID', async () => {
 const browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage({ viewport: { width: 390, height: 420 } });
  page.setDefaultTimeout(3000);
  await page.setContent('<div id="root" style="position:fixed;right:24px;bottom:24px"></div>');
  await page.addScriptTag({ content: await clientBundle() });
  await page.evaluate(() => {
   const { createElement, createRoot, HarnessModel, styles, zh } = window.HarnessProvider;
   document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
   const state = { harness: 'workbuddy', model: 'balanced-model', configs: {} };
   const models = [{ id: 'flash-free', label: 'Flash', billingLabel: '0.00×' }];
   createRoot(document.querySelector('#root')).render(createElement(HarnessModel, {
    sessionId: 's', t: key => zh[key], useSessions: pick => pick({ byId: {} }), subscribe: () => () => {},
    read: async () => state, models: async () => ({ models, defaultModel: models[0], thinkingOptions: [] }),
    selectModel: async (_, model) => { window.selected = model; return { ...state, model }; },
   }));
  });
  const trigger = page.locator('.hp-chip');
  await trigger.click();
  await page.locator('.hp-cell').first().click();
  assert.deepEqual(await page.locator('.hp-option-name').allTextContents(), ['Flash']);
  assert.equal(await trigger.innerText(), '请重新选择模型');
  assert.equal(await page.locator('.hp-option-billing').innerText(), '0.00×');
  await page.getByRole('menuitemradio').click();
  assert.equal(await page.evaluate(() => window.selected), 'flash-free');
  assert.equal(await trigger.innerText(), 'Flash');
 } finally { await browser.close(); }
});

test('WorkBuddy 额度入口展示剩余积分与套餐，零余额与不限额不混淆', async () => {
 const browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage({ viewport: { width: 390, height: 460 } });
  page.setDefaultTimeout(3000);
  await page.setContent('<div id="root" style="position:fixed;bottom:24px;left:24px"></div>');
  await page.addScriptTag({ content: await clientBundle() });
  await page.evaluate(() => {
   const { createElement, createRoot, QuotaChip, styles, zh, en } = window.HarnessProvider;
   document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
   const root = createRoot(document.getElementById('root'));
   window.renderCredits = (remaining, locale = zh) => root.render(createElement(QuotaChip, {
    quota: { kind: 'credits', source: 'workbuddy', remaining, total: remaining == null ? null : 25, used: 25 - (remaining ?? 0), plan: 'Pro', resetsAt: null },
    t: (key, args) => Object.entries(args ?? {}).reduce((s, [k, v]) => s.replace('{' + k + '}', v), locale[key]),
   }));
   window.renderCredits(20.25);
  });
  const button = page.getByRole('button');
  await button.click();
  assert.match(await button.innerText(), /20.25\s*积分/);
  const dialog = page.getByRole('dialog');
  const detail = await dialog.innerText();
  for (const value of ['积分余额', '4.75', '25', 'WorkBuddy 桌面账号', 'Pro']) assert.ok(detail.includes(value), detail);
  assert.doesNotMatch(detail, /[$¥%]/);
  await page.evaluate(() => window.renderCredits(0));
  await button.filter({ hasText: /^0\s*积分/ }).waitFor();
  await page.evaluate(() => window.renderCredits(null, window.HarnessProvider.en));
  await button.filter({ hasText: 'Unlimited' }).waitFor();
 } finally { await browser.close(); }
});

test('WorkBuddy 独立授权仅在点击后启动，等待期间禁用，成功后刷新模型', async () => {
 const browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage({ viewport: { width: 390, height: 420 } });
  page.setDefaultTimeout(3000);
  await page.setContent('<div id="root" style="position:fixed;right:24px;bottom:24px"></div>');
  await page.addScriptTag({ content: await clientBundle() });
  await page.evaluate(() => {
   const { createElement, createRoot, HarnessModel, styles, zh } = window.HarnessProvider;
   document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
   const flash = { id:'flash', label:'Flash' };
   window.calls = 0;
   createRoot(document.querySelector('#root')).render(createElement(HarnessModel, {
    sessionId: 's', t: key => zh[key], useSessions: pick => pick({ byId: {} }), subscribe: () => () => {},
    read: async () => ({ harness: 'workbuddy', configs: {} }),
    models: async () => window.done ? { models:[flash], defaultModel:flash, thinkingOptions:[] }
      : { models:[flash, {id:'dsh~test', label:'DSH'}], defaultModel:null, thinkingOptions:[] },
    loginWorkbuddy: () => new Promise(resolve => { window.calls++; window.finish = () => { window.done = true; resolve(); }; }),
   }));
  });
  await page.locator('.hp-chip').click();
  assert.equal(await page.evaluate(() => window.calls), 0);
  await page.getByRole('menuitem', { name: '登录 WorkBuddy' }).click();
  assert.ok(await page.getByRole('menuitem', { name: /等待.*授权/ }).isDisabled());
  await page.evaluate(() => window.finish());
  await page.locator('.hp-chip').filter({ hasText: 'Flash' }).waitFor();
  assert.equal(await page.evaluate(() => window.calls), 1);
 } finally { await browser.close(); }
});
