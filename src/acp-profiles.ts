/**
 * The two ACP agents this plugin ships: codex-acp over the user's Codex CLI and claude-agent-acp over the user's Claude
 * Code CLI. ACP has no account quota, so each profile keeps a native probe for it; Claude Code also pushes its plan
 * windows through `_meta` while a session runs.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { AvailableCommand } from '@agentclientprotocol/sdk/unstable';
import pkg from '../package.json' with { type: 'json' };
import { isDshModel, type ClaudeDshModels } from './claude-dsh-models.js';
import type { HarnessAccountSnapshot, HarnessPlugin, HostTurnSnapshot } from './contracts.js';
import { defaultSettings, feedbackOf, type SettingsSource } from './settings.js';
import { interactionInstructions } from './feedback.js';
import { CodexRpc } from './codex-rpc.js';
import { ClaudeInspector, ClaudeNotInstalledError, isCommandInstalled, resolveClaudeExecutable, resolveConfigDir, withClaudeConfigDir, withNodeOnPath, withReclaudeEnvironment, withUserShellEnvironment } from './claude-sdk.js';
import type { AcpLimits, AcpProfile } from './acp-adapter.js';
import { fetchOneApiQuota, type OneApiCredentials } from './oneapi-quota.js';
import type { ComateModels } from './comate-models.js';
import { opencodeConfig, OPENCODE_RELAY } from './opencode-config.js';
import { workbuddyCommand, workbuddyCredits, workbuddyRuntime } from './workbuddy.js';
import { readAccount } from './pi-account-usage.mjs';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const bundled = (name: string) => fileURLToPath(new URL(`./${name}`, import.meta.url));
export function applyCustomEnv(raw: NodeJS.ProcessEnv, customEnv?: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const env = withUserShellEnvironment({ ...raw });
  if (customEnv) for (const [key, value] of Object.entries(customEnv)) env[key] = value;
  return env;
}

// ── Codex ───────────────────────────────────────────────────────────────────────────────────────────────────────────

// Official app-server protocol (`codex app-server generate-ts`): v2/GetAccountRateLimitsResponse, RateLimitSnapshot, RateLimitWindow.
const rateLimitWindow = z.object({ usedPercent: z.number(), windowDurationMins: z.number().nullable(), resetsAt: z.number().nullable() }).passthrough();
const rateLimits = z.object({
  rateLimits: z.object({ limitName: z.string().nullable().optional(), primary: rateLimitWindow.nullable(), secondary: rateLimitWindow.nullable(), planType: z.string().nullable().optional() }).passthrough(),
}).passthrough();
/** Codex reports one reset instant per window; the protocol pins the type to int64 without a unit, so seconds are widened to ms. */
const resetIso = (value: number | null) => value === null ? {} : { resetsAt: new Date(value < 1e12 ? value * 1000 : value).toISOString() };
const periodOf = (mins: number | null) => mins === 300 ? 'five_hour' as const : mins === 10080 ? 'seven_day' as const : mins === 43200 ? 'monthly' as const : 'unknown' as const;
const windowLabel = (mins: number | null) => mins === 300 ? '5-hour window' : mins === 10080 ? '7-day window' : mins === null ? 'Rate limit' : `${mins}-minute window`;
/** Maps `account/rateLimits/read` onto the shared account snapshot: primary window as credits, the secondary as product usage. */
export function codexAccountSnapshot(raw: unknown): HarnessAccountSnapshot | null {
  const { rateLimits: limits } = rateLimits.parse(raw);
  const primary = limits.primary ?? limits.secondary;
  if (!primary) return null;
  const secondary = limits.primary ? limits.secondary : null;
  return {
    ...(limits.planType ? { plan: limits.planType } : {}),
    credits: {
      usedPercent: primary.usedPercent, periodType: periodOf(primary.windowDurationMins), ...resetIso(primary.resetsAt),
      ...(secondary ? { productUsage: [{ product: windowLabel(secondary.windowDurationMins), usagePercent: secondary.usedPercent, ...resetIso(secondary.resetsAt) }] } : {}),
    },
  };
}

// ── Pi ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const piWindow = z.object({ usedPercent: z.number().min(0).max(100), windowMinutes: z.number().int().positive(), resetsAt: z.number().int().positive().optional() }).passthrough();
const piAccount = z.object({ plan: z.string().optional(), primary: piWindow, secondary: piWindow.optional() }).passthrough();
/**
 * The windows the bundled `pi-account-usage` extension read from the Codex response headers, in the shape the Codex
 * Harness shows: the same `periodType` / `resetsAt` mapping, the secondary window as product usage.
 */
export function piAccountSnapshot(raw: unknown): HarnessAccountSnapshot | null {
  const parsed = piAccount.safeParse(raw);
  if (!parsed.success) return null;
  const { plan, primary, secondary } = parsed.data;
  return {
    ...(plan ? { plan } : {}),
    credits: {
      usedPercent: primary.usedPercent, periodType: periodOf(primary.windowMinutes), ...resetIso(primary.resetsAt ?? null),
      ...(secondary ? { productUsage: [{ product: windowLabel(secondary.windowMinutes), usagePercent: secondary.usedPercent, ...resetIso(secondary.resetsAt ?? null) }] } : {}),
    },
  };
}
const headerNumber = (headers: Headers, name: string, pattern: RegExp) => { const text = headers.get(name)?.trim() ?? ''; return pattern.test(text) ? Number(text) : Number.NaN; };
/** `x-codex-*` response headers of one model request, or null when the response carried no window (another provider, an error). */
export function piAccountHeaders(headers: Headers): { plan?: string; primary: z.infer<typeof piWindow>; secondary?: z.infer<typeof piWindow> } | null {
  const window = (kind: 'primary' | 'secondary') => {
    const usedPercent = headerNumber(headers, `x-codex-${kind}-used-percent`, /^\d+(?:\.\d+)?$/u);
    const windowMinutes = headerNumber(headers, `x-codex-${kind}-window-minutes`, /^\d+$/u);
    // A window the plan lacks comes back as blank or zero fields: no window, not an empty one.
    if (!Number.isFinite(usedPercent) || !Number.isFinite(windowMinutes) || windowMinutes <= 0) return undefined;
    const resetsAt = headerNumber(headers, `x-codex-${kind}-reset-at`, /^\d+$/u);
    return { usedPercent, windowMinutes, ...(Number.isFinite(resetsAt) && resetsAt > 0 ? { resetsAt } : {}) };
  };
  const primary = window('primary');
  if (!primary) return null;
  const secondary = window('secondary');
  const plan = headers.get('x-codex-plan-type')?.trim() ?? '';
  return { ...(plan ? { plan } : {}), primary, ...(secondary ? { secondary } : {}) };
}
/** One request sequence against a short-lived, initialized Codex app-server. */
async function withCodexServer<T>(command: string, environment: NodeJS.ProcessEnv, work: (rpc: CodexRpc) => Promise<T>, extraArgs?: readonly string[]): Promise<T> {
  const rpc = new CodexRpc({ command, args: [...(extraArgs ?? []), 'app-server'], cwd: process.cwd(), environment, requestTimeoutMs: 30_000, shutdownTimeoutMs: 2_000, maxFrameBytes: 16 * 1024 * 1024, onMessage: () => {}, onFault: () => {} });
  try {
    await rpc.request('initialize', { clientInfo: { name: pkg.name, version: pkg.version, title: 'DSH Harness Plugin' }, capabilities: {} });
    rpc.send({ method: 'initialized', params: {} });
    return await work(rpc);
  } finally { await rpc.close(); }
}
/** Rolling ChatGPT rate-limit windows of the signed-in Codex account. */
const codexAccount = (command: string, environment: NodeJS.ProcessEnv, extraArgs?: readonly string[]): Promise<HarnessAccountSnapshot | null> =>
  withCodexServer(command, environment, async rpc => codexAccountSnapshot(await rpc.request('account/rateLimits/read', {})), extraArgs);

