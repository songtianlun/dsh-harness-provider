import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { Context } from '@deepseek-ai/cordis';
import { HarnessService } from '../dist/dsh.js';

test('后端 watchDispatch 与 answerDispatch 支持派发前修改 Harness/模型/强度/权限/worktree 及取消', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dispatch-confirm-'));
  const ctx = new Context();
  ctx.provide('typert', { register: () => () => {} });
  ctx.provide('sessionController', { prompt() {}, fork() {}, selectModel() {}, updateQueue() {} });
  const stubAdapter = {
    async open() { throw new Error('not used'); },
    async inspect() { return { catalog: { models: [], thinkingOptions: [] }, skills: [] }; },
    async close() {},
  };
  const settings = () => ({
    defaultHarness: 'dsh',
    idleCloseSeconds: 600,
    branchContextChars: 40000,
    requestTimeoutSeconds: 30,
    sessionLoadTimeoutSeconds: 30,
    toolOutputChars: 12000,
    catalogCacheSeconds: 60,
    quotaCacheSeconds: 60,
    antigravityQuotaSeconds: 60,
    pluginCacheSeconds: 60,
    recoveryCheckSeconds: 30,
    progressFeedback: false,
    progressFeedbackText: '',
    acpStderr: false,
    dispatchModels: {
      codex: { model: 'gpt-5.4', thinking: 'high' },
      'claude-code': { model: 'claude-sonnet-4-6', thinking: 'medium' },
    },
    dispatchPermissions: {
      codex: 'agent-full-access',
      'claude-code': 'acceptEdits',
    },
    builtinHarnesses: {},
    customHarnessOverrides: {},
  });
  const service = new HarnessService(ctx, root, { codex: stubAdapter, 'claude-code': stubAdapter }, settings);
  const ac = new AbortController();
  try {
    // 订阅 watchDispatch，激活前端弹框确认
    const stream = service.watchDispatch({}, ac.signal)[Symbol.asyncIterator]();
    const initial = await stream.next();
    assert.equal(initial.value, null);

    // 1. 触发派发确认并修改 Harness/模型/强度/权限
    const confirmPromise = service.confirmTeammateDispatch('lead-1', {
      harness: 'codex',
      task: '实现派发确认弹窗',
      name: 'ui-worker',
    }, root, false, new AbortController().signal);

    const first = await stream.next();
    assert.ok(first.value);
    assert.equal(first.value.harness, 'codex');
    assert.equal(first.value.name, 'ui-worker');
    assert.equal(first.value.task, '实现派发确认弹窗');
    const codexRow = first.value.availableHarnesses.find(h => h.id === 'codex');
    const claudeRow = first.value.availableHarnesses.find(h => h.id === 'claude-code');
    assert.deepEqual(codexRow?.defaults, { model: 'gpt-5.4', thinking: 'high', permission: 'agent-full-access' });
    assert.deepEqual(claudeRow?.defaults, { model: 'claude-sonnet-4-6', thinking: 'medium', permission: 'acceptEdits' });

    const accepted = await service.answerDispatch({
      id: first.value.id,
      harness: 'claude-code',
      model: 'claude-opus-4-6',
      thinking: 'max',
      permission: 'bypassPermissions',
    });
    assert.equal(accepted.accepted, true);
    const cleared = await stream.next();
    assert.equal(cleared.value, null);

    const confirmed = await confirmPromise;
    assert.equal(confirmed.request.harness, 'claude-code');
    assert.equal(confirmed.request.model, 'claude-opus-4-6');
    assert.equal(confirmed.request.thinking, 'max');
    assert.equal(confirmed.permission, 'bypassPermissions');

    // 2. 取消派发时抛出明确取消错误
    const cancelPromise = service.confirmTeammateDispatch('lead-1', {
      harness: 'codex',
      task: '取消测试',
    }, root, false, new AbortController().signal);
    const second = await stream.next();
    assert.ok(second.value);
    await service.answerDispatch({ id: second.value.id, cancelled: true });
    await assert.rejects(cancelPromise, /已取消派出队友/);
  } finally {
    ac.abort();
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('前端 DispatchConfirmOverlay 预填后台配置、切换 Harness 联动模型与权限，并产出桌面与手机截图', async () => {
  const require = createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
  const bundle = await build({
    stdin: {
      contents: await readFile('src/client.tsx', 'utf8') + `
import { createRoot } from 'react-dom/client';
window.answers = [];
let emit, latest = null;
const subscribe = fn => { emit = fn; if (latest !== null) fn(latest); return () => { emit = null; }; };
const catalogs = {
  codex: {
    models: [
      { id: 'gpt-5.4', label: 'GPT-5.4', thinkingOptionIds: ['low', 'medium', 'high'] },
      { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', thinkingOptionIds: ['low', 'medium'] },
    ],
    defaultModel: { id: 'gpt-5.4', label: 'GPT-5.4' },
    thinkingOptions: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }],
    defaultThinkingOptionId: 'medium',
    permissionModes: [{ id: 'read-only', label: 'Read only' }, { id: 'workspace-write', label: 'Workspace access' }, { id: 'agent', label: 'Approve for me' }, { id: 'agent-full-access', label: 'Full access' }],
    defaultPermissionModeId: 'agent',
  },
  'claude-code': {
    models: [
      { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', thinkingOptionIds: ['medium', 'high'] },
      { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', thinkingOptionIds: ['high', 'max'] },
    ],
    defaultModel: { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
    thinkingOptions: [{ id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }, { id: 'max', label: 'Max' }],
    defaultThinkingOptionId: 'medium',
    permissionModes: [{ id: 'default', label: 'Default' }, { id: 'acceptEdits', label: 'Accept edits' }, { id: 'bypassPermissions', label: 'Full access' }],
    defaultPermissionModeId: 'default',
  },
  dsh: {
    models: [{ id: 'deepseek/reasoner', label: 'DeepSeek Reasoner' }],
    defaultModel: { id: 'deepseek/reasoner', label: 'DeepSeek Reasoner' },
    thinkingOptions: [],
    permissionModes: [{ id: 'workspace-write', label: 'Workspace write' }, { id: 'danger-full-access', label: 'Full access' }],
    defaultPermissionModeId: 'workspace-write',
  },
};
const loadModels = async harness => catalogs[harness];
const answer = async payload => { window.answers.push(payload); return { accepted: true }; };
const root = createRoot(document.querySelector('#root'));
const t = (key, vars) => Object.entries(vars ?? {}).reduce((s, [k, v]) => s.replaceAll('{' + k + '}', String(v)), zh[key] ?? key);
root.render(<><style>{styles}</style><DispatchConfirmOverlay subscribe={subscribe} loadModels={loadModels} answer={answer} t={t} /></>);
window.pushDispatch = item => { latest = item; emit?.(item); };`,
      resolveDir: resolve('src'),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    plugins: [{
      name: 'stub-primitives',
      setup(b) {
        b.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'stub', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const Button="button",Switch=()=>null,Tag="span",Tooltip=({children})=>children,IconInfoOutlineRegular=()=>null,MenuSurface="div",useDismissOnOutsidePointer=()=>{};', loader: 'js' }));
      },
    }],
    alias: {
      react: require.resolve('react'),
      'react/jsx-runtime': require.resolve('react/jsx-runtime'),
      'react-dom': require.resolve('react-dom'),
      'react-dom/client': require.resolve('react-dom/client'),
    },
  });

  const sample = {
    id: 'dispatch-1',
    leadSessionId: 'lead-1',
    name: 'frontend-dev',
    task: '检查手机端与桌面端的派发确认弹框布局，并补齐交互测试。',
    cwd: '/Users/demo/projects/dsh-harness-provider',
    harness: 'codex',
    canWorktree: true,
    defaultWorktree: false,
    availableHarnesses: [
      { id: 'dsh', label: 'DSH 原生', kind: 'dsh', defaults: { permission: 'workspace-write' } },
      { id: 'codex', label: 'Codex', kind: 'codex', defaults: { model: 'gpt-5.4', thinking: 'high', permission: 'agent-full-access' } },
      { id: 'claude-code', label: 'Claude Code', kind: 'claude-code', defaults: { model: 'claude-sonnet-4-6', thinking: 'medium', permission: 'acceptEdits' } },
    ],
  };

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 680 } });
    await page.route('http://localhost/**', route => route.fulfill({
      contentType: 'text/html',
      body: `<style>:root{--dsw-alias-label-primary:#f8f8fa;--dsw-alias-label-secondary:#b4b4b8;--dsw-alias-label-tertiary:#8a8a92;--dsw-alias-border-l2:#404044;--dsw-alias-border-l3:#666;--dsw-specific-menu:#202124;--dsw-specific-bubble:#29292c;--dsw-specific-input-major:#2b2c30;--dsw-alias-interactive-bg-hover:rgba(255,255,255,.08);--dsw-alias-brand-primary:#4D6BFE;--dsw-alias-state-error-primary:#f06565}body{margin:0;background:#141517;color:#f8f8fa;font:14px -apple-system,BlinkMacSystemFont,sans-serif}</style><div id="root"></div>`,
    }));
    await page.goto('http://localhost/');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });

    await page.evaluate(item => window.pushDispatch(item), sample);
    const dialog = page.getByRole('dialog', { name: '确认派出队友' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('frontend-dev');
    // 默认预填后台配置的 Codex 模型、强度和权限，均使用项目统一的自定义下拉框而非原生 <select>
    await expect(dialog.locator('select')).toHaveCount(0);
    const modelBtn = dialog.getByRole('button', { name: '模型' });
    const effortBtn = dialog.getByRole('button', { name: '强度' });
    const permBtn = dialog.getByRole('button', { name: '权限' });
    await expect(modelBtn).toContainText('GPT-5.4');
    await expect(effortBtn).toContainText('高');
    await expect(permBtn).toContainText('完全访问权限');
    await page.waitForTimeout(160);
    await mkdir('.cache', { recursive: true });
    await page.screenshot({ path: resolve('.cache/dispatch-confirm-desktop.png') });

    // 切换到 Claude Code，自动切换为 Claude Code 的后台默认配置
    await dialog.getByRole('button', { name: /Claude Code/ }).click();
    await expect(modelBtn).toContainText('Claude Sonnet 4.6');
    await expect(effortBtn).toContainText('中');
    await expect(permBtn).toContainText('接受编辑');

    // 通过自定义下拉菜单修改模型、强度、权限并启用独立 worktree
    await modelBtn.click();
    await page.getByRole('menu', { name: '模型' }).getByRole('menuitemradio', { name: 'Claude Opus 4.6' }).click();
    await effortBtn.click();
    await page.getByRole('menu', { name: '强度' }).getByRole('menuitemradio', { name: '最大' }).click();
    await permBtn.click();
    await page.getByRole('menu', { name: '权限' }).getByRole('menuitemradio', { name: '完全权限' }).click();
    await dialog.getByRole('button', { name: '使用独立 worktree', exact: true }).click();

    // 手机端窄屏截图核对
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(160);
    await page.screenshot({ path: resolve('.cache/dispatch-confirm-mobile.png') });

    // 提交确认并校验传回参数
    await dialog.getByRole('button', { name: '确认派出', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const answers = await page.evaluate(() => window.answers);
    assert.deepEqual(answers, [{
      id: 'dispatch-1',
      harness: 'claude-code',
      model: 'claude-opus-4-6',
      thinking: 'max',
      permission: 'bypassPermissions',
      worktree: true,
    }]);
  } finally {
    await browser.close();
  }
});
