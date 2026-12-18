import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { HarnessModel } from './contracts.js';

// WorkBuddy AI ships an executable named codebuddy. A standalone installation is a different product.
export function workbuddyCommand(env: NodeJS.ProcessEnv) {
  const bin = env.WORKBUDDY_BIN?.trim();
  if (!bin) return '/Applications/WorkBuddy AI.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy';
  try {
    const path = realpathSync(bin);
    if (!path.endsWith(join('cli', 'bin', 'codebuddy'))) return;
    const product = JSON.parse(readFileSync(join(dirname(path), '..', 'product.json'), 'utf8'));
    if (product.applicationName === 'workbuddy-ai' && product.dataFolderName === '.workbuddy-ai') return path;
  } catch { return; }
}

const productSchema = z.object({
  applicationName: z.literal('workbuddy-ai'),
  dataFolderName: z.literal('.workbuddy-ai'),
  agents: z.array(z.object({ name: z.string(), models: z.array(z.string()).optional() })),
  models: z.array(z.object({ id: z.string().min(1), name: z.string(), credits: z.string().optional() })).nonempty(),
  modelPromotions: z.array(z.object({
    kind: z.string(), enabled: z.boolean().optional(), modelIds: z.array(z.string()),
    schedule: z.object({ validFrom: z.string(), validUntil: z.string() }).optional(),
    discount: z.object({ discountedCredits: z.string().optional() }).optional(),
  })).default([]),
  modelTiers: z.array(z.object({
    enabled: z.boolean().optional(), accessMode: z.string(), modelIds: z.array(z.string()),
    badge: z.object({ label: z.string() }).optional(),
  })).default([]),
});

// The bundled CLI writes its own fallback catalog to cache with the same product name.
const fallbackId = /^(?:default|fast|balanced|primary|deep)-model$/;
function desktopProduct(dir: string) {
  for (const folder of ['product-snapshots', 'cache']) {
    const root = join(dir, folder);
    let entries;
    try { entries = readdirSync(root, { withFileTypes: true }); } catch { continue; }
    const files = entries.flatMap(entry => {
      if (!entry.isFile() || !/^acc-product-config-v3-.*\.json$/.test(entry.name)) return [];
      const path = join(root, entry.name);
      try { return [{ path, time: statSync(path).mtimeMs }]; } catch { return []; }
    });
    for (const { path } of files.sort((a, b) => b.time - a.time)) {
      try {
        const product = productSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
        const ids = product.agents.find(agent => agent.name === 'cli')?.models;
        if (!ids?.length || ids.some(id => fallbackId.test(id) || !product.models.some(m => m.id === id))) continue;
        return { path, product: { ...product, models: product.models.filter(m => ids.includes(m.id)) } };
      } catch { /* Desktop may rotate or replace a snapshot during startup. */ }
    }
  }
}

function rate(value?: string) {
  const match = value?.trim().match(/^x?(\d+(?:\.\d+)?)(?:x|×)?(?:\s+credits)?$/i);
  if (!match) return;
  const [whole, fraction = ''] = match[1]!.split('.');
  return whole + '.' + fraction.padEnd(2, '0') + '×';
}

export function workbuddyRuntime(env: NodeJS.ProcessEnv, external: boolean) {
  const folder = env.WORKBUDDY_DATA_FOLDER_NAME?.trim() || '.workbuddy-ai';
  const dir = env.WORKBUDDY_CONFIG_DIR?.trim() || join(env.HOME || homedir(), folder);
  const snapshot = desktopProduct(dir);
  if (!snapshot && !external) throw Object.assign(new Error('未找到有效的 WorkBuddy AI 产品配置，请先打开桌面应用并登录后重试。'), { code: 'authenticationRequired' });
  for (const key of Object.keys(env)) if (key.startsWith('CODEBUDDY_') || key.startsWith('ACC_PRODUCT_CONFIG')) delete env[key];
  Object.assign(env, {
    WORKBUDDY_CONFIG_DIR: dir, CODEBUDDY_CONFIG_DIR: dir, WORKBUDDY_DATA_FOLDER_NAME: folder, CODEBUDDY_PROJECT_CONFIG_DIR: folder,
    CODEBUDDY_FORCE_LITE_WB_BUNDLE: '1', CODEBUDDY_FORCE_HEADLESS_BUNDLE: '1', CODEBUDDY_DISABLE_PRODUCT_CACHE: '1',
    CODEBUDDY_HOST: 'workbuddy-desktop', CODEBUDDY_PLUGIN_BACKGROUND_MANAGEMENT: '0', DISABLE_AUTOUPDATER: '1',
    ...(snapshot ? { ACC_PRODUCT_CONFIG_PATH: snapshot.path } : {}),
  });
  const product = snapshot?.product;
  return (models: HarnessModel[], current?: string): HarnessModel[] => {
    if (!product) return [];
    const now = Date.now();
    const promotions = product.modelPromotions.filter(p => p.kind === 'discount');
    const active = promotions.filter(p => p.enabled !== false &&
      (!p.schedule || Date.parse(p.schedule.validFrom) <= now && now < Date.parse(p.schedule.validUntil)));
    const items = product.models.filter(m => models.some(model => model.ref.id === m.id));
    if (!external && (!items.length || current && fallbackId.test(current))) throw new Error('WorkBuddy 未加载桌面模型，请重新打开 WorkBuddy AI 后重试。');
    return models.flatMap(({ resolvedModelLabel, ...model }) => {
      const id = model.ref.id;
      const item = items.find(m => m.id === id);
      if (!item) return [];
      const promotion = active.find(p => p.modelIds.includes(id));
      // Hide the alternate route only for promotion pairs. Never relabel a session already using the other id.
      const alternate = items.find(m => m.id !== id && m.name === item.name);
      if (alternate && !promotion && id !== current &&
          (active.some(p => p.modelIds.includes(alternate.id)) || promotions.some(p => p.modelIds.includes(id)))) return [];
      const tier = product.modelTiers.find(t => t.enabled !== false && t.accessMode === 'paywall' && t.modelIds.includes(id));
      const price = rate(promotion?.discount?.discountedCredits) ?? rate(item.credits) ?? rate(resolvedModelLabel);
      const billingLabel = [tier?.badge?.label, price].filter(Boolean).join(' · ');
      return [{ ...model, label: item.name, ...(billingLabel ? { billingLabel } : {}) }];
    });
  };
}
