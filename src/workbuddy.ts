import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { creditQuotaSchema, type HarnessModel } from './contracts.js';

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

function workbuddyPaths(env: NodeJS.ProcessEnv) {
  const folder = env.WORKBUDDY_DATA_FOLDER_NAME?.trim() || '.workbuddy-ai';
  return { folder, dir: resolve(env.WORKBUDDY_CONFIG_DIR?.trim() || join(env.HOME || homedir(), folder)) };
}

export function workbuddyRuntime(env: NodeJS.ProcessEnv, external: boolean) {
  const { dir, folder } = workbuddyPaths(env);
  const snapshot = desktopProduct(dir);
  if (!snapshot && !external) throw Object.assign(new Error('未找到有效的 WorkBuddy AI 产品配置，请先打开桌面应用并登录后重试。'), { code: 'authenticationRequired' });
  for (const key of Object.keys(env)) if (key.startsWith('CODEBUDDY_') || key.startsWith('ACC_PRODUCT_CONFIG')) delete env[key];
  Object.assign(env, {
    WORKBUDDY_CONFIG_DIR: dir, CODEBUDDY_CONFIG_DIR: dir, WORKBUDDY_DATA_FOLDER_NAME: folder, CODEBUDDY_PROJECT_CONFIG_DIR: folder,
    CODEBUDDY_FORCE_LITE_WB_BUNDLE: '1', CODEBUDDY_FORCE_HEADLESS_BUNDLE: '1', CODEBUDDY_DISABLE_PRODUCT_CACHE: '1',
    CODEBUDDY_HOST: 'workbuddy-desktop', CODEBUDDY_PLUGIN_BACKGROUND_MANAGEMENT: '0', DISABLE_AUTOUPDATER: '1',
    ...(snapshot ? { ACC_PRODUCT_CONFIG_PATH: snapshot.path } : {}),
  });
  // The CLI stores auth under HOME independently of WORKBUDDY_CONFIG_DIR. Never reauthenticate the desktop account.
  if (!external) {
    env.HOME = join(dir, 'dsh-cli-home');
    mkdirSync(env.HOME, { recursive: true, mode: 0o700 });
    if (!lstatSync(env.HOME).isDirectory()) throw new Error('WorkBuddy 独立登录目录不能是符号链接。');
    if (process.platform === 'win32') env.USERPROFILE = env.HOME;
  }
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

// Use the desktop's own authenticated pipe. Login tokens and IPC tickets stay inside its client.
const queryCredits = `
import base64, json, sys
sys.path.insert(0, sys.argv[1])
from workbuddy_ipc import connect
with connect(client_id="dsh-harness-provider", client_kind="plugin") as client:
    reply = client.get_pipe("wb.request").invoke("http.fetch", {
        "method": "POST", "path": sys.argv[2], "headers": {"content-type": "application/json"}, "body_b64": "e30="
    }, timeout=7)
    if reply["status"] == 200:
        sys.stdout.buffer.write(base64.b64decode(reply["body_b64"], validate=True))
`;

const amount = z.union([z.number(), z.string().regex(/^\d+(?:\.\d+)?$/)]).transform(Number).pipe(z.number().finite().nonnegative());
const summary = z.object({
  SubscriptionPackageName: z.string().optional(),
  Packages: z.array(z.object({ CycleRemainCapacity: amount, CycleTotalCapacity: amount, CycleUsedCapacity: amount })),
});
const enterpriseUsage = z.object({
  limitNum: z.union([z.literal(-1), amount]), credit: amount, cycleResetTime: z.union([z.string(), z.number()]).nullish(),
});

const cliAuth = z.object({
  account: z.object({ uid: z.string().optional(), enterpriseId: z.string().optional() }).optional(),
  auth: z.object({ accessToken: z.string().min(1), domain: z.string().min(1), expiresAt: z.number().optional() }),
});

function cliAuthPath(dir: string) {
  const home = join(dir, 'dsh-cli-home');
  for (const base of [
    join(home, 'Library', 'Application Support', 'CodeBuddyExtension'),
    join(home, 'AppData', 'Local', 'CodeBuddyExtension'),
    join(home, '.local', 'share', 'CodeBuddyExtension'),
  ]) {
    const path = join(base, 'Data', 'Public', 'auth', 'workbuddy-desktop-ai.info');
    if (existsSync(path)) return path;
  }
}

function creditsFrom(response: unknown, enterprise: boolean) {
  const body = z.object({ code: z.number(), data: z.unknown() }).passthrough().parse(response);
  if (body.code !== 0) return null;
  const base = { kind: 'credits' as const, source: 'workbuddy' as const, plan: null, resetsAt: null };
  if (enterprise) {
    const { limitNum, credit, cycleResetTime } = enterpriseUsage.parse((body.data as { data?: unknown } | null)?.data ?? body.data);
    const reset = cycleResetTime ? new Date(cycleResetTime) : null;
    return creditQuotaSchema.parse({ ...base, total: limitNum === -1 ? null : limitNum, used: credit,
      remaining: limitNum === -1 ? null : Math.max(0, limitNum - credit), resetsAt: reset?.toJSON() ?? null });
  }
  const { Packages, SubscriptionPackageName } = summary.parse(body.data);
  const sum = (key: keyof typeof Packages[number]) => Packages.reduce((n, item) => n + item[key], 0);
  return creditQuotaSchema.parse({ ...base, plan: SubscriptionPackageName?.trim() || null,
    total: sum('CycleTotalCapacity'), used: sum('CycleUsedCapacity'), remaining: sum('CycleRemainCapacity') });
}

async function directCredits(dir: string, fetchImpl: typeof fetch) {
  const path = cliAuthPath(dir);
  if (!path) return null;
  const { account, auth } = cliAuth.parse(JSON.parse(readFileSync(path, 'utf8')));
  if (auth.expiresAt !== undefined && auth.expiresAt <= Date.now()) return null;
  const domain = auth.domain.trim();
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(domain)) return null;
  const uid = account?.uid?.trim(), enterpriseId = account?.enterpriseId?.trim();
  const headers: Record<string, string> = {
    Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${auth.accessToken}`,
    'X-Domain': domain, ...(uid ? { 'X-User-Id': uid } : {}),
    ...(enterpriseId ? { 'X-Enterprise-Id': enterpriseId, 'X-Tenant-Id': enterpriseId } : {}),
  };
  const response = await fetchImpl(`https://${domain}${enterpriseId ? '/v2/billing/meter/get-enterprise-user-usage' : '/billing/meter/get-user-resource-summary'}`, {
    method: 'POST', headers, body: '{}', redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  return creditsFrom(await response.json(), !!enterpriseId);
}

async function desktopCredits(env: NodeJS.ProcessEnv, dir: string) {
  const bin = workbuddyCommand(env);
  if (!bin || !existsSync(join(dir, 'wbipc/endpoint.json'))) return null;
  const library = join(dirname(bin), '../../resources/plugins/workbuddy-builtin/skills/library');
  const account = JSON.parse(readFileSync(join(dir, 'storage/skeleton/account-snapshot.json'), 'utf8')).primary;
  const enterprise = !!account.enterpriseId;
  const path = enterprise ? '/v2/billing/meter/get-enterprise-user-usage' : '/billing/meter/get-user-resource-summary';
  const { stdout } = await promisify(execFile)('python3', ['-ISB', '-c', queryCredits, library, path], {
    env: { HOME: env.HOME, PATH: env.PATH, WORKBUDDY_CONFIG_DIR: dir }, timeout: 10_000,
  });
  return creditsFrom(JSON.parse(stdout), enterprise);
}

export async function workbuddyCredits(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch = fetch) {
  const { dir } = workbuddyPaths(env);
  try { const credits = await directCredits(dir, fetchImpl); if (credits) return credits; } catch { /* Fall back to the desktop pipe. */ }
  try { return await desktopCredits(env, dir); } catch { return null; }
}