// Official app-server protocol (`codex app-server generate-ts`): v2/ThreadTurnsListResponse, Turn, TurnStatus, TurnError.
const turnPage = z.object({
  data: z.array(z.object({
    status: z.enum(['completed', 'interrupted', 'failed', 'inProgress']), error: z.object({ message: z.string() }).passthrough().nullable().optional(),
    items: z.array(z.object({ type: z.string(), id: z.string().optional() }).passthrough()),
  }).passthrough()),
  nextCursor: z.string().nullable(),
}).passthrough();
/** Codex's own record of how each turn ended, keyed by the user message id that session/load replays. */
export async function codexTurnOutcomes(command: string, environment: NodeJS.ProcessEnv, threadId: string, extraArgs?: readonly string[]): Promise<Map<string, HostTurnSnapshot['outcome']>> {
  return withCodexServer(command, environment, async rpc => {
    const outcomes = new Map<string, HostTurnSnapshot['outcome']>();
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const page = turnPage.parse(await rpc.request('thread/turns/list', { threadId, cursor, limit: 100, itemsView: 'summary' }));
      for (const turn of page.data) {
        const outcome: HostTurnSnapshot['outcome'] = turn.status === 'completed' ? { status: 'succeeded' }
          : turn.status === 'interrupted' ? { status: 'cancelled', reason: 'Codex 原生记录：该轮已中断' }
          : turn.status === 'failed' ? { status: 'failed', error: { code: 'nativeFailure', message: turn.error?.message ?? 'Codex 原生记录：该轮失败', retryable: true } }
          : { status: 'unknown', reason: 'Codex 原生记录显示该轮仍在执行' };
        for (const item of turn.items) if (item.type === 'userMessage' && item.id) outcomes.set(item.id, outcome);
      }
      cursor = page.nextCursor;
      if (cursor !== null) { if (seen.has(cursor)) throw new Error('Codex returned a repeated turn cursor'); seen.add(cursor); }
    } while (cursor !== null);
    return outcomes;
  }, extraArgs);
}

// Official app-server protocol (`codex app-server generate-ts`): v2/PluginInstalledResponse, PluginMarketplaceEntry, PluginSummary.
const installedPlugins = z.object({
  marketplaces: z.array(z.object({ plugins: z.array(z.object({
    id: z.string(), name: z.string(), installed: z.boolean(), enabled: z.boolean(), availability: z.string(),
    interface: z.object({ displayName: z.string().nullable(), shortDescription: z.string().nullable() }).passthrough().nullable(),
  }).passthrough()) }).passthrough()),
}).passthrough();
/**
 * Installed, enabled plugins of the workspace. Codex injects a plugin only for the linked mention `[@<name>](plugin://<id>)`
 * (verified by experiments/plugin-mention-probe.mjs); codex-acp passes that text through unchanged.
 */
export async function codexPlugins(command: string, environment: NodeJS.ProcessEnv, cwd: string, extraArgs?: readonly string[]): Promise<HarnessPlugin[]> {
  const { marketplaces } = installedPlugins.parse(await withCodexServer(command, environment, rpc => rpc.request('plugin/installed', { cwds: [cwd] }), extraArgs));
  const seen = new Set<string>();
  return marketplaces.flatMap(entry => entry.plugins).flatMap(plugin => {
    // The link grammar cannot carry brackets, parentheses or whitespace.
    if (!plugin.installed || !plugin.enabled || plugin.availability !== 'AVAILABLE' || seen.has(plugin.id) || !/^[^\s\[\]()]+$/u.test(plugin.id + plugin.name)) return [];
    seen.add(plugin.id);
    return [{ name: plugin.name, displayName: plugin.interface?.displayName || plugin.name, description: plugin.interface?.shortDescription || null, mention: `[@${plugin.name}](plugin://${plugin.id})` }];
  });
}

