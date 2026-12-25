import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const nodePaths = [resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/node_modules'), resolve('node_modules')];
const stubPrimitives = {
  name: 'stub-primitives',
  setup(b) {
    b.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'stub', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: `import { createElement } from 'react';
        export const Button = ({ children, ...p }) => createElement('button', { type: 'button', ...p }, children);
        export const IconInfoOutlineRegular = () => createElement('span', null, 'i');
        export const Switch = ({ checked, onChange, label, ...p }) => createElement('button', { type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': label, onClick: () => onChange?.(!checked), ...p });
        export const Tag = ({ children }) => createElement('span', null, children);
        export const Tooltip = ({ children }) => children;`,
      loader: 'js',
      resolveDir: dirname(resolve('src/client.tsx')),
    }));
  },
};

async function clientBundle() {
  const result = await build({
    stdin: {
      contents: `${await readFile('src/client.tsx', 'utf8')}
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
window.HarnessProvider = { createElement, createRoot, HarnessSelect, HarnessPermission, HarnessModel, styles, markStyles, zh };`,
      resolveDir: resolve('src'),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    nodePaths,
    logLevel: 'warning',
    plugins: [stubPrimitives],
  });
  return result.outputFiles[0].text;
}

test('移动端底部 Harness、权限和模型选择框始终位于视口内且不造成横向溢出', async () => {
  const script = await clientBundle();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 520 } });
    page.setDefaultTimeout(3000);
    await page.setContent(`<!doctype html>
      <style>
        html,body{margin:0;padding:0;height:100%}
        .composer{position:fixed;left:12px;right:12px;bottom:12px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:8px;box-sizing:border-box;container-type:inline-size}
        .tools{display:flex;align-items:center;gap:8px;min-width:0}
        .trailing{display:flex;align-items:center;gap:8px;flex:none;margin-left:auto}
        .btn{width:32px;height:32px;flex:none}
      </style>
      <div class="composer">
        <div class="tools"><button class="btn">+</button><div id="harness"></div><div id="perm"></div></div>
        <div class="trailing"><div id="model"></div><button class="btn">↑</button></div>
      </div>`);
    await page.addScriptTag({ content: script });
    await page.evaluate(() => {
      const { createElement, createRoot, HarnessSelect, HarnessPermission, HarnessModel, styles, zh } = window.HarnessProvider;
      document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
      const t = key => zh[key] ?? key;
      const state = {
        harness: 'antigravity',
        locked: false,
        model: 'gemini-4-neon-high',
        thinking: 'high',
        permission: 'default',
        configs: {},
        availableHarnesses: ['dsh', 'codex', 'claude-code', 'antigravity', 'custom-long-acp-provider'],
        harnessCatalog: [
          { id: 'dsh', label: 'DSH 原生', kind: 'dsh' },
          { id: 'codex', label: 'Codex', kind: 'codex' },
          { id: 'claude-code', label: 'Claude Code', kind: 'claude-code' },
          { id: 'antigravity', label: 'Antigravity', kind: 'antigravity' },
          { id: 'custom-long-acp-provider', label: 'Very Long Custom External ACP Harness Name', kind: 'antigravity' },
        ],
      };
      const catalog = {
        models: [
          { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High Performance Extended Context)', resolved: 'models/gemini-4-neon-experimental-20261224-long-identifier', thinkingOptionIds: ['low', 'medium', 'high'] },
          { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (Extended Reasoning)', resolved: 'anthropic/claude-opus-5-5-20261201', thinkingOptionIds: ['low', 'high'] },
        ],
        defaultModel: { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High Performance Extended Context)' },
        thinkingOptions: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }],
        defaultThinkingOptionId: 'high',
        permissionModes: [
          { id: 'default', label: 'Default', dangerous: false },
          { id: 'plan', label: 'Plan', dangerous: false },
          { id: 'bypassPermissions', label: 'Bypass', dangerous: true },
        ],
        defaultPermissionModeId: 'default',
      };
      const useSessions = pick => pick({ byId: { s: { id: 's', running: false, blank: false, retainedBy: { mainView: 1 } } } });
      const base = {
        sessionId: 's',
        t,
        useSessions,
        read: async () => state,
        models: async () => catalog,
        select: async (_, harness) => ({ ...state, harness }),
        selectModel: async (_, model) => ({ ...state, model }),
        selectThinking: async (_, thinking) => ({ ...state, thinking }),
        selectPermission: async (_, permission) => ({ ...state, permission }),
        selectConfig: async () => state,
        quota: async () => null,
        viewing: async () => null,
        modelProvider: () => null,
        changed: () => {},
        subscribe: () => () => {},
        secretStatus: async () => null,
        answerSecret: async () => ({ accepted: true }),
        recover: async () => ({ ...state, detail: '' }),
        confirmRewind: async () => state,
        setTeamMode: async () => null,
      };
      createRoot(document.getElementById('harness')).render(createElement(HarnessSelect, base));
      createRoot(document.getElementById('perm')).render(createElement(HarnessPermission, base));
      createRoot(document.getElementById('model')).render(createElement(HarnessModel, base));
    });

    const assertInViewport = async label => {
      await page.waitForFunction(() => {
        const menu = document.querySelector('.hp-menu');
        if (!menu) return false;
        const r = menu.getBoundingClientRect();
        return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
      }, undefined, { timeout: 1500 });
      const info = await page.evaluate(() => {
        const r = document.querySelector('.hp-menu').getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight, scrollWidth: document.documentElement.scrollWidth };
      });
      assert.ok(info.left >= 0 && info.right <= info.vw, `${label} 横向越界: ${JSON.stringify(info)}`);
      assert.ok(info.top >= 0 && info.bottom <= info.vh, `${label} 纵向越界: ${JSON.stringify(info)}`);
      assert.ok(info.scrollWidth <= info.vw, `${label} 导致页面横向滚动: ${JSON.stringify(info)}`);
    };

    // 1. Harness 选择框（包含长名称，位于 + 按钮右侧）
    const harnessBtn = page.locator('#harness button.hp-chip');
    await harnessBtn.click();
    await assertInViewport('HarnessSelect (375px)');
    await harnessBtn.click();

    // 2. 权限选择框（包含长说明文字）
    const permBtn = page.locator('#perm button.hp-chip');
    await permBtn.click();
    await assertInViewport('HarnessPermission (375px)');
    await permBtn.click();

    // 3. 模型选择框（位于发送按钮左侧，切换到宽模型列表面板时不可向左超出屏幕）
    const modelBtn = page.locator('#model button.hp-chip');
    await modelBtn.click();
    await assertInViewport('HarnessModel root (375px)');
    await page.locator('.hp-menu .hp-cell').first().click();
    await assertInViewport('HarnessModel models pane (375px)');

    // 4. 进一步缩小到 320×340（模拟小屏或软键盘弹起）
    await page.setViewportSize({ width: 320, height: 340 });
    await assertInViewport('HarnessModel models pane (320x340)');
  } finally {
    await browser.close();
  }
});

