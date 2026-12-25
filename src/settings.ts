/**
 * The plugin's configuration. The Loader parses the profile entry with `Config`; DSH Settings edits its volatile fields
 * live (namespace = the profile entry id) and persists them in the profile's Cordis patch. Consumers read a fresh
 * snapshot on every use, so an edit applies to the next request, cache fill or session without a restart.
 */
import Schema from '@deepseek-ai/schemastery';
import { CUSTOM_HARNESS_ID_PATTERN } from './contracts.js';
import { feedbackInstructions } from './feedback.js';

// No `.max(Infinity)` for an unbounded field: DSH Settings sends the schema as JSON, where Infinity becomes null and the
// page's rebuilt schema would then reject every value.
const count = (min: number, value: number, max?: number) => (max === undefined ? Schema.natural().min(min) : Schema.natural().min(min).max(max)).default(value).volatile();
const customHarnessSchema = Schema.object({
  id: Schema.string().pattern(CUSTOM_HARNESS_ID_PATTERN).required(),
  label: Schema.string(),
  kind: Schema.union(['codex', 'claude-code']).required(),
  command: Schema.string().pattern(/\S/).required(),
  configDir: Schema.string(),
  args: Schema.array(Schema.string()),
  env: Schema.dict(Schema.string()),
  dshModels: Schema.boolean().default(false),
  /** The Harness sits in front of a OneAPI gateway (ducc): its account quota is the gateway's yuan balance. */
  oneApiQuota: Schema.boolean().default(false),
  /** reclaude's read-only personal API key: adds the carpool seat's weekly dollar quota to the account panel. Never passed to the CLI. */
  reclaudeApiKey: Schema.string(),
});
/** A built-in Harness's display name (empty keeps the default) and whether its pickers hide it; bound sessions keep working. */
const builtinHarnessSchema = Schema.object({ label: Schema.string(), hidden: Schema.boolean() });
/**
 * Page-editable display name and visibility of a custom Harness, keyed by its `id`; an unset name keeps the YAML entry's. Everything
 * else (launch fields, DSH models, OneAPI quota) stays YAML-only: a page-editable field is writable by every remote connection.
 */
const customHarnessOverrideSchema = Schema.object({ label: Schema.string(), hidden: Schema.boolean() });
/**
 * The model / thinking / permission a session of a Harness starts in, keyed by Harness id (`dsh` included): a new session, a
 * switch to it, and a teammate whose dispatch setting leaves a field unset. An unset field is the Harness's own default.
 */
