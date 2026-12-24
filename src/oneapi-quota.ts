/**
 * Quota of a Claude Code distribution whose model traffic goes through a OneAPI gateway (ducc). The gateway answers
 * in yuan; ducc's own status line shows the same numbers.
 *
 * ducc hands `BAIDU_CC_USERNAME`, `DUCC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL` to the Claude Code engine it starts, so
 * running sessions provide these credentials; native DSH models can also reuse Ducc’s persisted Comate login.
 */
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { Quota } from './native-quota.js';
import { modelStatusSchema, type ModelStatus } from './contracts.js';

const run = promisify(execFile);

/** `NAME=value` entries of one process's environment; null when it cannot be read (gone, another user's, unsupported). */
export type ProcessEnvironmentReader = (pid: string) => Promise<Record<string, string> | null>;

/** What a running ducc session carries; the gateway address comes from the session, so a different deployment needs no setting. */
export interface OneApiCredentials { baseURL: string; username: string; token: string }

/** The Claude Code engine ducc starts, below its own install directory: the process that carries the credentials. */
const DUCC_ENGINE_COMMAND = 'claude-code/bin/claude.exe';
/** The ducc launcher: same install directory, but it holds no credentials. */
const DUCC_LAUNCHER_COMMAND = 'bin/ducc';

interface ProcessRow { pid: string; command: string }

async function listProcesses(): Promise<ProcessRow[]> {
  if (process.platform === 'linux') {
    return readdirSync('/proc').flatMap(name => {
      if (!/^\d+$/.test(name)) return [];
      try { return [{ pid: name, command: readFileSync(`/proc/${name}/cmdline`, 'utf8').replaceAll('\0', ' ') }]; } catch { return []; }
    });
  }
  const { stdout } = await run('ps', ['-axo', 'pid=,command='], { maxBuffer: 64 * 1024 * 1024 });
  return stdout.split('\n').flatMap(line => {
    const match = line.trim().match(/^(\d+)\s+(.*)$/);
    return match ? [{ pid: match[1]!, command: match[2]! }] : [];
  });
}

/**
 * macOS has no /proc; `ps eww` prints the command and then the environment on one line, all space-separated, so a
 * value's own spaces cannot be told from separators. Entries are cut at each `NAME=`, which keeps a value intact up
 * to the next variable; a later entry wins over a `NAME=` look-alike among the command's arguments.
 */
export function parsePsEnvironment(line: string): Record<string, string> {
  const cuts = [...line.matchAll(/(?:^|\s)([A-Za-z_][A-Za-z0-9_]*)=/g)];
  return Object.fromEntries(cuts.map((cut, index) => [cut[1]!, line.slice(cut.index + cut[0].length, cuts[index + 1]?.index ?? line.length).trim()]));
}

async function readDarwinEnvironment(pid: string): Promise<Record<string, string> | null> {
  try {
    const { stdout } = await run('ps', ['eww', '-o', 'command=', '-p', pid], { maxBuffer: 64 * 1024 * 1024 });
    return parsePsEnvironment(stdout.split('\n')[0] ?? '');
  } catch { return null; }
}

function readLinuxEnvironment(pid: string): Promise<Record<string, string> | null> {
  try {
    return Promise.resolve(Object.fromEntries(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter(Boolean).map(entry => {
      const at = entry.indexOf('=');
      return [entry.slice(0, at), entry.slice(at + 1)];
    })));
  } catch { return Promise.resolve(null); }
}

/** Credentials of the first running ducc session; null when none is running or none can be read. */
export async function findDuccCredentials(readEnvironment: ProcessEnvironmentReader = process.platform === 'linux' ? readLinuxEnvironment : readDarwinEnvironment, list: () => Promise<ProcessRow[]> = listProcesses): Promise<OneApiCredentials | null> {
  const candidates = (await list()).filter(row => row.command.includes(DUCC_ENGINE_COMMAND) && !row.command.includes(DUCC_LAUNCHER_COMMAND));
  for (const row of candidates) {
    const env = await readEnvironment(row.pid);
    const baseURL = env?.ANTHROPIC_BASE_URL?.trim(), username = env?.BAIDU_CC_USERNAME?.trim(), token = env?.DUCC_AUTH_TOKEN?.trim();
    if (baseURL && username && token) return { baseURL: baseURL.replace(/\/+$/, ''), username, token };
  }
  return null;
}