/** Codex starts plugin MCP servers with their declared environment, so forward shell proxies by name to CUA. */
function withCuaProxy(config: Record<string, unknown>, environment: NodeJS.ProcessEnv): Record<string, unknown> {
  const proxies = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy'].filter(name => environment[name]);
  if (!proxies.length) return config;
  const codexHome = environment.CODEX_HOME ?? (environment.HOME ? join(environment.HOME, '.codex') : undefined);
  if (!codexHome) return config;
  const configured = isRecord(config.mcp_servers) ? config.mcp_servers : {};
  if ('cua_repl' in configured) return config;
  try {
    const userConfig = readFileSync(join(codexHome, 'config.toml'), 'utf8');
    const plugin = userConfig.split(/^\[plugins\."unified-computer-use@openai-bundled"\][^\S\r\n]*(?:\r?\n|$)/m)[1]?.split(/^\[/m)[0];
    if (!plugin || !/^\s*enabled\s*=\s*true(?:\s*#.*)?\s*$/m.test(plugin)) return config;
    const cache = join(codexHome, 'plugins', 'cache', 'openai-bundled', 'unified-computer-use');
    for (const version of readdirSync(cache).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
      try {
        const manifest = JSON.parse(readFileSync(join(cache, version, '.mcp.json'), 'utf8')) as Record<string, unknown>;
        const server = isRecord(manifest.mcpServers) ? manifest.mcpServers.cua_repl : undefined;
        if (!isRecord(server) || typeof server.command !== 'string' || !Array.isArray(server.args) || !server.args.every(arg => typeof arg === 'string')) continue;
        const inherited = Array.isArray(server.env_vars) ? server.env_vars.filter((name): name is string => typeof name === 'string') : [];
        return { ...config, mcp_servers: { ...configured, cua_repl: { ...server, env_vars: [...new Set([...inherited, ...proxies])] } } };
      } catch { /* A stale cache entry is not an installed MCP server. */ }
    }
  } catch { /* Keep Codex's native configuration if the plugin cache is unavailable. */ }
  return config;
}
function withLoopbackNoProxy(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...environment };
  const append = (raw: string | undefined) => {
    const items = (raw ?? '').split(',').map(item => item.trim()).filter(Boolean);
    for (const host of ['127.0.0.1', 'localhost']) if (!items.includes(host)) items.push(host);
    return items.join(',');
  };
  env.NO_PROXY = append(env.NO_PROXY ?? env.no_proxy);
  if (env.no_proxy !== undefined) env.no_proxy = append(env.no_proxy);
  return env;
}

/**
 * A CODEX_CONFIG the user already set keeps its settings; its own developer instructions come first.
 *
 * Codex answers `request_user_input` with "unavailable in Default mode" unless this feature is on, and DSH's question panel
 * opens only for that waiting tool. A value the user set wins.
 * ponytail: the flag is "under development" in Codex 0.159; drop it once Codex offers the tool in Default mode by itself.
 */
function withDeveloperInstructions(raw: string | undefined, instructions: string, environment: NodeJS.ProcessEnv, dsh?: { model: string; contextWindow?: number }): string {
  const config = raw ? JSON.parse(raw) as Record<string, unknown> : {};
  const own = typeof config.developer_instructions === 'string' && config.developer_instructions ? `${config.developer_instructions}\n\n` : '';
  const features = { default_mode_request_user_input: true, ...(isRecord(config.features) ? config.features : {}) };
  return JSON.stringify(withCuaProxy({
    ...config,
    ...(dsh ? { model: dsh.model, ...(dsh.contextWindow !== undefined ? { model_context_window: dsh.contextWindow } : {}) } : {}),
    developer_instructions: own + instructions,
    features,
  }, environment));
}
/** The live settings both profiles share: timeouts, the tool output limit and stderr debugging. */
const limitsOf = (settings: SettingsSource) => (): Partial<AcpLimits> => {
  const current = settings();
  return { requestTimeoutMs: current.requestTimeoutSeconds * 1000, loadTimeoutMs: current.sessionLoadTimeoutSeconds * 1000,
    toolOutputChars: current.toolOutputChars, stderr: current.acpStderr };
};
/**
 * Both agents would otherwise spend a model request on naming every new session; DSH keeps its own titles, so the
 * native thread is named after the first prompt line instead. `command` pins the executable over the live setting.
 */
export function codexProfile(options: { harnessId?: string; command?: string; configDir?: string; args?: readonly string[]; env?: Readonly<Record<string, string>>; isolated?: boolean; environment: NodeJS.ProcessEnv; settings?: SettingsSource; dshModels?: ClaudeDshModels; dshModelsEnabled?: () => boolean; oneApiQuota?: OneApiQuotaProbe; comateModels?: Pick<ComateModels, 'models'> }): AcpProfile {
  const settings = options.settings ?? defaultSettings;
  const command = () => options.command ?? (options.isolated ? '' : settings().codexCommand);
  const configDir = () => options.configDir ?? (options.isolated ? undefined : settings().codexConfigDir?.trim() || undefined);
  const configuredEnvironment = (raw: NodeJS.ProcessEnv) => {
    const env = applyCustomEnv(raw, options.env);
    delete env.DSH_CODEX_EXTRA_ARGS;
    if (!options.comateModels) delete env.DSH_COMATE_MODELS;
    delete env.DSH_CODEX_GATEWAY_URL;
    delete env.DSH_CODEX_GATEWAY_TOKEN;
    delete env.DSH_CODEX_MODEL;
    delete env.DSH_CODEX_CONTEXT_WINDOW;
    const dir = configDir();
    return dir ? { ...env, CODEX_HOME: resolveConfigDir(dir, env) } : env;
  };
  return {
    harnessId: options.harnessId ?? 'codex',
    kind: 'codex',
    protocolVersion: 2,
    showThoughts: false,
    nativeSubagents: true,
    isInstalled: () => isCommandInstalled(command(), configuredEnvironment(options.environment)),
    ...(options.dshModels || options.comateModels ? {
      modelCatalog: async () => options.dshModelsEnabled?.() === false ? undefined : options.dshModels?.catalog(),
      modelEnvironment: async (model, thinking, cwd) => isDshModel(model) ? options.dshModels!.codexEnvironment(model!.id, thinking)
        : options.comateModels ? { DSH_COMATE_MODELS: JSON.stringify(await options.comateModels.models('codex', cwd ?? process.cwd())) } : {},
      authRequest: env => env.DSH_CODEX_GATEWAY_URL && env.DSH_CODEX_GATEWAY_TOKEN ? {
        methodId: 'gateway',
        _meta: { gateway: { baseUrl: env.DSH_CODEX_GATEWAY_URL, headers: { Authorization: `Bearer ${env.DSH_CODEX_GATEWAY_TOKEN}` }, providerName: 'DSH' } },
      } : undefined,
      close: async () => { await options.dshModels?.close(); },
    } : {}),
    // codex-acp reads no instructions from session/new, but merges CODEX_CONFIG into every thread/start and thread/resume; as
    // developer instructions the interaction, feedback and Host instructions stay out of the user's messages and survive compaction.
    // codex-acp starts CODEX_PATH with its own environment.
    spawn: (raw, instructions) => {
      const configured = configuredEnvironment(raw);
      const env = raw.DSH_CODEX_GATEWAY_URL ? withLoopbackNoProxy(configured) : configured;
      const extraArgs = options.args?.length ? { DSH_CODEX_EXTRA_ARGS: JSON.stringify(options.args) } : {};
      const parsedWindow = raw.DSH_CODEX_CONTEXT_WINDOW ? Number.parseInt(raw.DSH_CODEX_CONTEXT_WINDOW, 10) : Number.NaN;
      const dsh = raw.DSH_CODEX_MODEL ? { model: raw.DSH_CODEX_MODEL, ...(Number.isFinite(parsedWindow) && parsedWindow > 0 ? { contextWindow: parsedWindow } : {}) } : undefined;
      return { command: process.execPath, args: [bundled('codex-acp.mjs')],
        env: { ...env, ...extraArgs, CODEX_PATH: command(), CODEX_CONFIG: withDeveloperInstructions(env.CODEX_CONFIG, interactionInstructions + '\n\n' + feedbackOf(settings()) + (instructions ?? ''), env, dsh) } };
    },
    legacyPermissionModes: { readOnly: 'read-only', workspaceWrite: 'agent', dangerFullAccess: 'agent-full-access' },
    skillName: (command: AvailableCommand) => command.name.startsWith('$') ? command.name.slice(1) : command.name,
    // Codex injects a skill only for its own `$skill` mention; the local `/name` spelling of other commands stays as is.
    skillInvocation: (command: AvailableCommand) => command.name.startsWith('$') ? command.name : `/${command.name}`,
    titleCommand: title => `/rename ${title}`,
    // A gateway account is read from the gateway itself; the CLI's rate limits carry none of its yuan balance.
    inspectAccount: async () => options.oneApiQuota ? fetchOneApiQuota(await options.oneApiQuota.credentials(), options.harnessId ?? 'codex') : codexAccount(command(), configuredEnvironment(options.environment), options.args),
    accountUpdate: meta => options.oneApiQuota || !rateLimits.safeParse(meta.dshCodexRateLimits).success ? null : codexAccountSnapshot(meta.dshCodexRateLimits),
    listPlugins: cwd => codexPlugins(command(), configuredEnvironment(options.environment), cwd, options.args),
    turnOutcomes: threadId => codexTurnOutcomes(command(), configuredEnvironment(options.environment), threadId, options.args),
    limits: limitsOf(settings),
  };
}

export function antigravityAccountSnapshot(raw: string): HarnessAccountSnapshot | null {
  const rows = raw.trim().split(/\r?\n/).flatMap(line => {
    const [group, metric, remaining, resetsAt] = line.split('\t').map(field => field.trim());
    if (!group || !metric || !remaining || !/^\d+(?:\.\d+)?%$/.test(remaining)) return [];
    const percent = Number.parseFloat(remaining);
    if (percent > 100) return [];
    return [{ group, metric, product: group + ' · ' + metric.replace(/ Remaining$/i, ''), usagePercent: 100 - percent,
      ...(resetsAt && Number.isFinite(Date.parse(resetsAt)) ? { resetsAt } : {}) }];
  });
  if (!rows.length) return null;
  const geminiFiveHour = rows.findIndex(row => /^gemini models\b/i.test(row.group) && /five hour/i.test(row.metric));
  const fallbackGemini = geminiFiveHour >= 0 ? geminiFiveHour : rows.findIndex(row => /gemini/i.test(row.group) && /five hour/i.test(row.metric));
  const first = rows[fallbackGemini >= 0 ? fallbackGemini : 0]!;
  const productUsage = rows.filter(row => row !== first).map(({ product, usagePercent, resetsAt }) => ({ product, usagePercent, ...(resetsAt ? { resetsAt } : {}) }));
  return { credits: { label: first.product, usedPercent: first.usagePercent,
    periodType: /five hour/i.test(first.metric) ? 'five_hour' : /weekly/i.test(first.metric) ? 'seven_day' : 'unknown',
    ...(first.resetsAt ? { resetsAt: first.resetsAt } : {}), productUsage } };
}

export function devinProfile(settings: SettingsSource = defaultSettings, environment = process.env): AcpProfile {
  const command = (env: NodeJS.ProcessEnv) => env.DEVIN_BIN?.trim() || 'devin';
  return {
    harnessId: 'devin', kind: 'devin',
    isInstalled: () => {
      const env = withUserShellEnvironment({ ...environment });
      return isCommandInstalled(command(env), env);
    },
    spawn: (raw, instructions) => {
      const env = withUserShellEnvironment({ ...raw });
      const key = process.platform === 'win32' ? 'APPDATA' : 'XDG_CONFIG_HOME';
      const base = resolve(env[key] || join(env.HOME || homedir(), key === 'APPDATA' ? 'AppData/Roaming' : '.config'));
      // Devin loads global rules from its config root, even with --config. Keep each process's rules private.
      const root = mkdtempSync(join(tmpdir(), 'dsh-devin-'));
      const cleanup = () => { try { rmSync(root, { recursive: true, force: true }); } catch { /* The CLI has already exited. */ } };
      try {
        mkdirSync(join(root, 'devin'));
        for (const [dir, skip] of [['', 'devin'], ['devin', 'agents.local.md']] as const) {
          const source = join(base, dir);
          if (!existsSync(source)) continue;
          for (const entry of readdirSync(source, { withFileTypes: true })) {
            if (entry.name.toLowerCase() === skip) continue;
            symlinkSync(join(source, entry.name), join(root, dir, entry.name), entry.isDirectory() ? 'junction' : 'file');
          }
        }
        const local = join(base, 'devin', 'AGENTS.local.md');
        const rules = [existsSync(local) ? readFileSync(local, 'utf8') : '', interactionInstructions, feedbackOf(settings()), instructions];
        writeFileSync(join(root, 'devin', 'AGENTS.local.md'), rules.filter(Boolean).join('\n\n'), { mode: 0o600, flag: 'wx' });
        return { command: command(env), args: ['acp', '--process-model', 'in-process'], env: { ...env, [key]: root }, cleanup };
      } catch (cause) { cleanup(); throw cause; }
    },
    sessionMeta: kind => kind === 'create' ? { 'cognition.ai/persistOnCreate': true } : undefined,
    deletesProbes: true,
    limits: limitsOf(settings),
  };
}

export function antigravityProfile(settings: SettingsSource = defaultSettings, environment = process.env): AcpProfile {
  return {
    harnessId: 'antigravity',
    kind: 'antigravity',
    isInstalled: () => {
      const env = withUserShellEnvironment({ ...environment });
      return isCommandInstalled(env.ANTIGRAVITY_ACP_PATH || env.AGY_BIN || 'agy', env);
    },
    inspectAccount: async () => {
      const env = withUserShellEnvironment({ ...environment });
      const { stdout } = await promisify(execFile)(env.AGY_BIN || 'agy', ['-p', '/usage'], { env, timeout: settings().requestTimeoutSeconds * 1000 });
      return antigravityAccountSnapshot(stdout);
    },
    spawn: raw => {
      const env = withUserShellEnvironment({ ...raw });
      if (env.ANTIGRAVITY_ACP_PATH) return { command: env.ANTIGRAVITY_ACP_PATH, args: [], env };
      const flags = env.DSH_DISCUSSION_READ_ONLY === '1' ? ['--sandbox']
        : env.DSH_PERMISSION_MODE === 'bypassPermissions' ? ['--dangerously-skip-permissions']
        : [];
      return { command: env.AGY_BIN || 'agy', args: ['acp', '--stdio', ...flags], env };
    },
    // Native `agy acp` advertises `_meta.antigravity.systemPrompt.append`; keep progress feedback and host instructions out of user turns.
    sessionMeta: (_kind, instructions) => ({
      antigravity: { systemPrompt: { append: interactionInstructions + '\n\n' + feedbackOf(settings()) + (instructions ?? '') } },
    }),
    // `--dangerously-skip-permissions` is a launch flag, so entering or leaving full access restarts the process; native modes switch live.
    permissionRestarts: (from, to) => (from === 'bypassPermissions') !== (to === 'bypassPermissions'),
    limits: limitsOf(settings),
  };
}

// WorkBuddy Desktop ships the lite bundle only. Its CLI starts stdio ACP through the serve strategy.
export function workbuddyProfile(settings: SettingsSource = defaultSettings, environment = process.env, dshModels?: ClaudeDshModels): AcpProfile {
  return {
    harnessId: 'workbuddy', kind: 'workbuddy', forkAtTurn: false, showThoughts: true, limits: limitsOf(settings),
    inspectAccount: () => workbuddyCredits(withUserShellEnvironment({ ...environment })),
    isInstalled: () => {
      const env = withUserShellEnvironment({ ...environment });
      const bin = workbuddyCommand(env);
      return !!bin && isCommandInstalled(bin, env);
    },
    ...(dshModels ? {
      modelCatalog: () => dshModels.catalog(),
      modelEnvironment: async (model, thinking) => {
        if (!isDshModel(model)) return {};
        const gateway = await dshModels.piEnvironment(model!.id, thinking);
        return {
          DSH_WORKBUDDY_URL: gateway.DSH_PI_GATEWAY_URL, DSH_WORKBUDDY_TOKEN: gateway.DSH_PI_GATEWAY_TOKEN, DSH_WORKBUDDY_MODEL: model!.id,
          ...(gateway.DSH_PI_CONTEXT_WINDOW ? { DSH_WORKBUDDY_CONTEXT: gateway.DSH_PI_CONTEXT_WINDOW } : {}),
        };
      },
      close: () => dshModels.close(),
    } : {}),
    spawn: (raw, instructions, usage) => {
      const { DSH_WORKBUDDY_URL: url, DSH_WORKBUDDY_TOKEN: token, DSH_WORKBUDDY_MODEL: model, DSH_WORKBUDDY_CONTEXT: context,
        DSH_PERMISSION_MODE: mode, DSH_DISCUSSION_READ_ONLY: discussion, ...env } = withNodeOnPath(withUserShellEnvironment({ ...raw }));
      const bin = workbuddyCommand(env);
      if (!bin) throw Object.assign(new Error('请将 WORKBUDDY_BIN 指向 WorkBuddy AI 内置 CLI。'), { code: 'notInstalled' });
      const args = ['--serve', '--host', '127.0.0.1', '--port', '0', '--auth', 'password', '--acp', '--acp-transport', 'stdio',
        '--permission-mode', discussion ? 'plan' : mode === 'fullAccess' ? 'default' : mode ?? 'default',
        '--append-system-prompt', interactionInstructions + '\n\n' + feedbackOf(settings()) + (instructions ?? '')];
      if (discussion) args.push('--tools', 'Read,Glob,Grep', '--strict-mcp-config');
      const external = model?.startsWith('dsh~') && url && token && model;
      const nativeModels = workbuddyRuntime(env, !!external);
      const observer = external && usage ? dshModels?.observeChat(Number(context), usage) : undefined;
      if (external) {
        args.push('--model', external, '--setting-sources', 'none');
        if (context) args.push('--autocompact', context);
        Object.assign(env, {
          CODEBUDDY_BASE_URL: url + (observer ? '/workbuddy/' + observer.id : '') + '/v1', CODEBUDDY_API_KEY: token,
          CODEBUDDY_MODEL: external, CODEBUDDY_SMALL_FAST_MODEL: external, CODEBUDDY_BIG_SLOW_MODEL: external,
          CODEBUDDY_DISABLE_CUSTOM_MODELS_FILE: '1', CODEBUDDY_AUTH_TOKEN: '', CODEBUDDY_API_KEY_HELPER_DISABLED: '1',
        });
      }
      env.CODEBUDDY_GATEWAY_PASSWORD = randomBytes(32).toString('hex');
      env.CODEBUDDY_SESSION_HISTORY_CLEANUP = '0';
      return { command: bin, args, nativeModels, cleanup: observer?.cleanup, env: withLoopbackNoProxy(env) };
    },
  };
}

// ── OpenCode ────────────────────────────────────────────────────────────────────────────────────────────────────────

const opencodeCodexCredentials = z.array(z.object({
  integrationID: z.string(), active: z.boolean(), value: z.unknown(),
}));
const opencodeCodexOAuth = z.object({
  type: z.literal('oauth'), methodID: z.enum(['chatgpt-browser', 'chatgpt-headless']), access: z.string().min(1),
  metadata: z.object({ accountID: z.string().min(1).optional() }).optional(),
});

export function opencodeProfile(settings: SettingsSource = defaultSettings, environment = process.env, dshModels?: ClaudeDshModels): AcpProfile {
  const command = (env: NodeJS.ProcessEnv) => env.OPENCODE_BIN?.trim() || 'opencode';
  const modes = [
    { id: 'default', name: 'OpenCode 原生权限', _meta: { kind: 'full_access' } },
    { id: 'auto-read', name: '只读免问' }, { id: 'ask', name: '逐条确认' }, { id: 'plan', name: '只读' },
  ];
  return {
    harnessId: 'opencode',
    kind: 'opencode',
    externalModelPrefix: OPENCODE_RELAY + '/',
    forkAtTurn: false,
    isInstalled: () => {
      const env = withUserShellEnvironment({ ...environment });
      return isCommandInstalled(command(env), env);
    },
    ...(dshModels ? {
      modelCatalog: () => dshModels.catalog(),
      modelEnvironment: async (model, thinking) => {
        if (!isDshModel(model)) return {};
        const gateway = await dshModels.piEnvironment(model!.id, thinking);
        return {
          DSH_OPENCODE_MODEL: gateway.DSH_PI_MODEL, DSH_OPENCODE_MODEL_NAME: gateway.DSH_PI_MODEL_NAME,
          DSH_OPENCODE_GATEWAY_URL: gateway.DSH_PI_GATEWAY_URL, DSH_OPENCODE_GATEWAY_TOKEN: gateway.DSH_PI_GATEWAY_TOKEN,
          DSH_OPENCODE_CONTEXT_WINDOW: gateway.DSH_PI_CONTEXT_WINDOW,
          DSH_OPENCODE_MAX_TOKENS: gateway.DSH_PI_MAX_TOKENS, DSH_OPENCODE_TEXT_ONLY: gateway.DSH_PI_TEXT_ONLY,
        };
      },
      close: async () => { await dshModels.close(); },
    } : {}),
    spawn: (raw, instructions) => {
      const env = withUserShellEnvironment({ ...raw });
      const { DSH_OPENCODE_MODEL: model, DSH_OPENCODE_MODEL_NAME: name, DSH_OPENCODE_GATEWAY_URL: url,
        DSH_OPENCODE_CONTEXT_WINDOW: context, DSH_OPENCODE_MAX_TOKENS: output, DSH_OPENCODE_TEXT_ONLY: textOnly, ...rest } = env;
      const relay = model && url && rest.DSH_OPENCODE_GATEWAY_TOKEN ? {
        model: OPENCODE_RELAY + '/' + model,
        provider: { [OPENCODE_RELAY]: { npm: '@ai-sdk/anthropic', name: 'DSH', options: {
          baseURL: url + '/v1', apiKey: '{env:DSH_OPENCODE_GATEWAY_TOKEN}',
        }, models: { [model]: { name: name ?? model, limit: { context: Number(context) || 128000, output: Number(output) || 8192 },
          modalities: { input: textOnly ? ['text'] : ['text', 'image'], output: ['text'] } } } } },
      } : undefined;
      if (!relay) delete rest.DSH_OPENCODE_GATEWAY_TOKEN;
      let mcpServers: Array<{ type: 'http'; name: string; url: string; headers: Array<{ name: string; value: string }> }> | undefined;
      if (rest.DSH_MCP_SERVERS) {
        try { mcpServers = JSON.parse(rest.DSH_MCP_SERVERS); } catch { /* ignore malformed */ }
        delete rest.DSH_MCP_SERVERS;
      }
      // Catalog probes use the same workspace policy as an unconfigured OpenCode session.
      if (!Object.hasOwn(raw, 'DSH_PERMISSION_GATE')) rest.DSH_PERMISSION_GATE = 'ask';
      return { command: command(env), args: ['acp'], ...opencodeConfig(relay || mcpServers?.length ? withLoopbackNoProxy(rest) : rest,
        interactionInstructions + '\n\n' + feedbackOf(settings()) + (instructions ?? ''), relay, mcpServers) };
    },
    permissionModes: discussion => ({ currentModeId: discussion ? 'plan' : 'ask', availableModes: discussion ? modes.filter(mode => mode.id === 'plan') : modes }),
    permissionRestarts: (from, to) => from !== to,
    inspectAccount: async () => {
      const env = withUserShellEnvironment({ ...environment });
      try {
        // OpenCode v2's scoped export selects this integration and marks its active credential. Never log or persist it.
        const { stdout } = await promisify(execFile)(command(env), ['auth', 'export', 'openai', '--standalone'],
          { env, encoding: 'buffer', timeout: Math.min(10, settings().requestTimeoutSeconds) * 1000, maxBuffer: 1024 * 1024 });
        try {
          const active = opencodeCodexCredentials.parse(JSON.parse(stdout.toString('utf8'))).filter(entry => entry.integrationID === 'openai' && entry.active);
          if (active.length !== 1) return null;
          const oauth = opencodeCodexOAuth.safeParse(active[0]!.value);
          return oauth.success ? piAccountSnapshot(await readAccount(oauth.data.access, fetch, oauth.data.metadata?.accountID)) : null;
        } finally { stdout.fill(0); }
      } catch { return null; }
    },
    deletesProbes: true,
    limits: limitsOf(settings),
  };
}

// ── Pi ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Pi's read-only built-ins; `--tools` is an allowlist over every tool, extension tools included. */
const PI_READ_ONLY_TOOLS = 'read,grep,find,ls';
/**
 * The permission gate extension's policy for each mode that asks: `ask` confirms every call, `auto-read` lets the
 * read-only built-ins through. `default` loads no gate, so tools run with full access as Pi itself does.
 */
const PI_GATE_POLICY: Record<string, 'ask' | 'auto-read'> = { ask: 'ask', 'auto-read': 'auto-read' };
/**
 * Pi has no ACP of its own: the bundled pi-acp runs `pi --mode rpc`, patched at build time to append DSH_PI_EXTRA_ARGS.
 * Pi approves nothing itself, so full access runs as is and every other mode loads the bundled gate extension.
 */
export function piProfile(settings: SettingsSource = defaultSettings, environment = process.env, dshModels?: ClaudeDshModels): AcpProfile {
  const command = (env: NodeJS.ProcessEnv) => env.PI_ACP_PI_COMMAND?.trim() || 'pi';
  return {
    harnessId: 'pi',
    kind: 'pi',
    isInstalled: () => {
      const env = withUserShellEnvironment({ ...environment });
      return isCommandInstalled(command(env), env);
    },
    ...(dshModels ? {
      modelCatalog: () => dshModels.catalog(),
      modelEnvironment: async (model, thinking) => isDshModel(model) ? dshModels.piEnvironment(model!.id, thinking) : {},
      close: async () => { await dshModels.close(); },
    } : {}),
    spawn: (raw, instructions) => {
      const shell = withNodeOnPath(withUserShellEnvironment({ ...raw }));
      // A proxy the user's shell sets must not swallow the loopback DSH gateway or managed MCP server.
      const { DSH_PI_EXTRA_ARGS: _inherited, ...env } = shell.DSH_PI_GATEWAY_URL || shell.DSH_MCP_SERVERS ? withLoopbackNoProxy(shell) : shell;
      // The system prompt keeps progress feedback and Host instructions out of user turns, so replayed turn ids match.
      const gate = PI_GATE_POLICY[env.DSH_PERMISSION_GATE ?? ''];
      const args = ['--append-system-prompt', interactionInstructions + '\n\n' + feedbackOf(settings()) + (instructions ?? ''),
        // Every session reports the ChatGPT subscription windows; the extension stays silent for other providers.
        '--extension', bundled('pi-account-usage.mjs'),
        ...(env.DSH_DISCUSSION_READ_ONLY === '1' ? ['--tools', PI_READ_ONLY_TOOLS] : []),
        ...(gate && env.DSH_DISCUSSION_READ_ONLY !== '1' ? ['--extension', bundled('pi-permission-gate.mjs')] : []),
        ...(env.DSH_MCP_SERVERS && env.DSH_DISCUSSION_READ_ONLY !== '1' ? ['--extension', bundled('pi-mcp-bridge.mjs')] : []),
        // A DSH model runs through the bundled extension, started on that model so pi never stores it as its default.
        ...(env.DSH_PI_GATEWAY_URL && env.DSH_PI_MODEL ? ['--extension', bundled('pi-dsh-provider.mjs'), '--provider', 'dsh', '--model', env.DSH_PI_MODEL] : [])];
      return { command: process.execPath, args: [bundled('pi-acp.mjs')], env: { ...env, PI_ACP_PI_COMMAND: command(env), DSH_PI_EXTRA_ARGS: JSON.stringify(args) } };
    },
    // pi-acp's ACP modes are thinking levels (also offered as `thought_level`); the permission modes are DSH's own,
    // switched locally and enforced by the gate extension each asking mode loads at launch.
    // Read-only (`plan`) exists only in a read-only session, whose tool list is cut at launch; elsewhere no gate enforces it.
    permissionModes: discussion => ({
      currentModeId: discussion ? 'plan' : 'default',
      availableModes: discussion ? [{ id: 'plan', name: '只读' }]
        : [{ id: 'default', name: '完全访问', _meta: { kind: 'full_access' } }, { id: 'auto-read', name: '只读免问' }, { id: 'ask', name: '逐条确认' }],
    }),
    // A no-session Pi process owns credential refresh and exits after reading quota; no prompt or model request.
    inspectAccount: async () => {
      const env = withNodeOnPath(withUserShellEnvironment({ ...environment }));
      const { stdout } = await promisify(execFile)(command(env), ['--mode', 'rpc', '--no-session', '--no-extensions', '--no-skills', '--no-prompt-templates', '--extension', bundled('pi-account-usage.mjs')],
        { env: { ...env, DSH_PI_ACCOUNT_PROBE: '1' }, timeout: settings().requestTimeoutSeconds * 1000, maxBuffer: 1024 * 1024 });
      for (const line of stdout.split('\n')) {
        try {
          const event = JSON.parse(line);
          if (event.type !== 'extension_ui_request' || event.method !== 'setStatus' || event.statusKey !== 'dsh-account') continue;
          const account = piAccountSnapshot(JSON.parse(event.statusText));
          if (account) return account;
        } catch { /* Ignore Pi startup output and unrelated extension records. */ }
      }
      return null;
    },
    accountUpdate: meta => piAccountSnapshot(meta.dshAccount),
    // The gate is a launch flag, so any change of policy takes a new pi process; the next turn resumes on it.
    permissionRestarts: (from, to) => PI_GATE_POLICY[from] !== PI_GATE_POLICY[to],
    limits: limitsOf(settings),
    deletesProbes: true,
  };
}

// ── Claude Code ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Native plan limits only; session cost is not account quota. */
export function claudeAccountSnapshot(usage: { rate_limits_available?: boolean; rate_limits?: unknown; subscription_type?: string | null }, email?: string): HarnessAccountSnapshot | null {
  if (!usage.rate_limits_available || !isRecord(usage.rate_limits)) return null;
  const limits = usage.rate_limits;
  const windows: Array<{ product: string; periodType: 'five_hour' | 'seven_day'; usagePercent: number; resetsAt?: string }> = [];
  const add = (product: string, periodType: 'five_hour' | 'seven_day', value: unknown) => {
    if (!isRecord(value) || typeof value.utilization !== 'number' || !Number.isFinite(value.utilization) || value.utilization < 0 || value.utilization > 100) return;
    windows.push({ product, periodType, usagePercent: value.utilization,
      ...(typeof value.resets_at === 'string' && Number.isFinite(Date.parse(value.resets_at)) ? { resetsAt: value.resets_at } : {}) });
  };
  add('5-hour window', 'five_hour', limits.five_hour);
  add('7-day window', 'seven_day', limits.seven_day);
  add('OAuth apps · 7-day', 'seven_day', limits.seven_day_oauth_apps);
  add('Opus · 7-day', 'seven_day', limits.seven_day_opus);
  add('Sonnet · 7-day', 'seven_day', limits.seven_day_sonnet);
  for (const window of Array.isArray(limits.model_scoped) ? limits.model_scoped : []) {
    if (isRecord(window) && typeof window.display_name === 'string') add(`${window.display_name} · 7-day`, 'seven_day', window);
  }
  const [primary, ...others] = windows;
  if (!primary) return null;
  const generic = primary.product === '5-hour window' || primary.product === '7-day window';
  return {
    ...(email ? { email } : {}), ...(usage.subscription_type ? { plan: usage.subscription_type } : {}),
    credits: {
      usedPercent: primary.usagePercent, periodType: primary.periodType, ...(!generic ? { label: primary.product } : {}),
      ...(primary.resetsAt ? { resetsAt: primary.resetsAt } : {}),
      ...(others.length ? { productUsage: others.map(({ product, usagePercent, resetsAt }) => ({ product, usagePercent, ...(resetsAt ? { resetsAt } : {}) })) } : {}),
    },
  };
}

/**
 * How a profile in front of a OneAPI gateway (ducc, ducx) finds a running session's gateway credentials; null when
 * none is running. Its account is the gateway's yuan balance: a `Quota`, not a `HarnessAccountSnapshot`, since the
 * balance view needs no windows and a session never pushes updates for it.
 */
interface OneApiQuotaProbe { credentials(): Promise<OneApiCredentials | null> }

/**
 * The plan windows Claude Code pushes while a session runs. claude-agent-acp forwards the SDK's `rate_limit_event` whole
 * as `usage_update._meta["_claude/rateLimit"]` (acp-agent.js, `case "rate_limit_event"`); the CLI emits it only when the
 * info changed. `unifiedWindows` is missing from the SDK's `SDKRateLimitInfo` declaration; Claude Code 2.1.289 sends
 * `{ five_hour: { utilization: 0.07, resetsAt: 1791178800 }, seven_day: {…} }` — a fraction and epoch seconds, where the
 * probe's `usage()` reports percent and ISO strings. Model-scoped windows and the plan are never pushed.
 */
export function claudeRateLimitSnapshot(rateLimit: unknown): HarnessAccountSnapshot | null {
  const windows = isRecord(rateLimit) ? rateLimit.unifiedWindows : undefined;
  if (!isRecord(windows)) return null;
  return claudeAccountSnapshot({ rate_limits_available: true, rate_limits: Object.fromEntries(Object.entries(windows).map(([name, window]) => [name,
    isRecord(window) && typeof window.utilization === 'number'
      ? { utilization: Math.min(100, Math.round(window.utilization * 100)), resets_at: typeof window.resetsAt === 'number' ? resetIso(window.resetsAt).resetsAt : undefined }
      : window])) });
}

export function claudeProfile(options: { harnessId?: string; environment: NodeJS.ProcessEnv; command?: string; configDir?: string; args?: readonly string[]; env?: Readonly<Record<string, string>>; isolated?: boolean; settings?: SettingsSource; dshModels?: ClaudeDshModels; dshModelsEnabled?: () => boolean; oneApiQuota?: OneApiQuotaProbe; comateModels?: Pick<ComateModels, 'models'> }): AcpProfile {
  const settings = options.settings ?? defaultSettings;
  // An empty setting means unset: the environment variable and the usual install locations still apply.
  const command = () => options.command ?? (options.isolated ? undefined : (settings().claudeCommand || undefined));
  const configDir = () => options.configDir ?? (options.isolated ? undefined : (settings().claudeConfigDir?.trim() || undefined));
  const configuredEnvironment = (raw: NodeJS.ProcessEnv) => {
    const env = withClaudeConfigDir(applyCustomEnv(raw, options.env), configDir());
    delete env.DSH_CLAUDE_EXTRA_ARGS;
    if (!options.comateModels) delete env.DSH_COMATE_MODELS;
    return env;
  };
  const executable = (env: NodeJS.ProcessEnv) => {
    try { return resolveClaudeExecutable(env, command()); }
    catch (cause) { throw cause instanceof ClaudeNotInstalledError ? { code: 'notInstalled', message: cause.message } : cause; }
  };
  return {
    harnessId: options.harnessId ?? 'claude-code',
    kind: 'claude-code',
    isInstalled: () => {
      if (options.isolated && !command()) return false;
      try { resolveClaudeExecutable(configuredEnvironment(options.environment), command()); return true; } catch { return false; }
    },
    ...(options.dshModels || options.comateModels ? {
      modelCatalog: async () => options.dshModelsEnabled?.() === false ? undefined : options.dshModels?.catalog(),
      modelEnvironment: async (model, thinking, cwd) => isDshModel(model) ? options.dshModels!.environment(model!.id, thinking)
        : options.comateModels ? { DSH_COMATE_MODELS: JSON.stringify(await options.comateModels.models('claude-code', cwd ?? process.cwd())) } : {},
      close: async () => { await options.dshModels?.close(); },
    } : {}),
    protocolVersion: 2,
    spawn: raw => {
      const env = withNodeOnPath(configuredEnvironment(raw));
      const cli = executable(env);
      const extraArgs = options.args?.length ? { DSH_CLAUDE_EXTRA_ARGS: JSON.stringify(options.args) } : {};
      // The SDK spawns the CLI as CLAUDE_CODE_ENTRYPOINT=sdk-ts, which drops the Artifact tools (and with them /design's
      // canvas) unless CLAUDE_CODE_ARTIFACT is truthy. Default it on; a user-set value still wins.
      return { command: process.execPath, args: [bundled('claude-agent-acp.mjs')], env: { CLAUDE_CODE_ARTIFACT: '1', ...withReclaudeEnvironment(cli, env), ...extraArgs, CLAUDE_AGENT_ACP_PROTOCOL: 'v2', CLAUDE_CODE_EXECUTABLE: cli, CLAUDE_AGENT_SDK_CLIENT_APP: `${pkg.name}/${pkg.version}` } };
    },
    // The same system-prompt append the SDK adapter used; ACP forwards it through the agent's own options channel. Host
    // instructions (delegation) ride along, so they stay out of the user's messages and survive context compaction.
    sessionMeta: (_kind, instructions, discussion, modelEnvironment, model) => ({ systemPrompt: { append: interactionInstructions + '\n\n' + feedbackOf(settings()) + (instructions ?? '') },
      ...(discussion || modelEnvironment?.ANTHROPIC_BASE_URL || (modelEnvironment?.DSH_COMATE_MODELS && model) ? { claudeCode: { options: {
        ...(modelEnvironment?.DSH_COMATE_MODELS && model ? { model } : {}),
        ...(discussion ? {
        tools: ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch'], allowDangerouslySkipPermissions: false,
        settingSources: [], settings: { disableAllHooks: true }, plugins: [],
        extraArgs: { 'strict-mcp-config': '' },
        } : {}),
        ...(modelEnvironment?.ANTHROPIC_BASE_URL ? { model: modelEnvironment.ANTHROPIC_MODEL, env: modelEnvironment,
          settings: { ...(discussion ? { disableAllHooks: true } : {}), apiKeyHelper: '', env: modelEnvironment } } : {}),
      } } } : {}),
    }),
    legacyThinkingOptions: { auto: 'default', off: 'default' },
    titleCommand: title => `/rename ${title}`,
    inspectAccount: async () => {
      // A gateway account is read from the gateway itself: the CLI's rate_limits carries none of its yuan balance.
      if (options.oneApiQuota) return fetchOneApiQuota(await options.oneApiQuota.credentials(), options.harnessId ?? 'claude-code');
      const claudeCommand = command();
      const claudeConfigDir = configDir();
      const inspector = new ClaudeInspector({
        environment: applyCustomEnv(options.environment, options.env), cwd: process.cwd(), closeTimeoutMs: 7_000,
        ...(claudeCommand ? { command: claudeCommand } : {}),
        ...(claudeConfigDir ? { configDir: claudeConfigDir } : {}),
        ...(options.args?.length ? { args: options.args } : {}),
      });
      try {
        const account = await inspector.account();
        return account && claudeAccountSnapshot(account.usage, account.email);
      } finally { await inspector.close().catch(() => {}); }
    },
    accountUpdate: meta => claudeRateLimitSnapshot(meta['_claude/rateLimit']),
    // A result's usage_update names what the cycle answered (claude-agent-acp acp-agent.js 3957-3970); these origins are
    // its AUTONOMOUS_RESULT_ORIGINS (257-263), the cycles that run with no prompt of the user's.
    continuationEnd: update => ['task-notification', 'peer', 'coordinator', 'observer', 'observer-activity'].includes((update as { _meta?: { '_claude/origin'?: { kind?: string } } })._meta?.['_claude/origin']?.kind ?? ''),
    limits: limitsOf(settings),
  };
}