test('左侧边栏 Antigravity 图标使用官方矢量形状与四色渐变，关闭态回退为灰色', async () => {
  const script = await clientBundle();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 200 } });
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: script });
    const result = await page.evaluate(() => {
      const { markStyles } = window.HarnessProvider;
      document.head.append(Object.assign(document.createElement('style'), {
        textContent: `:root{--dsw-alias-label-tertiary:rgb(128, 128, 128)}${markStyles}`,
      }));
      document.getElementById('root').innerHTML = `
        <div id="live" data-hp-harness="antigravity"><span></span></div>
        <div id="closed" data-hp-harness="antigravity" data-hp-closed=""><span></span></div>
      `;
      const live = getComputedStyle(document.querySelector('#live > span'), '::before');
      const closed = getComputedStyle(document.querySelector('#closed > span'), '::before');
      return {
        liveMask: live.maskImage || live.webkitMaskImage,
        liveBgImage: live.backgroundImage,
        liveBgColor: live.backgroundColor,
        closedMask: closed.maskImage || closed.webkitMaskImage,
        closedBgImage: closed.backgroundImage,
        closedBgColor: closed.backgroundColor,
      };
    });
    assert.match(result.liveMask, /175\.277/, '应使用 Antigravity 官方 SVG 路径而非简陋折线 A');
    assert.doesNotMatch(result.liveMask, /M2%2020%2010%204h4l8%2016/, '不应残留旧版折线 A 路径');
    assert.match(result.liveBgImage, /radial-gradient/, '激活态应渲染官方四色渐变');
    assert.equal(result.closedBgImage, 'none', '关闭态应移除彩色渐变');
    assert.equal(result.closedBgColor, 'rgb(128, 128, 128)', '关闭态应回退为中性灰色');
    assert.match(result.closedMask, /175\.277/, '关闭态保持官方图标轮廓');
  } finally {
    await browser.close();
  }
});