/**
 * Ducc 2.1.322.3 reads ~/.comate/login-user/<username> as its JWT and uses its installed gateway settings.
 * Multiple saved users have no unambiguous active account, so leave account selection to a running engine.
 */
export function findDuccLoginCredentials(home = homedir()): OneApiCredentials | null {
  try {
    const directory = join(home, '.comate/login-user');
    const users = readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isFile());
    if (users.length !== 1) return null;
    const username = users[0]!.name;
    const token = readFileSync(join(directory, username), 'utf8').trim();
    const settings = z.object({ env: z.object({ ANTHROPIC_BASE_URL: z.url() }) })
      .parse(JSON.parse(readFileSync(join(home, '.baidu-cc/baidu-cc/settings.json'), 'utf8')));
    const baseURL = settings.env.ANTHROPIC_BASE_URL.replace(/\/+$/, '');
    if (!token || /\s/.test(token) || !['http:', 'https:'].includes(new URL(baseURL).protocol)) return null;
    return { baseURL, username, token };
  } catch { return null; }
}

/**
 * ducx: its Codex engine carries `DUCX_USERNAME` and `ONEAPI_AUTH_TOKEN` (the launcher process has no username), and
 * the gateway is the `oneapi` provider of the Codex home it reports.
 */
export async function findDucxCredentials(readEnvironment: ProcessEnvironmentReader = process.platform === 'linux' ? readLinuxEnvironment : readDarwinEnvironment,
  list: () => Promise<ProcessRow[]> = listProcesses): Promise<OneApiCredentials | null> {
  for (const row of (await list()).filter(row => /codex$/i.test(row.command.split(' ')[0] ?? ''))) {
    const env = await readEnvironment(row.pid);
    const home = env?.CODEX_HOME?.trim(), username = env?.DUCX_USERNAME?.trim(), token = env?.ONEAPI_AUTH_TOKEN?.trim();
    if (!home || !username || !token) continue;
    try {
      const base = readFileSync(join(home, 'config.toml'), 'utf8').match(/\[model_providers\.oneapi\][^\[]*?\bbase_url\s*=\s*"([^"]+)"/)?.[1];
      if (base) return { baseURL: new URL(base).origin, username, token };
    } catch { /* no readable config: not a candidate */ }
  }
  return null;
}

// GET {ANTHROPIC_BASE_URL}/openapi/v3/user/quota?username=…（Bearer DUCC_AUTH_TOKEN）。实测响应（ducc 2.1.322.3，2026-12-03）：
// { code: 200, success: true, message: '', data: { is_unlimited, month_quota_limit, remaining_quota, used_quota, request_count, should_warning_level, username } }，金额单位为元。
const oneApiQuota = z.object({
  success: z.boolean(),
  data: z.object({
    is_unlimited: z.boolean().optional(),
    month_quota_limit: z.number().optional(),
    remaining_quota: z.number().optional(),
    used_quota: z.number().optional(),
  }).passthrough(),
}).passthrough();