const harnessConfigSchema = Schema.object({ model: Schema.string(), thinking: Schema.string(), permission: Schema.string() });
/** The model / thinking a Team teammate starts on without a pick, keyed by Harness id; `disabled` keeps the Harness off the Team. */
const dispatchModelSchema = Schema.object({ model: Schema.string(), thinking: Schema.string(), disabled: Schema.boolean() });
export const Config = Schema.object({
  /** Plugin state directory; not live, since sidecars would have to move with it. */
  root: Schema.string(),
  codexCommand: Schema.string().default('codex').volatile(),
  /** Explicit Codex user directory (`CODEX_HOME`); unset inherits the environment or Codex's default. */
  codexConfigDir: Schema.string().volatile(),
  /** Unset: `CLAUDE_COMMAND_PATH`, then `claude` on PATH and the usual install locations; supports `reclaude`. */
  claudeCommand: Schema.string().volatile(),
  /** Explicit Claude Code configuration directory (`CLAUDE_CONFIG_DIR`); unset falls back to env or reclaude's active binding. */
  claudeConfigDir: Schema.string().volatile(),
  /** Extra isolated Harnesses backed by `codex` or `claude-code`; YAML-only, never edited from DSH Settings. */
  customHarnesses: Schema.array(customHarnessSchema).default([]),
  builtinHarnesses: Schema.object({ dsh: builtinHarnessSchema, codex: builtinHarnessSchema, 'claude-code': builtinHarnessSchema, antigravity: builtinHarnessSchema, pi: builtinHarnessSchema, opencode: builtinHarnessSchema, workbuddy: builtinHarnessSchema, devin: builtinHarnessSchema }).default({}).volatile(),
  customHarnessOverrides: Schema.dict(customHarnessOverrideSchema).default({}).volatile(),
  harnessConfigs: Schema.dict(harnessConfigSchema).default({}).volatile(),
  /** A missing model or thinking falls to the Harness's own config (`harnessConfigs`). */
  dispatchModels: Schema.dict(dispatchModelSchema).default({}).volatile(),
  /** The permission mode a Team teammate starts in, keyed by Harness id; no entry follows the Harness's own config. */
  dispatchPermissions: Schema.dict(Schema.string()).default({}).volatile(),
  defaultHarness: Schema.string().pattern(/^(?:last|dsh|(?!harness$)[a-z0-9][a-z0-9_-]{0,63})$/).default('last').volatile(),
  /** Whether to show the sidebar Agent Running card and compact panel launchers into a horizontal icon bar. */
  sidebarAgentBoard: Schema.boolean().default(false).volatile(),
  /** Whether a turn that ends on a usage limit with a known reset plans one continuation by itself (cancellable). */
  autoResume: Schema.boolean().default(true).volatile(),
  /** How long after the stated reset the planned continuation waits, so the quota has surely come back. */
  autoResumeDelayMinutes: count(0, 5, 1440),
  idleCloseSeconds: count(5, 60),
  progressFeedback: Schema.boolean().default(true).volatile(),
  progressFeedbackText: Schema.string().role('textarea').default(feedbackInstructions).volatile(),
  requestTimeoutSeconds: count(5, 60),
  sessionLoadTimeoutSeconds: count(10, 120),
  toolOutputChars: count(1_000, 64_000),
  // A switched branch's history rides in the session instructions (Codex: an environment variable), so it stays bounded.
  branchContextChars: count(1_000, 60_000, 120_000),
  catalogCacheSeconds: count(0, 60),
  // Account probes are rate-limited upstream.
  quotaCacheSeconds: count(10, 60),
  antigravityQuotaSeconds: count(1, 30),
  pluginCacheSeconds: count(0, 30),
  recoveryCheckSeconds: count(5, 30),
  acpStderr: Schema.boolean().default(false).volatile(),
});
type Parsed = ReturnType<typeof Config>;
export type CustomHarnessEntry = Parsed['customHarnesses'][number];
export interface NormalizedCustomHarness {
  id: string;
  label: string;
  kind: 'codex' | 'claude-code';
  command: string;
  configDir?: string;
  args?: string[];
  env?: Record<string, string>;
  dshModels: boolean;
  oneApiQuota: boolean;
  reclaudeApiKey?: string;
}
/** Deduplicates custom harnesses by `id` (keeping the first) and normalizes optional fields. */
export function normalizeCustomHarnesses(entries: readonly CustomHarnessEntry[] | undefined): NormalizedCustomHarness[] {
  if (!entries?.length) return [];
  const seen = new Set<string>();
  const normalized: NormalizedCustomHarness[] = [];
  for (const entry of entries) {
    if (seen.has(entry.id)) {
      console.warn(`[harness] duplicate customHarness id ignored: ${entry.id}`);
      continue;
    }
    seen.add(entry.id);
    const configDir = entry.configDir?.trim() || undefined;
    const args = entry.args?.length ? [...entry.args] : undefined;
    const env = entry.env && Object.keys(entry.env).length ? { ...entry.env } : undefined;
    const reclaudeApiKey = entry.reclaudeApiKey?.trim() || undefined;
    normalized.push({
      id: entry.id,
      label: entry.label?.trim() || entry.id,
      kind: entry.kind,
      command: entry.command.trim(),
      ...(configDir ? { configDir } : {}),
      ...(args ? { args } : {}),
      ...(env ? { env } : {}),
      dshModels: entry.dshModels === true,
      oneApiQuota: entry.oneApiQuota === true,
      ...(reclaudeApiKey ? { reclaudeApiKey } : {}),
    });
  }
  return normalized;
}
/** One snapshot of the live settings. */
export type Settings = { readonly [K in Exclude<keyof Parsed, 'root'>]-?: Parsed[K] extends { get(): infer V } ? V : Parsed[K] };
export type SettingsSource = () => Settings;

/** Reads the current values behind a parsed Config's volatile references. */
export function settingsOf(config: Parsed): SettingsSource {
  return () => Object.fromEntries(Object.entries(config).flatMap(([key, value]) => key === 'root' ? []
    : [[key, typeof value === 'object' && value !== null && 'get' in value && typeof value.get === 'function' ? value.get() : value]])) as Settings;
}
/** Built-in defaults, for callers constructed without a profile entry (tests, probes). */
export const defaultSettings = settingsOf(Config({}));
/** The progress-feedback contract given to each Harness session, or nothing when turned off. */
export const feedbackOf = (settings: Settings) => settings.progressFeedback ? settings.progressFeedbackText ?? '' : '';