test('sidebarAgentBoard 设置默认关闭不挂载 Agent 看板，实时切换后立即生效并可恢复', async () => {
  const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
  const bundle = await build({
    stdin: { contents: await readFile('src/client.tsx', 'utf8'), resolveDir: resolve('src'), loader: 'tsx' },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
  });
  const styleNodes = [];
  const module = { exports: {} };
  runInNewContext(bundle.outputFiles[0].text, {
    module,
    exports: module.exports,
    require,
    document: {
      createElement: () => {
        const node = { textContent: '', setAttribute() {}, remove() {} };
        styleNodes.push(node);
        return node;
      },
      head: { append() {} },
      body: {},
      querySelectorAll: () => [],
    },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setInterval: () => 1,
    clearInterval() {},
  });
  const activeOverlays = new Set();
  const slots = {
    inject(_name, register) { return register(); },
    register(options) {
      if (options.name === 'shell.overlay' && options.id) activeOverlays.add(options.id);
      return () => { if (options.name === 'shell.overlay' && options.id) activeOverlays.delete(options.id); };
    },
    entries: () => [],
    subscribe: () => () => {},
  };
  let sidebarAgentBoard = false;
  const formListeners = new Set();
  const form = {
    getSnapshot: () => ({ status: 'ready', value: { sidebarAgentBoard }, user: {}, writable: true, revision: 1, base: undefined, mode: 'host' }),
    subscribe: fn => { formListeners.add(fn); return () => formListeners.delete(fn); },
    set: async () => true,
    unset: async () => true,
  };
  const configForms = { get: () => form, whileServed: (_ns, reg) => reg(new Set()) };
  const remote = {
    async $mount() { return () => {}; },
    $on: () => () => {},
    harness: {
      readSettings: async () => ({ ok: true, value: { value: { sidebarAgentBoard }, user: {}, revision: 1, writable: true } }),
    },
  };
  await module.exports.apply({
    remote,
    locale: { register() { return () => {}; }, bind: () => key => key },
    effect(fn) { fn(); },
    get: () => undefined,
    inject(keys, apply) {
      if (keys.includes('configForms')) apply({ slots, configForms, remote, on: () => () => {}, effect(fn) { fn(); } });
      else if (keys.includes('slots') && keys.includes('remote.harness') && keys.length === 2) apply({ slots, remote, effect(fn) { fn(); } });
    },
  });
  const markSheet = () => styleNodes.find(node => node.textContent.includes('[data-hp-harness="antigravity"]'))?.textContent ?? '';
  assert.equal(activeOverlays.has('harness-agents'), false, '默认关闭时不应挂载 Agent 运行看板');
  assert.doesNotMatch(markSheet(), /\[class\*="_panelList"\]\{order:1/, '默认关闭时不应重排左侧面板入口');

  // 开启开关：立即挂载 Agent 运行看板并应用横向图标栏样式
  sidebarAgentBoard = true;
  for (const fn of formListeners) fn();
  assert.equal(activeOverlays.has('harness-agents'), true, '开启后应立即挂载 Agent 运行看板');
  assert.match(markSheet(), /\[class\*="_panelList"\]\{order:1/, '开启后应启用横向面板图标栏样式');

  // 关闭开关：立即卸载并还原原生侧边栏样式
  sidebarAgentBoard = false;
  for (const fn of formListeners) fn();
  assert.equal(activeOverlays.has('harness-agents'), false, '再次关闭后应立即卸载 Agent 运行看板');
  assert.doesNotMatch(markSheet(), /\[class\*="_panelList"\]\{order:1/, '再次关闭后应恢复原生纵向面板样式');
});

test('外部 Harness 渲染上下文圆环时自动隐藏宿主重复的原生 ContextMeter，切回原生后恢复显示', async () => {
  const script = await clientBundle();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 640, height: 200 } });
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: script });
    const result = await page.evaluate(() => {
      const { styles } = window.HarnessProvider;
      document.head.append(Object.assign(document.createElement('style'), { textContent: styles }));
      const dockHtml = (withExternal, nativeLabel) => `
        <div data-composer-dock>
          <span data-slot="conversation.composer.dock" style="display:contents">
            <span data-slot-item><span class="stats">14 轮 322 步</span></span>
            ${withExternal ? '<span data-slot-item><span class="hp-anchor"><button type="button" class="hp-ring" aria-label="上下文已用 34%">34%</button></span></span>' : ''}
          </span>
          <span class="ContextMeter_root_abc"><button type="button" aria-label="${nativeLabel}">100%</button></span>
        </div>`;
      const measure = (withExternal, nativeLabel) => {
        document.getElementById('root').innerHTML = dockHtml(withExternal, nativeLabel);
        const dock = document.querySelector('[data-composer-dock]');
        const nativeWrap = dock.querySelector('.ContextMeter_root_abc');
        const extBtn = dock.querySelector('.hp-ring');
        const stats = dock.querySelector('.stats');
        return {
          nativeDisplay: getComputedStyle(nativeWrap).display,
          extDisplay: extBtn ? getComputedStyle(extBtn).display : null,
          statsDisplay: getComputedStyle(stats).display,
        };
      };
      return {
        extZh: measure(true, '上下文已用 100%'),
        extEn: measure(true, '100% of context used'),
        nativeZh: measure(false, '上下文已用 100%'),
        nativeEn: measure(false, '100% of context used'),
      };
    });
    assert.equal(result.extZh.nativeDisplay, 'none', '外部 Harness 中文界面应隐藏重复的宿主 ContextMeter');
    assert.notEqual(result.extZh.extDisplay, 'none', '外部 Harness 自己的上下文圆环保持可见');
    assert.notEqual(result.extZh.statsDisplay, 'none', '轮次/步数统计保持可见');
    assert.equal(result.extEn.nativeDisplay, 'none', '外部 Harness 英文界面也应隐藏重复的宿主 ContextMeter');
    assert.notEqual(result.nativeZh.nativeDisplay, 'none', '切回 DSH 原生会话（中文）应恢复显示宿主 ContextMeter');
    assert.notEqual(result.nativeEn.nativeDisplay, 'none', '切回 DSH 原生会话（英文）应恢复显示宿主 ContextMeter');
  } finally {
    await browser.close();
  }
});