/** One quota read of the gateway the running session talks to. */
export async function fetchOneApiQuota(credentials: OneApiCredentials | null, source: string, fetchImpl: typeof fetch = fetch): Promise<Quota> {
  // No running session: nothing to ask the gateway with.
  if (!credentials) return null;
  const url = `${credentials.baseURL}/openapi/v3/user/quota?username=${encodeURIComponent(credentials.username)}`;
  const response = await fetchImpl(url, { headers: { Accept: 'application/json', Authorization: `Bearer ${credentials.token}` }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`OneAPI 额度查询失败：HTTP ${response.status}`);
  return parseOneApiQuota(await response.json(), source);
}

/**
 * The balance is the gateway's `remaining_quota`. An unlimited account has no balance to run out of: nothing is shown
 * rather than a made-up figure. A failed response or one without a remaining figure is "no data", never a zero.
 */
export function parseOneApiQuota(raw: unknown, source: string): Quota {
  const body = oneApiQuota.safeParse(raw);
  if (!body.success || !body.data.success) return null;
  const { is_unlimited: unlimited, remaining_quota: remaining } = body.data.data;
  if (unlimited || remaining === undefined || !Number.isFinite(remaining)) return null;
  // The gateway reports one figure; it does not split it into topped-up and granted, so the whole balance reads as topped up.
  return { kind: 'balance', source, currency: 'CNY', total: String(remaining), granted: '0', toppedUp: String(remaining) };
}

// POST /openapi/v2/available_models，Bearer 认证，JSON 请求体 {}。
// 网关在每个模型的 capability.ratio 中返回 "0.2x"、"1.0x" 等计费倍数；price_type 只是分类。
const availableModels = z.object({ success: z.boolean(), data: z.array(z.unknown()) });
const pricedModel = z.object({ model: z.string().min(1), capability: z.object({ ratio: z.string() }) });

/** Only the gateway's explicit numeric multiplier counts; an unknown or malformed row has no multiplier. */
export function parseOneApiModelMultipliers(raw: unknown): Map<string, number> {
  const rates = new Map<string, number>();
  const body = availableModels.safeParse(raw);
  if (!body.success || !body.data.success) return rates;
  for (const rawModel of body.data.data) {
    const model = pricedModel.safeParse(rawModel);
    if (!model.success) continue;
    const match = model.data.capability.ratio.trim().match(/^(\d+(?:\.\d+)?)x$/i);
    if (!match) continue;
    const rate = Number(match[1]);
    if (Number.isFinite(rate)) rates.set(model.data.model, rate);
  }
  return rates;
}

/** `available` lists the account directory's models; null when no directory with a readable model was returned, so nothing may be treated as absent from it. */
export type OneApiModelMetadata = { multipliers: Map<string, number>; statuses: Map<string, ModelStatus>; available: Set<string> | null };
const statusModel = z.object({ model: z.string().min(1), model_status: z.object({
  status: modelStatusSchema.shape.status.catch('gray'), updated_at: z.string().optional().catch(undefined),
}).nullish().catch(undefined) });
export function parseOneApiModelMetadata(raw: unknown): OneApiModelMetadata {
  const statuses = new Map<string, ModelStatus>(), available = new Set<string>();
  const body = availableModels.safeParse(raw);
  if (body.success && body.data.success) for (const row of body.data.data) {
    const model = statusModel.safeParse(row);
    if (!model.success) continue;
    available.add(model.data.model);
    statuses.set(model.data.model, { status: model.data.model_status?.status ?? 'gray',
      ...(model.data.model_status?.updated_at ? { updatedAt: model.data.model_status.updated_at } : {}) });
  }
  // A directory with no readable model is a gateway fault, not evidence that every model is absent.
  return { multipliers: parseOneApiModelMultipliers(raw), statuses, available: available.size ? available : null };
}

/** The same gateway response supplies prices and model health. */
export async function fetchOneApiModelMetadata(credentials: OneApiCredentials | null, fetchImpl: typeof fetch = fetch): Promise<OneApiModelMetadata> {
  if (!credentials) return parseOneApiModelMetadata(null);
  const response = await fetchImpl(`${credentials.baseURL}/openapi/v2/available_models`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${credentials.token}` },
    body: '{}', redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`OneAPI 模型计费查询失败：HTTP ${response.status}`);
  const raw: unknown = await response.json();
  const body = availableModels.safeParse(raw);
  if (!body.success || !body.data.success) throw new Error('OneAPI 模型计费查询失败：响应无有效模型目录');
  return parseOneApiModelMetadata(raw);
}

export async function fetchOneApiModelMultipliers(credentials: OneApiCredentials | null, fetchImpl: typeof fetch = fetch): Promise<Map<string, number>> {
  return (await fetchOneApiModelMetadata(credentials, fetchImpl)).multipliers;
}
