import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
/**
 * Agent Client Protocol sessions behind the Host contract. One adapter per agent program; each session owns
 * one agent process. Codex and Claude Code differ only by the profile in acp-profiles.ts.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { createInterface } from 'node:readline';
import { StringDecoder } from 'node:string_decoder';
import { client, ndJsonStream, RequestError, type ClientConnection, type ClientContext } from '@agentclientprotocol/sdk/unstable';
import { client as clientV2 } from '@agentclientprotocol/sdk/experimental/v2/unstable';
import type * as acp from '@agentclientprotocol/sdk/unstable';
import pkg from '../package.json' with { type: 'json' };
import {
  HarnessOutputChannel, harnessIdSchema, harnessModelRefSchema, harnessPermissionModeIdSchema, harnessThinkingOptionIdSchema, supportsModelConfig,
  hostInteractionIdSchema, hostItemIdSchema, nativeSessionRefSchema, validateHostInteractionResponse,
  type HarnessAccountSnapshot, type HarnessAdapter, type HarnessError, type HarnessPlugin, type HarnessId, type HarnessInspection, type HarnessModelCatalog,
  type HarnessModelRef, type HarnessOutput, type HarnessPermissionModeCatalog, type HarnessResult, type HarnessSession,
  type HarnessSessionCapabilities, type HarnessSessionState, type HarnessSkill, type HostApprovalInteraction, type HostChoiceQuestion,
  type HostCommand, type HostEvent, type HostInput, type HostInteraction, type HostInteractionId, type HostItem, type HostItemOf,
  type HostItemOutcome, type HostItemSnapshot, type HostQuestion, type HostQuestionInteraction, type HostTurnId, type HostTurnSnapshot,
  type HostUsage, type HarnessSubagent, type HarnessSubagentEntry, type HarnessBackgroundTask, type InteractionRespondCommand, type JsonValue, type ModelSelectCommand, type NativeSessionRef, type OpenSessionInput,
  type PermissionModeSelectCommand, type ThinkingSelectCommand, type TurnCancelCommand, type TurnOutcome, type TurnStartCommand,
  type BuiltinExternalHarness, isFullAccessOnly,
} from './contracts.js';
import type { Quota } from './native-quota.js';

// ── Profile ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface AcpProfile {
  harnessId: string;
  /** Underlying built-in adapter kind when this profile serves a custom Harness. */
  kind?: BuiltinExternalHarness;
  /** Production profiles use v2; v1 remains available for protocol fixtures. */
  protocolVersion?: 2;
  /** Whether ACP thought chunks should be exposed as DSH reasoning rows. */
  showThoughts?: boolean;
  /**
   * Subagents as their own ACP sessions (AIR `nativeSubagentSessions`; the adapters' schemas drop a bare `subagents` capability):
   * Codex streams child threads only this way. Without
   * it the agent tags a subagent's events in the main session (Claude Code, which keeps the Agent call and report there).
   */
  nativeSubagents?: boolean;
  /** Lightweight local check for whether the underlying CLI executable is installed. */
  isInstalled?(): boolean;
  /**
   * The agent program; throws a HarnessError-like `{ code, message }` when its executable is missing. A session's process
   * gets the Host's session instructions for agents that only take them at launch (Codex's developer instructions).
   */
  spawn(environment: NodeJS.ProcessEnv, instructions?: string, usage?: (delta: HostUsage) => void): { command: string; args: string[]; env: NodeJS.ProcessEnv; cleanup?: () => void; nativeModels?: NativeModels };
  /** A provider namespace the agent prepends to DSH gateway model ids. */
  externalModelPrefix?: string;
  /** The standard fork method copies the head, but this agent ignores historical fork boundaries. */
  forkAtTurn?: false;
  /**
   * `_meta` for session/new and session/load: the agent's own options channel (system prompt, SDK options). A profile
   * that defines it carries the Host's session instructions there. Instructions never enter the user's prompt.
   */
  sessionMeta?(kind: 'create' | 'resume', instructions?: string, discussion?: true, modelEnvironment?: NodeJS.ProcessEnv, model?: string): Record<string, unknown> | undefined;
  /** DSH models offered beside the native ones; undefined while a live switch has them off. */
  modelCatalog?(): Promise<HarnessModelCatalog | undefined>;
  modelEnvironment?(model?: HarnessModelRef, thinkingOptionId?: string, cwd?: string): Promise<NodeJS.ProcessEnv>;
  authRequest?(environment: NodeJS.ProcessEnv): Record<string, unknown> | undefined;
  close?(): Promise<void>;
  /** Ids persisted by the previous, non-ACP adapters mapped onto the agent's ids. */
  legacyPermissionModes?: Record<string, string>;
  legacyThinkingOptions?: Record<string, string>;
  /** Slash-menu name of an available command; null hides it. */
  skillName?(command: acp.AvailableCommand): string | null;
  /** How a slash-menu pick of `command` is spelled in the prompt when the agent needs another form (Codex: `$skill`). */
  skillInvocation?(command: acp.AvailableCommand): string;
  /** A local command that names a new session; it pre-empts the agent's own model-driven title generation. */
  titleCommand?(title: string): string;
  /** Turn end states the agent program records natively, keyed by the user message id its history replays; ACP carries none. */
  turnOutcomes?(nativeSessionId: string): Promise<Map<string, HostTurnSnapshot['outcome']>>;
  /** Native quota probe: the whole account as windows, or a balance view, for when no session has pushed its windows. */
  inspectAccount?(): Promise<HarnessAccountSnapshot | Quota | null>;
  /** Account windows the agent pushes in a `usage_update`'s `_meta` while a session runs; null when it carries none. */
  accountUpdate?(meta: Record<string, unknown>): HarnessAccountSnapshot | null;
  /** Plugins the agent program can be pointed at from the prompt; ACP carries no plugin catalog. */
  listPlugins?(cwd: string): Promise<HarnessPlugin[]>;
  /** Live timeouts, output limit and stderr debugging; read on every use. Missing fields keep {@link DEFAULT_LIMITS}. */
  limits?(): Partial<AcpLimits>;
  /** Probe sessions are deleted rather than closed; pi-acp otherwise keeps every probe in its session map. */
  deletesProbes?: true;
  /**
   * Whether this `usage_update` closes a cycle the agent ran on its own (Claude Code answering a finished background
   * task). A profile that defines it gets such a cycle's output shown in a turn of its own instead of dropped.
   */
  continuationEnd?(update: acp.SessionUpdate): boolean;
  /**
   * Fixed permission modes of an agent without approvals whose ACP `modes` mean something else (pi-acp: thinking levels).
   * They replace the session's modes and switch locally; the agent's own mode updates are ignored.
   */
  permissionModes?(discussion?: true): acp.SessionModeState;
  /**
   * Whether switching between two of the fixed modes takes a new agent process (pi-acp: the gate extension's policy
   * is fixed at launch). The live process is then closed and the next turn resumes with the new mode.
   */
  permissionRestarts?(from: string, to: string): boolean;
}
export interface AcpLimits { requestTimeoutMs: number; loadTimeoutMs: number; toolOutputChars: number; stderr: boolean; cancelTimeoutMs: number }

const clientCapabilities = (profile: AcpProfile): acp.ClientCapabilities => ({
  session: { compaction: {}, notices: {}, configOptions: { boolean: {} } }, elicitation: { form: {}, url: {} }, plan: {},
  ...(profile.authRequest ? { auth: { _meta: { gateway: true } } } : {}),
  // `subagent-transcript`: Claude Code forwards a tagged subagent's text and reasoning too, not only its tool calls.
  _meta: { steering: { supported: true }, 'subagent-transcript': true, terminal_output_delta: true,
    // `asyncTasks`: both agents then announce backgrounded shells, which outlive the turn and die with the process.
    jetbrains: { air: { version: 1, capabilities: ['sessionFailure', 'recommendedValue', 'asyncTasks', ...(profile.nativeSubagents ? ['nativeSubagentSessions'] : [])] } } },
});
/** Subagent and background-task updates the ACP SDK's schema does not know yet; they are renamed on the wire so its validation lets them through. */
const SUBAGENT_LIFECYCLE = new Set(['subagent_spawned', 'subagent_state_update', 'async_task_spawned', 'async_task_progress', 'async_task_state_update']);
const SUBAGENT_UPDATE = '_dsh/subagent_update';
type SubagentLifecycle = { sessionUpdate: 'subagent_spawned'; subagentSessionId: string; name?: unknown; task?: unknown } | { sessionUpdate: 'subagent_state_update'; subagentSessionId: string; state: unknown };
/** AIR async task lifecycle (claude-agent-acp dist/async-tasks.js, codex-acp CodexBackgroundTerminalTasks). */
type AsyncTaskUpdate = { sessionUpdate: 'async_task_spawned' | 'async_task_progress' | 'async_task_state_update'; asyncTaskId: string;
  name?: string; toolCallId?: string; outputFilePath?: string; summary?: string; state?: HarnessBackgroundTask['status'] };
const CLOSE_TIMEOUT_MS = 5_000;
const TITLE_TIMEOUT_MS = 30_000;
const DEFAULT_LIMITS: AcpLimits = { requestTimeoutMs: 60_000, loadTimeoutMs: 120_000, toolOutputChars: 64_000, stderr: false, cancelTimeoutMs: 10_000 };
// `DSH_HARNESS_ACP_STDERR=1` still turns stderr on for a process started without the setting.
const limitsOf = (profile: AcpProfile): AcpLimits => {
  const limits = { ...DEFAULT_LIMITS, ...profile.limits?.() };
  return { ...limits, stderr: limits.stderr || process.env.DSH_HARNESS_ACP_STDERR === '1' };
};
const truncate = (text: string, limit: number) => ({ text: text.length > limit ? text.slice(0, limit) : text, truncated: text.length > limit });
const SKILLS_CONTEXT_BUDGET_NOTICE = 'Skill descriptions were shortened to fit the skills context budget.';
const record = (value: unknown): Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown, max = 500): string | undefined => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
const error = (code: HarnessError['code'], message: string, retryable = false): HarnessError => ({ code, message, retryable });
const failed = <T>(code: HarnessError['code'], message: string, retryable = false): HarnessResult<T> => ({ ok: false, error: error(code, message, retryable) });
function toError(cause: unknown, fallback: string, workbuddy = false): HarnessError {
  if (cause instanceof RequestError) {
    if (workbuddy && cause.code === -32000) return error('authenticationRequired', '请在模型菜单中点击「登录 WorkBuddy」，并在浏览器中完成独立授权。', true);
    const detail = cause.data === undefined ? '' : ` ${JSON.stringify(cause.data).slice(0, 500)}`;
    const code = cause.code === -32000 ? 'authenticationRequired' : cause.code === -32601 ? 'unsupported' : 'nativeFailure';
    return error(code, `${cause.message || fallback}${detail}`, cause.code === -32000);
  }
  const known = record(cause);
  if (typeof known.code === 'string' && typeof known.message === 'string') return error(known.code as HarnessError['code'], known.message);
  return error('nativeFailure', cause instanceof Error && cause.message ? cause.message : fallback);
}
const newItemId = () => hostItemIdSchema.parse(randomUUID());

// ── Ids: model refs must be transport-safe; ACP config values are not ────────────────────────────────────────────────

const SAFE = /^[A-Za-z0-9._~-]+$/u;
const B64 = 'b64.', LEGACY_CLAUDE = 'claude-model-v1.';
export const modelRef = (value: string): HarnessModelRef => harnessModelRefSchema.parse({ id: SAFE.test(value) ? value : B64 + Buffer.from(value, 'utf8').toString('base64url') });
export function modelValue(ref: HarnessModelRef): string {
  if (ref.id.startsWith(B64)) return Buffer.from(ref.id.slice(B64.length), 'base64url').toString('utf8');
  if (ref.id.startsWith(LEGACY_CLAUDE)) return Buffer.from(ref.id.slice(LEGACY_CLAUDE.length), 'base64url').toString('utf8');
  return ref.id;
}
/** The transcript input of a turn no prompt opened: a NUL keeps its hash apart from every prompt's, so no prompt turn's occurrence count moves. */
const CONTINUATION_INPUT = '\0continuation';
const DETACHED_LIMIT = 20_000;
/**
 * How long a finished background task keeps the process for the cycle its notification wakes: the notification itself is
 * never forwarded (claude-agent-acp acp-agent.js 4644), so nothing shows until the model's first output, which can take a minute.
 */
// ponytail: fixed cap for wakes no cycle answers (one cycle taking several notifications); count per task id if it matters.
const WAKE_GRACE_MS = 600_000;
const turnHash = (input: string) => createHash('sha256').update(input).digest('hex').slice(0, 16);
const promptText = (blocks: acp.ContentBlock[]) => blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
const fullMessageText = (content: unknown): string => Array.isArray(content) ? content.map(record).flatMap(part => part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('') : '';
const v2Commands = (commands: unknown[]): unknown[] => commands.map(value => {
  const command = record(value);
  return command.type === undefined && typeof command.name === 'string' && typeof command.description === 'string' ? { ...command, type: 'command' } : value;
});

// ── Catalogs from session/new ───────────────────────────────────────────────────────────────────────────────────────

type Opened = acp.NewSessionResponse | acp.LoadSessionResponse;
interface CompoundModels {
  variants: Map<string, Map<string, string>>;
  defaultVariant: Map<string, string>;
  parts: Map<string, { model: string; thinking?: string }>;
}
type NativeModels = (models: HarnessModelCatalog['models'], current?: string) => HarnessModelCatalog['models'];
interface Catalogs {
  catalog: HarnessModelCatalog; permissionModes?: HarnessPermissionModeCatalog;
  modelConfigId?: string; thinkingConfigId?: string; modeConfigId?: string;
  currentModel?: string; currentRawModel?: string; currentThinking?: string; currentMode?: string;
  rawModeIds: Map<string, string>;
  compoundModels?: CompoundModels;
  configOptions: Map<string, acp.SessionConfigOption>;
}
const COMPOUND_EFFORTS = [
  ['off', 'Off'], ['minimal', 'Minimal'], ['low', 'Low'], ['medium', 'Medium'],
  ['high', 'High'], ['xhigh', 'XHigh'], ['max', 'Max'], ['ultra', 'Ultra'],
] as const;
const COMPOUND_EFFORT_PATTERN = new RegExp(`^(.+)-(${COMPOUND_EFFORTS.map(([id]) => id).join('|')})$`, 'iu');
function parseCompoundModel(value: string, name: string): { model: string; label: string; effort?: string } {
  const match = COMPOUND_EFFORT_PATTERN.exec(value);
  if (!match) return { model: value, label: name };
  const effort = match[2]!.toLowerCase();
  const label = name.replace(new RegExp(`\\s*\\(${effort}\\)$`, 'iu'), '').trim() || match[1]!;
  return { model: match[1]!, label, effort };
}
const recommended = (option: acp.SessionConfigOption): string | undefined => text(record(record(record(option._meta).jetbrains).air).recommendedValue, 512);
type SelectOption = acp.SessionConfigOption & { type: 'select' };
const isSelect = (option: acp.SessionConfigOption): option is SelectOption => option.type === 'select';
const selectOptions = (option: acp.SessionConfigOption): acp.SessionConfigSelectOption[] =>
  isSelect(option) ? option.options.flatMap(entry => 'group' in entry ? entry.options : [entry]) : [];
// Keep Codex's unbounded profile names in the session catalog and expose a stable, transport-safe ID.
const permissionModeId = (raw: string) => harnessPermissionModeIdSchema.parse(raw.startsWith('permission-profile:')
  ? 'permission-profile~' + createHash('sha256').update(raw).digest('base64url') : raw);
/** Model, thought-level and mode selectors of the session; per-model effort support comes from the `models` extension. */
export function catalogsOf(opened: Opened, additional: HarnessModelCatalog = { models: [], thinkingOptions: [] }, thinkingSelection?: string, splitModelEfforts = false, externalModelPrefix?: string, nativeModels?: NativeModels): Catalogs {
  const modelId = (value: string) => externalModelPrefix && value.startsWith(`${externalModelPrefix}dsh~`) ? value.slice(externalModelPrefix.length) : value;
  const options = opened.configOptions ?? [];
  const model = options.filter(isSelect).find(option => option.category === 'model');
  const thinking = options.filter(isSelect).find(option => option.category === 'thought_level');
  const auxiliary = options.filter(option => option !== model && option !== thinking && option.category !== 'mode');
  const mode = options.filter(isSelect).find(option => option.category === 'mode');
  const modes = mode ? { currentModeId: mode.currentValue, availableModes: selectOptions(mode).map(option => ({ id: option.value, name: option.name, description: option.description, _meta: option._meta })) } : opened.modes;
  const currentMode = modes && permissionModeId(modes.currentModeId);
  const rawModeIds = new Map<string, string>();
  const availableModes = modes?.availableModes.map(mode => {
    const id = permissionModeId(mode.id);
    if (rawModeIds.has(id) && rawModeIds.get(id) !== mode.id) throw new Error('权限模式标识冲突');
    rawModeIds.set(id, mode.id);
    return { id, label: mode.name, ...(text(mode.description) ? { description: text(mode.description)! } : {}),
      ...((record(record(record(mode._meta).jetbrains).air).kind ?? record(mode._meta).kind) === 'full_access' ? { dangerous: true } : {}) };
  });
  const rawModels = model ? selectOptions(model) : [];
  const rawModelValues = new Set(rawModels.map(option => option.value));
  const available = record(record(opened as unknown).models).availableModels as unknown[] ?? [];
  // Native `agy acp` already splits `configOptions.model` into base ids while keeping `<base>-<effort>` in `models.availableModels`.
  // When a non-thinking model (e.g. orchestrator) is active, `thought_level` is omitted from `configOptions`, so avoid
  // misreading a standalone model like `gpt-oss-120b-medium` as a flat compound catalog.
  const nativeSplit = splitModelEfforts && available.some(entry => {
    const id = String(record(entry).modelId ?? '');
    const parsed = parseCompoundModel(id, String(record(entry).name ?? id));
    return parsed.effort !== undefined && !rawModelValues.has(id) && rawModelValues.has(parsed.model);
  });
  const efforts = new Map<string, Set<string>>();
  const seenNativeEfforts = new Set<string>();
  for (const entry of available) {
    const modelId = String(record(entry).modelId ?? '');
    const match = /^(.+)\[([^\]]+)\]$/u.exec(modelId);
    if (match) { (efforts.get(match[1]!) ?? efforts.set(match[1]!, new Set()).get(match[1]!)!).add(match[2]!); continue; }
    if (splitModelEfforts && (thinking || nativeSplit)) {
      if (rawModelValues.has(modelId)) { if (!efforts.has(modelId)) efforts.set(modelId, new Set()); continue; }
      const parsed = parseCompoundModel(modelId, String(record(entry).name ?? modelId));
      if (parsed.effort && rawModelValues.has(parsed.model)) {
        (efforts.get(parsed.model) ?? efforts.set(parsed.model, new Set()).get(parsed.model)!).add(parsed.effort);
        seenNativeEfforts.add(parsed.effort);
      }
    }
  }
  const parsedModels = splitModelEfforts && !thinking && !nativeSplit ? rawModels.map(option => ({ option, ...parseCompoundModel(option.value, option.name) })) : [];
  const useCompound = parsedModels.some(entry => entry.effort !== undefined);
  let compoundModels: CompoundModels | undefined;
  let thinkingOptions = thinking ? selectOptions(thinking).map(option => ({ id: harnessThinkingOptionIdSchema.parse(option.value), label: option.name }))
    : nativeSplit ? COMPOUND_EFFORTS.filter(([id]) => seenNativeEfforts.has(id)).map(([id, label]) => ({ id: harnessThinkingOptionIdSchema.parse(id), label })) : [];
  let models: HarnessModelCatalog['models'];
  let defaultModel: string | undefined;
  let currentModel: string | undefined;
  let defaultThinking: string | undefined;
  let currentThinking: string | undefined;
  if (useCompound && model) {
    const variants = new Map<string, Map<string, string>>();
    const defaultVariant = new Map<string, string>();
    const parts = new Map<string, { model: string; thinking?: string }>();
    const groups = new Map<string, { label: string; description?: string }>();
    const seenEfforts = new Set<string>();
    for (const entry of parsedModels) {
      if (!groups.has(entry.model)) {
        groups.set(entry.model, { label: entry.label, ...(text(entry.option.description, 256) ? { description: text(entry.option.description, 256)! } : {}) });
        defaultVariant.set(entry.model, entry.option.value);
      }
      const map = variants.get(entry.model) ?? variants.set(entry.model, new Map()).get(entry.model)!;
      map.set(entry.effort ?? '', entry.option.value);
      parts.set(entry.option.value, { model: entry.model, ...(entry.effort ? { thinking: entry.effort } : {}) });
      if (entry.effort) seenEfforts.add(entry.effort);
    }
    compoundModels = { variants, defaultVariant, parts };
    thinkingOptions = COMPOUND_EFFORTS.filter(([id]) => seenEfforts.has(id)).map(([id, label]) => ({ id: harnessThinkingOptionIdSchema.parse(id), label }));
    models = [...groups.entries()].map(([id, group]) => {
      const map = variants.get(id)!;
      const supported = thinkingOptions.filter(entry => map.has(entry.id)).map(entry => entry.id);
      const firstEffort = parts.get(defaultVariant.get(id)!)?.thinking;
      return {
        ref: modelRef(id), label: group.label, ...(group.description ? { resolvedModelLabel: group.description } : {}),
        supportedThinkingOptionIds: supported,
        ...(firstEffort ? { defaultThinkingOptionId: harnessThinkingOptionIdSchema.parse(firstEffort) } : {}),
      };
    });
    const rawDefault = recommended(model) ?? model.currentValue;
    defaultModel = parts.get(rawDefault)?.model ?? rawDefault;
    defaultThinking = parts.get(rawDefault)?.thinking;
    currentModel = parts.get(model.currentValue)?.model ?? model.currentValue;
    currentThinking = parts.get(model.currentValue)?.thinking;
  } else {
    models = rawModels.map(option => ({
      ref: modelRef(modelId(option.value)), label: option.name, ...(text(option.description, 256) ? { resolvedModelLabel: text(option.description, 256)! } : {}),
      ...(efforts.has(option.value) ? { supportedThinkingOptionIds: thinkingOptions.filter(entry => efforts.get(option.value)!.has(entry.id)).map(entry => entry.id) }
        : additional.thinkingOptions.length ? { supportedThinkingOptionIds: thinkingOptions.map(entry => entry.id) } : {}),
    }));
    defaultModel = model ? modelId(recommended(model) ?? model.currentValue) : undefined;
    currentModel = model ? modelId(model.currentValue) : undefined;
    if (nativeModels) models = nativeModels(models, currentModel);
    const external = currentModel && additional.models.find(entry => entry.ref.id === currentModel);
    defaultThinking = external ? external.defaultThinkingOptionId : thinking ? recommended(thinking) ?? thinking.currentValue : undefined;
    currentThinking = external ? thinkingSelection && external.supportedThinkingOptionIds?.includes(harnessThinkingOptionIdSchema.parse(thinkingSelection))
      ? thinkingSelection : external.defaultThinkingOptionId : thinking?.currentValue;
  }
  return {
    catalog: { models: [...models.filter(model => !additional.models.some(extra => extra.ref.id === model.ref.id)), ...additional.models],
      thinkingOptions: [...thinkingOptions, ...additional.thinkingOptions], ...(defaultModel ? { defaultModel: modelRef(defaultModel) } : {}),
      ...(defaultThinking ? { defaultThinkingOptionId: harnessThinkingOptionIdSchema.parse(defaultThinking) } : {}),
      configOptions: auxiliary.map(option => ({ id: option.id, label: option.name, ...(text(option.description, 256) ? { description: text(option.description, 256)! } : {}),
        currentValue: option.currentValue, ...(isSelect(option) ? { choices: selectOptions(option).map(entry => ({ value: entry.value, label: entry.name,
          ...(text(entry.description, 256) ? { description: text(entry.description, 256)! } : {}) })) } : {}) })) },
    rawModeIds, ...(availableModes && currentMode ? { currentMode, permissionModes: { modes: availableModes, defaultModeId: currentMode } } : {}),
    ...(model ? { modelConfigId: model.id, currentRawModel: model.currentValue, ...(currentModel ? { currentModel } : {}) } : {}),
    ...(thinking ? { thinkingConfigId: thinking.id } : {}), ...(currentThinking ? { currentThinking } : {}),
    ...(compoundModels ? { compoundModels } : {}),
    ...(mode ? { modeConfigId: mode.id } : {}), configOptions: new Map(auxiliary.map(option => [option.id, option])),
  };
}
const capabilitiesOf = (agent: acp.AgentCapabilities | undefined, catalogs: Catalogs, profile: AcpProfile): HarnessSessionCapabilities => ({
  configuration: { selectModel: !!catalogs.modelConfigId, selectThinkingOption: !!catalogs.thinkingConfigId || catalogs.catalog.thinkingOptions.length > 0, selectPermissionMode: !!catalogs.permissionModes, permissionModeScope: 'live' },
  history: { fork: !!agent?.sessionCapabilities?.fork, forkAcrossCwd: false, rollbackLastTurn: !!agent?.sessionCapabilities?.fork && profile.forkAtTurn !== false },
});

// ── Elicitation forms → Host questions ──────────────────────────────────────────────────────────────────────────────

// AIR associates companions through metadata; older Claude ACP names `question_<n>_custom`, native Antigravity ACP names `q<n>_other`.
const CUSTOM_ANSWER = /^(question_\d+)_custom$|^(q\d+)_other$/;
interface FormField { id: string; kind: 'string' | 'number' | 'integer' | 'boolean' | 'array'; customFor?: string; typedCustom?: boolean; secret?: boolean }
interface Form { questions: HostQuestion[]; fields: FormField[] }
/** Primitive object fields the DSH question UI can represent; null when the form needs something else. */
export function formOf(schema: acp.ElicitationSchema): Form | null {
  if (schema.type && schema.type !== 'object') return null;
  const required = new Set(schema.required ?? []);
  const questions: HostQuestion[] = [], fields: FormField[] = [];
  for (const [id, raw] of Object.entries(schema.properties ?? {})) {
    const property = raw as Record<string, unknown> & { type: string };
    const meta = record(property._meta);
    const custom = record(record(meta.jetbrains).air).customAnswer;
    const secret = property.writeOnly === true || property.format === 'password' || record(meta.codex).isSecret === true;
    const match = CUSTOM_ANSWER.exec(id);
    const customFor = (custom === true ? text(record(meta.codex).questionId) : record(custom).isCustomAnswer === true ? text(record(custom).questionId) : undefined) ?? match?.[1] ?? match?.[2];
    if (customFor && property.type === 'string' && schema.properties?.[customFor]) { fields.push({ id, kind: 'string', customFor, typedCustom: custom === true, secret }); continue; }
    const prompt = text(property.title, 200) ?? text(property.description, 200) ?? id;
    const enumOptions = (value: unknown) => Array.isArray(value) && value.every(entry => record(entry).const !== undefined && typeof record(entry).title === 'string')
      ? value.map(entry => ({ value: String(record(entry).const), label: record(entry).title as string, ...(text(record(entry).description) ? { description: text(record(entry).description)! } : {}) })) : null;
    const plain = (value: unknown) => Array.isArray(value) && value.length && value.every(entry => ['string', 'number'].includes(typeof entry)) ? value.map(entry => ({ value: String(entry), label: String(entry) })) : null;
    const choice = (options: HostChoiceQuestion['options'], multiple: boolean): HostChoiceQuestion => ({ id, type: 'choice', prompt, options, multiple, allowOther: false, optional: !required.has(id), ...(secret ? { secret } : {}) });
    if (property.type === 'array') {
      const items = record(property.items);
      const options = enumOptions(items.anyOf) ?? plain(items.enum);
      if (!options) return null;
      questions.push(choice(options, true)); fields.push({ id, kind: 'array' }); continue;
    }
    if (!['string', 'number', 'integer', 'boolean'].includes(property.type)) return null;
    const options = enumOptions(property.oneOf) ?? plain(property.enum) ?? (property.type === 'boolean' ? [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] : null);
    fields.push({ id, kind: property.type as FormField['kind'] });
    if (options) { questions.push(choice(options, false)); continue; }
    questions.push({ id, type: 'text', prompt, multiline: false, secret, optional: !required.has(id),
      ...(text(property.description, 200) && text(property.description, 200) !== prompt ? { placeholder: text(property.description, 200)! } : {}),
      ...(typeof property.default === 'string' && !secret ? { prefill: property.default } : {}) });
  }
  for (const field of fields) if (field.customFor) { const question = questions.find(entry => entry.id === field.customFor); if (question?.type === 'choice') { question.allowOther = true; if (field.secret) question.secret = true; } }
  return questions.length ? { questions, fields } : null;
}
/** Answers back into the schema's value types; free-text "other" answers of a choice go to its companion custom field. */
export function formContent(form: Form, answers: Record<string, string[]>): Record<string, acp.ElicitationContentValue> {
  const content: Record<string, acp.ElicitationContentValue> = {};
  for (const field of fields(form)) {
    const question = form.questions.find(entry => entry.id === field.id);
    const given = answers[field.id] ?? [];
    const values = question?.type === 'choice' ? given.filter(answer => question.options.some(option => option.value === answer)) : given;
    const custom = question?.type === 'choice' ? given.filter(answer => !question.options.some(option => option.value === answer)) : [];
    const companion = form.fields.find(entry => entry.customFor === field.id);
    if (companion && custom.length && !(companion.typedCustom && !values.length)) content[companion.id] = custom.join(', ');
    if (companion?.typedCustom && !values.length && custom.length) { content[field.id] = custom.join(', '); continue; }
    if (!values.length) { if (!companion && custom.length) content[field.id] = custom.join(', '); continue; }
    if (field.kind === 'array') content[field.id] = values;
    else if (field.kind === 'number' || field.kind === 'integer') {
      const value = Number(values[0]);
      if (!Number.isFinite(value) || (field.kind === 'integer' && !Number.isInteger(value))) throw new Error(`${question?.prompt ?? field.id} must be a valid ${field.kind}`);
      content[field.id] = value;
    } else if (field.kind === 'boolean') content[field.id] = values[0] === 'true';
    else content[field.id] = values[0]!;
  }
  return content;
}
const fields = (form: Form) => form.fields.filter(field => !field.customFor);

// ── Process ─────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Handlers {
  usage?(delta: HostUsage): void;
  update(notification: acp.SessionNotification): void;
  authStatus?(status: unknown): void;
  permission(request: acp.RequestPermissionRequest, signal: AbortSignal): Promise<acp.RequestPermissionResponse>;
  elicitation(request: acp.CreateElicitationRequest, signal: AbortSignal): Promise<acp.CreateElicitationResponse>;
  elicitationComplete(notification: acp.CompleteElicitationNotification): void;
  fault(cause: unknown): void;
}
// The local server prints a non-JSON banner with credentials before its first ACP response.
async function* workbuddyOutput(stdout: Readable) {
  for await (const line of createInterface({ input: stdout })) {
    if (line.trimStart().startsWith('{')) yield Buffer.from(line + '\n');
  }
}

/** One agent process and its connection; `initialize` has already succeeded when `connect` resolves. */
class AcpProcess {
  readonly agent: ClientContext;
  readonly protocolVersion: 1 | 2;
  /** Default timeout of requests to this agent, read when each request starts. */
  requestTimeoutMs = (): number => DEFAULT_LIMITS.requestTimeoutMs;
  initialized!: acp.InitializeResponse;
  private closing?: Promise<void>;
  private live = true;
  private constructor(private readonly child: ChildProcess, private readonly connection: ClientConnection, private readonly exited: Promise<void>, protocolVersion: 1 | 2, readonly nativeModels?: NativeModels) {
    this.agent = connection.agent;
    this.protocolVersion = protocolVersion;
  }
  static async connect(profile: AcpProfile, environment: NodeJS.ProcessEnv, cwd: string, handlers: Handlers, instructions?: string): Promise<AcpProcess> {
    const { command, args, env, cleanup, nativeModels } = profile.spawn(environment, instructions, handlers.usage);
    // stderr is not a protocol channel and may carry prompt text or credentials; it is discarded unless debugging asks for it.
    let child: ChildProcess;
    try { child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', limitsOf(profile).stderr ? 'inherit' : 'pipe'], windowsHide: true, detached: process.platform !== 'win32' }); }
    catch (cause) { cleanup?.(); throw cause; }
    if (cleanup) child.once('close', cleanup);
    child.stderr?.resume();
    const exited = new Promise<void>(resolve => { child.once('close', () => resolve()); child.once('error', () => resolve()); });
    const stdout = profile.kind === 'workbuddy' ? Readable.from(workbuddyOutput(child.stdout!)) : child.stdout!;
    const wire = ndJsonStream(Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>, Readable.toWeb(stdout) as ReadableStream<Uint8Array>);
    const stream = { writable: wire.writable, readable: wire.readable.pipeThrough(new TransformStream<acp.AnyMessage, acp.AnyMessage>({ transform(message, controller) {
      // Bundled adapters predate the required command tag in SDK 2.1's v2 draft.
      if (profile.protocolVersion === 2) {
        if ('result' in message && Array.isArray(record(message.result).availableCommands)) message = { ...message, result: { ...record(message.result), availableCommands: v2Commands(record(message.result).availableCommands as unknown[]) } } as acp.AnyMessage;
        if ('method' in message && message.method === 'session/update') {
          const params = record(message.params), update = record(params.update);
          if (update.sessionUpdate === 'available_commands_update' && Array.isArray(update.availableCommands)) message = { ...message, params: { ...params, update: { ...update, availableCommands: v2Commands(update.availableCommands) } } } as acp.AnyMessage;
        }
      }
      const update = 'method' in message && message.method === 'session/update' ? record(record(message.params).update).sessionUpdate : undefined;
      if (profile.protocolVersion === 2 && typeof update === 'string' && ['_subagent_update', '_subagent_spawned', '_subagent_state_update', '_async_task_spawned', '_async_task_progress', '_async_task_state_update'].includes(update) && 'params' in message) {
        const params = record(message.params), payload = record(params.update);
        controller.enqueue({ ...message, method: SUBAGENT_UPDATE, params: { ...params, update: { ...payload, sessionUpdate: update === '_subagent_update' ? update : update.slice(1) } } } as acp.AnyMessage);
        return;
      }
      controller.enqueue(typeof update === 'string' && SUBAGENT_LIFECYCLE.has(update) ? { ...message, method: SUBAGENT_UPDATE } as acp.AnyMessage : message);
    } })) };
    const reader = stream.readable.getReader();
    const readable = new ReadableStream<acp.AnyMessage>({
      async pull(controller) {
        try { const next = await reader.read(); if (next.done) controller.close(); else controller.enqueue(next.value); }
        catch (cause) { handlers.fault(cause); controller.error(cause); }
      },
      cancel: reason => reader.cancel(reason),
    });
    const app = client({ name: pkg.name })
      .onNotification('session/update', ({ params }) => handlers.update(params))
      .onNotification(SUBAGENT_UPDATE, params => params as acp.SessionNotification, ({ params }) => handlers.update(params))
      .onNotification('elicitation/complete', ({ params }) => handlers.elicitationComplete(params))
      .onNotification('_auth/status_update', params => params, ({ params }) => handlers.authStatus?.(record(params).authStatus))
      .onRequest('session/request_permission', ({ params, signal }) => handlers.permission(params, signal))
      .onRequest('elicitation/create', ({ params, signal }) => handlers.elicitation(params, signal));
    const v2 = profile.protocolVersion === 2;
    const appV2 = clientV2({ name: pkg.name })
      .onNotification('session/update', ({ params }) => handlers.update(params as unknown as acp.SessionNotification))
      .onNotification(SUBAGENT_UPDATE, params => params as acp.SessionNotification, ({ params }) => handlers.update(params))
      .onNotification('elicitation/complete', ({ params }) => handlers.elicitationComplete(params as unknown as acp.CompleteElicitationNotification))
      .onNotification('auth/status_update', () => {})
      .onNotification('quota/status_update', () => {})
      .onNotification('_auth/status_update', params => params, ({ params }) => handlers.authStatus?.(record(params).authStatus))
      .onRequest('session/request_permission', async ({ params, signal }) => {
        const subject = record(params.subject);
        const toolCall = subject.type === 'tool_call' ? record(subject.toolCall) : subject.type === 'command'
          ? { toolCallId: text(subject.toolCallId, 200) ?? randomUUID(), rawInput: { command: subject.command, cwd: subject.cwd } }
          : { toolCallId: randomUUID() };
        const options = params.options.filter(option => ['allow_once', 'allow_always', 'reject_once', 'reject_always'].includes(option.kind));
        if (!options.length) return { outcome: { outcome: 'cancelled' } };
        const meta = { ...record(params._meta), permission: { title: params.title, ...(params.description ? { description: params.description } : {}) } };
        return await handlers.permission({ sessionId: params.sessionId, toolCall: { ...toolCall, toolCallId: text(toolCall.toolCallId, 200) ?? randomUUID() }, options, _meta: meta } as acp.RequestPermissionRequest, signal) as never;
      })
      .onRequest('elicitation/create', async ({ params, signal }) => await handlers.elicitation(params as unknown as acp.CreateElicitationRequest, signal) as never);
    const connection = v2 ? appV2.connect({ ...stream, readable }) as unknown as ClientConnection : app.connect({ ...stream, readable });
    const process_ = new AcpProcess(child, connection, exited, v2 ? 2 : 1, nativeModels);
    process_.requestTimeoutMs = () => limitsOf(profile).requestTimeoutMs;
    void Promise.race([process_.connection.closed, exited]).then(() => { if (process_.live) { process_.live = false; handlers.fault(new Error(`${profile.harnessId} agent exited`)); } });
    try {
      const info = { name: pkg.name, version: pkg.version, title: 'DSH Harness Plugin' };
      if (v2) {
        const response = await request<{ protocolVersion: number; capabilities?: { session?: { fork?: unknown } }; _meta?: Record<string, unknown> }>(process_, 'initialize', { protocolVersion: 2, info, capabilities: clientCapabilities(profile) });
        if (response.protocolVersion !== 2) throw new Error('ACP v2 协商失败');
        process_.initialized = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { ...(response.capabilities?.session?.fork ? { fork: {} } : {}) } }, ...(response._meta ? { _meta: response._meta } : {}) };
      } else process_.initialized = await request<acp.InitializeResponse>(process_, 'initialize', { protocolVersion: 1, clientCapabilities: clientCapabilities(profile), clientInfo: info });
      const auth = profile.authRequest?.(environment);
      if (auth) await request(process_, v2 ? 'auth/login' : 'authenticate', auth);
      return process_;
    } catch (cause) { await process_.close(); throw cause; }
  }
  close(): Promise<void> {
    return this.closing ??= (async () => {
      this.live = false;
      this.connection.close();
      const child = this.child;
      if (child.exitCode !== null || child.signalCode !== null) return;
      const signal = (value: NodeJS.Signals) => { try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, value); else child.kill(value); } catch { /* already gone */ } };
      signal('SIGTERM');
      const settled = await Promise.race([this.exited.then(() => true), new Promise<false>(resolve => setTimeout(() => resolve(false), CLOSE_TIMEOUT_MS).unref())]);
      if (!settled) { signal('SIGKILL'); await this.exited; }
    })();
  }
}
/** Handlers for processes that never run a turn: catalog probes and forks. */
const IDLE_HANDLERS: Handlers = {
  update: () => {}, permission: async () => ({ outcome: { outcome: 'cancelled' } }), elicitation: async () => ({ action: 'cancel' }), elicitationComplete: () => {}, fault: () => {},
};
function v2Options(value: unknown): acp.SessionConfigOption[] {
  if (!Array.isArray(value)) throw new Error('ACP v2 配置项格式无效');
  return value.map(value => {
    const option = record(value);
    if (typeof option.configId !== 'string') throw new Error('ACP v2 配置项缺少标识');
    const options = Array.isArray(option.options) ? option.options.map(value => {
      const entry = record(value);
      return typeof entry.groupId === 'string' ? { ...entry, group: entry.groupId } : entry;
    }) : option.options;
    return { ...option, id: option.configId, ...(options !== undefined ? { options } : {}) } as unknown as acp.SessionConfigOption;
  });
}
async function request<T = unknown>(process_: AcpProcess, method: string, params: unknown, timeoutMs = process_.requestTimeoutMs()): Promise<T> {
  const input = process_.protocolVersion === 2 && method === 'session/set_config_option' && typeof record(params).value === 'string'
    ? { ...record(params), type: 'id' } : params;
  const result = await process_.agent.request<T>(method, input, { cancellationSignal: AbortSignal.timeout(timeoutMs) });
  if (process_.protocolVersion === 2 && Array.isArray(record(result).configOptions)) return { ...record(result), configOptions: v2Options(record(result).configOptions) } as T;
  return result;
}
async function waitFor<T>(work: () => T | undefined, timeoutMs: number): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { const value = work(); if (value !== undefined) return value; await new Promise(resolve => setTimeout(resolve, 25)); }
  return work();
}

const withPermissionModes = <T extends Opened>(profile: AcpProfile, opened: T, discussion?: true): T =>
  profile.permissionModes ? { ...opened, modes: profile.permissionModes(discussion), configOptions: opened.configOptions?.filter(option => option.category !== 'mode') } : opened;

/** Appends `--dangerously-skip-permissions` as Antigravity's skip-approvals mode and preserves it across config updates. */
function withAntigravityPermission(catalogs: Catalogs, bypassPermissions = false): Catalogs {
  if (!catalogs.permissionModes) return catalogs;
  const modes = catalogs.permissionModes.modes.some(mode => mode.id === 'bypassPermissions')
    ? catalogs.permissionModes.modes
    : [...catalogs.permissionModes.modes, { id: harnessPermissionModeIdSchema.parse('bypassPermissions'), label: '跳过审批',
      description: '以 --dangerously-skip-permissions 启动 agy：文件修改、命令和 MCP 工具调用都会自动批准，不再询问。下次启动 agy 进程时生效。', dangerous: true }];
  return {
    ...catalogs,
    permissionModes: { modes, defaultModeId: bypassPermissions ? harnessPermissionModeIdSchema.parse('bypassPermissions') : catalogs.permissionModes.defaultModeId },
    ...(bypassPermissions ? { currentMode: 'bypassPermissions' } : {}),
  };
}

/** agy-acp discovers models after startup and publishes the catalog to its active session. */
function pendingModels(profile: AcpProfile) {
  let pushed: acp.SessionNotification | undefined;
  return {
    observe(event: acp.SessionNotification) {
      if (event.update.sessionUpdate === 'config_option_update' && event.update.configOptions.some(option => option.category === 'model')) pushed = event;
    },
    async apply(opened: Opened, sessionId: string) {
      if ((profile.kind ?? profile.harnessId) !== 'antigravity' || opened.configOptions?.some(option => option.category === 'model')) return;
      const event = await waitFor(() => pushed?.sessionId === sessionId ? pushed : undefined, Math.min(limitsOf(profile).requestTimeoutMs, 15_000));
      if (event?.update.sessionUpdate === 'config_option_update') opened.configOptions = event.update.configOptions;
    },
  };
}

// ── Transcript: replayed history plus live turns, the source of snapshots and fork points ───────────────────────────

interface TranscriptTurn {
  hash: string; input: string; items: HostItemSnapshot[]; lastAgentMessageId?: string; hasOutput: boolean; userMessageId?: string;
  /** Replayed tool calls by id (their merged updates), and the ones history never shows finished. */
  tools?: Map<string, { call: acp.ToolCallUpdate; snapshot: HostItemSnapshot }>; openTools?: Set<string>;
  /** A failure the agent restored into history (Claude Code's usage-limit notice). */
  failure?: string;
  /** The agent recorded that the user stopped this turn. */
  interrupted?: boolean;
}
/** Claude Code records a stopped turn as a user message of its own right after it (the Agent SDK matches it the same way). */
const INTERRUPTION_MARKER = /^\[Request interrupted by user[^\]]*\]$/;
class Transcript {
  readonly turns: TranscriptTurn[] = [];
  constructor(private readonly outputLimit: () => number = () => DEFAULT_LIMITS.toolOutputChars) {}
  private agentMessageId?: string;
  private readonly agentMessages = new Map<string, HostItemOf<'agentMessage'>>();
  /** Prompt hash plus its occurrence: stable for a finished turn, and the same for a replayed history. */
  key(turn: TranscriptTurn): string {
    const index = this.turns.indexOf(turn);
    return `${turn.hash}.${this.turns.slice(0, index).filter(entry => entry.hash === turn.hash).length + 1}`;
  }
  begin(input: string, userMessageId?: string): TranscriptTurn {
    const turn: TranscriptTurn = { hash: turnHash(input), input, items: [], hasOutput: false, ...(userMessageId ? { userMessageId } : {}) };
    this.turns.push(turn);
    this.agentMessageId = undefined;
    this.agentMessages.clear();
    return turn;
  }
  /** Replayed updates rebuild turns; a user chunk with a new message id opens the next one. */
  replay(update: acp.SessionUpdate): void {
    const last = this.turns.at(-1);
    const v2 = record(update);
    if (v2.sessionUpdate === 'user_message' && typeof v2.messageId === 'string') {
      if (last?.userMessageId === v2.messageId && v2.content === undefined) return;
      const content = fullMessageText(v2.content);
      if (last?.userMessageId === v2.messageId) { last.input = content; last.hash = turnHash(content); }
      else if (last && INTERRUPTION_MARKER.test(content.trim())) last.interrupted = true;
      else this.begin(content, v2.messageId);
      return;
    }
    if (update.sessionUpdate === 'user_message_chunk') {
      const chunk = update.content.type === 'text' ? update.content.text : '';
      if (last && update.messageId && last.userMessageId === update.messageId) { last.input += chunk; last.hash = turnHash(last.input); return; }
      if (last && INTERRUPTION_MARKER.test(chunk.trim())) { last.interrupted = true; return; }
      this.begin(chunk, update.messageId ?? undefined);
      return;
    }
    if (!last) return;
    if (v2.sessionUpdate === 'agent_message' && typeof v2.messageId === 'string') {
      let item = this.agentMessages.get(v2.messageId);
      if (!item) {
        item = { type: 'agentMessage', itemId: newItemId(), text: '' };
        this.agentMessages.set(v2.messageId, item);
        last.items.push({ item, outcome: { status: 'succeeded' } });
      }
      if (v2.content !== undefined) item.text = fullMessageText(v2.content);
      this.agentMessageId = v2.messageId;
      last.lastAgentMessageId = v2.messageId;
      last.hasOutput = true;
      return;
    }
    const notice = noticeOf(update);
    if (notice) {
      if (update.sessionUpdate === 'session_info_update' && sessionFailure(update._meta)?.severity === 'error') last.failure = notice.title;
      return;
    }
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
      const previous = last.items.at(-1);
      if (previous?.item.type === 'agentMessage' && update.messageId && this.agentMessageId === update.messageId) previous.item.text += update.content.text;
      else {
        const item: HostItemOf<'agentMessage'> = { type: 'agentMessage', itemId: newItemId(), text: update.content.text };
        last.items.push({ item, outcome: { status: 'succeeded' } });
        if (update.messageId) this.agentMessages.set(update.messageId, item);
      }
      this.agentMessageId = update.messageId ?? undefined;
      last.hasOutput = true;
      if (update.messageId) last.lastAgentMessageId = update.messageId;
    } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const tools = last.tools ??= new Map(), open = last.openTools ??= new Set();
      const entry = tools.get(update.toolCallId);
      update = terminalUpdate(update, entry ? replayedOutput(entry.call) : '', this.outputLimit());
      const call = { ...entry?.call, ...Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined && value !== null)) } as acp.ToolCallUpdate;
      if (call.name === 'AskUserQuestion') return;
      let item = toolItem(call);
      const shown = entry?.snapshot.item;
      if (shown?.type === 'toolExecution' && fileRow(shown) && item.type === 'toolExecution') item = { ...item, toolName: shown.toolName, arguments: shown.arguments };
      const output = replayedOutput(call);
      const images = toolImages(call);
      if (output || images.length) {
        const { text, truncated } = truncate(output, this.outputLimit());
        item = item.type === 'commandExecution' ? { ...item, output: text, outputTruncated: truncated } : { ...item, output: { content: [...(text ? [{ type: 'text' as const, text }] : []), ...images], ...(truncated ? { truncated } : {}) } };
      }
      const outcome: HostItemOutcome = call.status === 'completed' ? { status: 'succeeded' } : call.status === 'failed' ? { status: 'failed', error: error('nativeFailure', 'Tool failed') }
        : { status: 'cancelled', reason: '原生记录未显示该工具完成' };
      // An API-run server tool (srvtoolu_) called beside a client tool never gets a result: Claude calls it again under a new id.
      if (call.status === 'completed' || call.status === 'failed' || update.toolCallId.startsWith('srvtoolu_')) open.delete(update.toolCallId); else open.add(update.toolCallId);
      if (entry) { entry.call = call; entry.snapshot.item = item; entry.snapshot.outcome = outcome; }
      else { const snapshot = { item, outcome }; tools.set(update.toolCallId, { call, snapshot }); last.items.push(snapshot); }
      last.hasOutput = true;
    } else if (update.sessionUpdate === 'session_info_update') {
      const failure = sessionFailure(update._meta);
      if (failure?.severity === 'error') last.failure = failure.title;
    }
  }
  /** `native` holds turn outcomes the agent program recorded itself, by user message id; they beat inference from replayed content. */
  snapshot(harnessId: HarnessId, nativeSessionId: string, native?: Map<string, HostTurnSnapshot['outcome']>): HostTurnSnapshot[] {
    return this.turns.map(turn => ({
      nativeTurnRef: { harnessId, nativeSessionId, nativeTurnKey: this.key(turn), formatVersion: 1 },
      input: [{ type: 'text', text: turn.input }], items: turn.items.flatMap(snapshot => {
        const call = turn.tools?.get(snapshot.item.itemId)?.call;
        const diffs = call?.content?.filter(part => part.type === 'diff') ?? [];
        return call?.kind === 'edit' && !dshTool(call) && diffs.length
          ? diffs.map((diff, index) => ({ item: diffItem(`${call.toolCallId}#${index}`, diff), outcome: snapshot.outcome })) : [snapshot];
      }),
      outcome: (turn.userMessageId ? native?.get(turn.userMessageId) : undefined) ?? inferredOutcome(turn),
    }));
  }
}
/**
 * ACP history carries no turn end state, so it is inferred conservatively: a stop the agent recorded cancels the turn, and only a turn that ends on the agent's own
 * message after every tool finished counts as done. Anything else stays unknown for the user to judge.
 */
function inferredOutcome(turn: TranscriptTurn): HostTurnSnapshot['outcome'] {
  if (turn.failure) return { status: 'failed', error: error('nativeFailure', turn.failure) };
  if (turn.interrupted) return { status: 'cancelled', reason: '原生记录显示该轮已被用户中断' };
  if (!turn.hasOutput) return { status: 'unknown', reason: '原生记录没有该轮的回复' };
  if (turn.openTools?.size) return { status: 'unknown', reason: '原生记录中该轮有未完成的工具调用' };
  if (turn.items.at(-1)?.item.type !== 'agentMessage') return { status: 'unknown', reason: '原生记录中该轮停在工具调用，没有收尾回复' };
  return { status: 'succeeded' };
}
/** Tool output as history replays it: Codex's formatted or aggregated text, Claude Code's result blocks, or text content. */
function replayedOutput(call: acp.ToolCallUpdate): string {
  const raw = call.rawOutput, fields = record(raw);
  const direct = typeof raw === 'string' ? raw : [fields.formatted_output, fields.aggregatedOutput, fields.output].find(value => typeof value === 'string');
  if (typeof direct === 'string') return direct;
  if (Array.isArray(raw)) return raw.flatMap(part => record(part).type === 'text' && typeof record(part).text === 'string' ? [record(part).text as string] : []).join('\n');
  return (call.content ?? []).flatMap(part => part.type === 'content' && part.content.type === 'text' ? [part.content.text] : []).join('');
}
/** Only local image links enter the existing durable attachment path. */
function toolImages(call: acp.ToolCallUpdate): NonNullable<HostItemOf<'toolExecution'>['output']>['content'] {
  return (call.content ?? []).flatMap<NonNullable<HostItemOf<'toolExecution'>['output']>['content'][number]>(part => {
    if (part.type !== 'content') return [];
    const content = part.content;
    if (content.type === 'image') return [{ type: 'image' as const, mimeType: content.mimeType, base64Data: content.data }];
    if (content.type !== 'resource_link') return [];
    try {
      const path = content.uri.startsWith('file:') ? fileURLToPath(content.uri) : content.uri;
      return isAbsolute(path) && (/\.(png|jpe?g|webp|gif)$/iu.test(path) || content.mimeType?.startsWith('image/')) ? [{ type: 'imageFile' as const, path }] : [];
    } catch { return []; }
  });
}
/** Codex 2 AIR and pi-acp (Zed's `terminal_output`) terminal chunks append; the final event carries the exit code instead of rawOutput. */
function terminalUpdate<T extends acp.ToolCallUpdate>(call: T, previousOutput: string, limit: number): T {
  const meta = record(call._meta), delta = record(meta.terminal_output_delta).data ?? record(meta.terminal_output).data;
  const exitCode = record(meta.terminal_exit).exit_code;
  if (typeof delta !== 'string' && typeof exitCode !== 'number') return call;
  return { ...call, rawOutput: { ...record(call.rawOutput), output: (previousOutput + (typeof delta === 'string' ? delta : '')).slice(0, limit + 1),
    ...(typeof exitCode === 'number' ? { exitCode } : {}) } };
}
const commandOf = (raw: unknown): string | undefined => {
  const fields = record(raw);
  const value = fields.command ?? fields.CommandLine;
  return typeof value === 'string' && value.trim() ? value : Array.isArray(value) && value.every(part => typeof part === 'string') && value.length ? value.join(' ') : undefined;
};
const exitCodeOf = (raw: unknown): number | undefined => {
  const fields = record(raw);
  return typeof fields.exitCode === 'number' ? fields.exitCode : typeof fields.exit_code === 'number' ? fields.exit_code : undefined;
};
const hasInput = (value: unknown) => value !== undefined && value !== null && (typeof value !== 'object' || Object.keys(record(value)).length > 0);
/** A command announced only by a terminal part and its title (pi-acp's bash); its input never arrives. */
const terminalCall = (call: acp.ToolCall | acp.ToolCallUpdate): boolean => !hasInput(call.rawInput) && !!call.title && !!call.content?.some(part => part.type === 'terminal');
const jsonOf = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
/**
 * A row already shown as DSH's `edit` / `write` holds the tool's input. Claude Code's PostToolUse hook later replaces the
 * call's content with one diff per hunk (claude-agent-acp dist/diff.js), which is neither that input nor a whole file.
 */
const fileRow = (item: HostItem): boolean => item.type === 'toolExecution' && (item.toolName === 'edit' || item.toolName === 'write');
function toolItem(call: acp.ToolCall | acp.ToolCallUpdate): HostItemOf<'commandExecution'> | HostItemOf<'toolExecution'> {
  // pi-acp's bash call carries its command only as the title, beside a terminal part and without input.
  const titled = call.kind === 'execute' && terminalCall(call) ? text(call.title, 4000) : undefined;
  const command = call.kind === 'execute' ? commandOf(call.rawInput) ?? titled : undefined;
  const title = text(call.title, 200);
  // Claude Code's Bash (`description`) and Antigravity's `run_command` (`toolSummary`) carry the user-facing purpose ahead of the command.
  const description = text(record(call.rawInput).description, 200) ?? text(record(call.rawInput).toolSummary, 200) ?? (title && !titled && title !== command ? title : undefined);
  const exitCode = exitCodeOf(call.rawOutput);
  if (command) return { type: 'commandExecution', itemId: hostItemIdSchema.parse(call.toolCallId), command,
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(description ? { description } : {}), ...(text(record(call.rawInput).cwd, 1000) ? { cwd: text(record(call.rawInput).cwd, 1000)! } : {}) };
  const native = dshTool(call);
  return { type: 'toolExecution', itemId: hostItemIdSchema.parse(call.toolCallId), toolName: native?.toolName ?? text(call.name, 120) ?? title ?? call.kind ?? 'tool',
    ...(call.kind ? { namespace: call.kind } : {}), arguments: native?.arguments ?? jsonOf(call.rawInput) };
}
/**
 * DSH renders `read`, `grep`, `glob`, `edit`, `write`, `web_fetch` and `web_search` as dedicated rows keyed by those names and
 * their DSH arguments. Claude Code and Antigravity name their tools with structured inputs; Codex describes read/search commands
 * only by kind, title and locations.
 */
function dshTool(call: acp.ToolCall | acp.ToolCallUpdate): { toolName: string; arguments: JsonValue } | undefined {
  const input = record(call.rawInput);
  const diff = call.content?.find(part => part.type === 'diff' && !Array.isArray(record(part).changes));
  const row = (toolName: string, args: Record<string, unknown>) => ({ toolName, arguments: jsonOf(args) });
  switch (call.name) {
    case 'Read': return text(input.file_path) ? row('read', { file_path: input.file_path, offset: input.offset, limit: input.limit }) : undefined;
    case 'read_file': {
      const path = text(input.Path) ?? text(input.file_path) ?? call.locations?.[0]?.path;
      const offset = typeof input.StartLine === 'number' ? input.StartLine : undefined;
      const limit = typeof input.EndLine === 'number' ? input.EndLine - (offset ?? 1) + 1 : undefined;
      return path ? row('read', { file_path: path, ...(offset !== undefined ? { offset } : {}), ...(limit !== undefined && limit > 0 ? { limit } : {}) }) : undefined;
    }
    case 'Grep': return typeof input.pattern === 'string' ? row('grep', { pattern: input.pattern, path: input.path, include: input.glob }) : undefined;
    case 'Glob': return typeof input.pattern === 'string' ? row('glob', { pattern: input.pattern, path: input.path }) : undefined;
    case 'Edit': return diff?.type === 'diff' ? row('edit', { file_path: diff.path, old_string: diff.oldText ?? '', new_string: diff.newText, replace_all: input.replace_all })
      : text(input.file_path) && typeof input.new_string === 'string' ? row('edit', { file_path: input.file_path, old_string: input.old_string, new_string: input.new_string, replace_all: input.replace_all }) : undefined;
    case 'edit_file': return diff?.type === 'diff' ? row('edit', { file_path: diff.path, old_string: diff.oldText ?? '', new_string: diff.newText })
      : text(input.Path) && typeof input.Replacement === 'string' ? row('edit', { file_path: input.Path, old_string: input.Target, new_string: input.Replacement }) : undefined;
    case 'Write': {
      const path = typeof input.file_path === 'string' ? input.file_path : input.path;
      const content = input.content ?? input.file_text ?? input.file_content;
      return diff?.type === 'diff' ? row('write', { file_path: diff.path, content: diff.newText })
        : text(path) && typeof content === 'string' ? row('write', { file_path: path, content }) : undefined;
    }
    case 'write_file': {
      const path = text(input.Path) ?? text(input.file_path) ?? text(input.path);
      const content = input.Content ?? input.content;
      return diff?.type === 'diff' ? row('write', { file_path: diff.path, content: diff.newText })
        : path && typeof content === 'string' ? row('write', { file_path: path, content }) : undefined;
    }
    case 'WebFetch': return text(input.url) ? row('web_fetch', { url: input.url }) : undefined;
    case 'WebSearch': case 'search_web': return text(input.query) ? row('web_search', { queries: [input.query] }) : undefined;
  }
  // pi-acp names a call only by its title, the pi tool name, with pi's own inputs.
  if (!call.name) switch (call.title) {
    case 'read': return text(input.path) ? row('read', { file_path: input.path, offset: input.offset, limit: input.limit }) : undefined;
    case 'edit': {
      const edits = Array.isArray(input.edits) ? input.edits.map(record).filter(edit => typeof edit.oldText === 'string' && typeof edit.newText === 'string') : [];
      return text(input.path) && edits.length ? row('edit', { file_path: input.path, old_string: edits.map(edit => edit.oldText).join('\n'), new_string: edits.map(edit => edit.newText).join('\n') })
        : diff?.type === 'diff' ? row('edit', { file_path: diff.path, old_string: diff.oldText ?? '', new_string: diff.newText }) : undefined;
    }
    case 'write': return text(input.path) && typeof input.content === 'string' ? row('write', { file_path: input.path, content: input.content }) : undefined;
    case 'grep': return typeof input.pattern === 'string' ? row('grep', { pattern: input.pattern, path: input.path, include: input.glob }) : undefined;
    case 'find': return typeof input.pattern === 'string' ? row('glob', { pattern: input.pattern, path: input.path }) : undefined;
  }
  if (input.type === 'webSearch' || (call.kind === 'search' && ['search', 'openPage', 'findInPage'].includes(String(record(input.action).type)))) {
    const action = record(input.action);
    if (text(action.url)) return row('web_fetch', { url: action.url });
    const queries = (Array.isArray(action.queries) && action.queries.length ? action.queries : [action.query ?? input.query]).filter(query => text(query));
    return queries.length ? row('web_search', { queries }) : undefined;
  }
  const title = typeof call.title === 'string' ? call.title : '';
  const read = call.kind === 'read' && /^Read file '(.+)'$/s.exec(title);
  if (read) return row('read', { file_path: call.locations?.[0]?.path ?? read[1] });
  const search = call.kind === 'search' && /^Search for '(.+)'(?: in (.+))?$/s.exec(title);
  if (search) return row('grep', { pattern: search[1], path: search[2] });
  return undefined;
}
/** Structured notices and Claude's legacy informational chunks are lifecycle data, never an answer. */
function noticeOf(update: acp.SessionUpdate): HostItemOf<'notice'> | undefined {
  if (update.sessionUpdate === 'notice') return { type: 'notice', itemId: newItemId(), severity: update.severity === 'warning' || update.severity === 'error' ? update.severity : 'info', title: update.title, text: update.description ?? '' };
  if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' && record(record(update._meta).claudeCode).kind === 'informational') {
    return { type: 'notice', itemId: newItemId(), severity: record(record(update._meta).claudeCode).level === 'warning' ? 'warning' : 'info', title: 'Harness 提示', text: update.content.text };
  }
  if (update.sessionUpdate === 'session_info_update') {
    const failure = sessionFailure(update._meta);
    const title = failure?.title ?? text(record(record(record(update._meta).codex).error).message, 500);
    if (title && !title.startsWith(SKILLS_CONTEXT_BUDGET_NOTICE)) return { type: 'notice', itemId: newItemId(), severity: failure?.severity === 'error' ? 'error' : 'warning', title, text: failure?.details ?? '' };
  }
  return undefined;
}
// ── Subagents: what each one said and did, for the sidebar; never part of the main transcript ─────────────────────────

export const SUBAGENT_LIMIT = 200, SUBAGENT_ENTRY_LIMIT = 300, SUBAGENT_OUTPUT_LIMIT = 4_000;
type ToolEntry = Extract<HarnessSubagentEntry, { kind: 'tool' }>;
/** One session's subagents, bounded: the oldest subagent, and a subagent's oldest entries, give way first. */
class Subagents {
  readonly #byId = new Map<string, HarnessSubagent & { description?: string }>();
  /** Merged tool call per `subagent\0toolCallId`, and the message id of each subagent's trailing text entry. */
  readonly #tools = new Map<string, { call: acp.ToolCallUpdate; entry: ToolEntry }>();
  readonly #messageIds = new Map<string, string | undefined>();
  has(id: string): boolean { return this.#byId.has(id); }
  list(): HarnessSubagent[] { return [...this.#byId.values()].map(({ description, ...agent }) => ({ ...agent, task: agent.task ?? description ?? null, entries: agent.entries.map(entry => ({ ...entry })) })); }
  delegate(id: string, sender: unknown, root: string, task: string): void {
    const agent = this.#byId.get(id);
    // Codex also delivers follow-up chat and nested agents' final answers as session_message.
    if (!agent || agent.task || (sender != null && sender !== (agent.parentId ?? root))) return;
    this.upsert(id, { task });
  }
  /** A replay can deliver consecutive turn outcomes without an intervening running state. */
  updateV2(id: string, description: string | undefined, state: Record<string, unknown>): void {
    const agent = this.#byId.get(id)!;
    if (description) agent.description = description;
    if (state.state === 'running' || state.state === 'requires_action') {
      if (agent.status === 'running') return;
      agent.status = 'running';
      agent.finishedAt = null;
      agent.startedAt = agent.updatedAt = stamp();
      this.#messageIds.delete(id);
    } else if (state.state === 'idle') {
      const reason = state.stopReason;
      const status = reason === 'cancelled' ? 'cancelled' : reason === 'error' || reason === 'refusal' ? 'failed'
        : reason === 'end_turn' || reason === 'max_tokens' || reason === 'max_turn_requests' ? 'completed' : undefined;
      if (status && agent.status !== status) this.#settleOne(agent, status);
    }
  }
  /** A first sighting starts the clock; a later one only refreshes what it is called and what it was asked to do. */
  upsert(id: string, fields: { name?: string | undefined; task?: string | undefined; parentId?: string | undefined }): void {
    const agent = this.#byId.get(id);
    if (agent) {
      if (!fields.name && !fields.task) return;
      if (fields.name) agent.name = fields.name;
      if (fields.task) agent.task = fields.task;
      if (agent.status === 'running') agent.updatedAt = stamp();
      return;
    }
    // A settled subagent is a finished record; giving way to a running one keeps the newest work on the panel.
    if (this.#byId.size >= SUBAGENT_LIMIT) this.#drop(this.#oldest(agent => agent.status !== 'running'));
    const now = stamp();
    this.#byId.set(id, { id, parentId: fields.parentId ?? null, name: fields.name ?? 'Subagent', task: fields.task ?? null, status: 'running',
      startedAt: now, updatedAt: now, finishedAt: null, entries: [] });
  }
  #oldest(matches: (agent: HarnessSubagent) => boolean): string {
    for (const [id, agent] of this.#byId) if (matches(agent)) return id;
    return this.#byId.keys().next().value!;
  }
  finish(id: string, status: HarnessSubagent['status']): void {
    const agent = this.#byId.get(id);
    if (agent?.status !== 'running') return;
    this.#settleOne(agent, status);
  }
  /** A turn that did not end normally ends every subagent still running, except those in `background` and what they launched. */
  settle(status: 'failed' | 'cancelled', background?: ReadonlySet<string>): void {
    const kept = (agent: HarnessSubagent | undefined): boolean => !!agent && (!!background?.has(agent.id) || (agent.parentId !== null && kept(this.#byId.get(agent.parentId))));
    for (const agent of this.#byId.values()) if (agent.status === 'running' && !kept(agent)) this.#settleOne(agent, status);
  }
  /** The end of a subagent freezes its clock: `finishedAt` is its last activity, so a late event cannot outdate it. */
  #settleOne(agent: HarnessSubagent, status: HarnessSubagent['status']): void {
    agent.status = status;
    agent.finishedAt = stamp();
    agent.updatedAt = agent.finishedAt;
  }
  /** While it runs, anything a subagent emits counts as activity, even an update the panel filters out of its entries. */
  append(id: string, update: acp.SessionUpdate, showThoughts: boolean): void {
    const agent = this.#byId.get(id);
    if (!agent) return;
    if (agent.status === 'running') agent.updatedAt = stamp();
    if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
      if (update.content.type !== 'text' || (update.sessionUpdate === 'agent_thought_chunk' && !showThoughts)) return;
      const kind = update.sessionUpdate === 'agent_message_chunk' ? 'message' : 'thought', last = agent.entries.at(-1), messageId = update.messageId ?? undefined;
      if (last?.kind === kind && this.#messageIds.get(id) === messageId) { last.text += update.content.text; return; }
      this.#messageIds.set(id, messageId);
      this.#push(agent, { kind, text: update.content.text });
    } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const key = `${id}\0${update.toolCallId}`, known = this.#tools.get(key);
      update = terminalUpdate(update, known ? replayedOutput(known.call) : '', SUBAGENT_OUTPUT_LIMIT);
      const call = { ...known?.call, ...Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined && value !== null)) } as acp.ToolCallUpdate;
      const status = call.status === 'completed' || call.status === 'failed' ? call.status : 'running';
      const fields = { title: text(record(call.rawInput).description, 200) ?? text(call.title, 200) ?? commandOf(call.rawInput)?.slice(0, 200) ?? text(call.name, 120) ?? 'tool',
        status, output: status === 'running' ? null : text(replayedOutput(call), SUBAGENT_OUTPUT_LIMIT) ?? null } as const;
      if (known) { known.call = call; Object.assign(known.entry, fields); return; }
      const entry: ToolEntry = { kind: 'tool', ...fields };
      this.#tools.set(key, { call, entry });
      this.#push(agent, entry);
    }
  }
  #push(agent: HarnessSubagent, entry: HarnessSubagentEntry): void {
    agent.entries.push(entry);
    if (agent.entries.length <= SUBAGENT_ENTRY_LIMIT) return;
    const dropped = agent.entries.shift();
    for (const [key, tool] of this.#tools) if (tool.entry === dropped) this.#tools.delete(key);
  }
  #drop(id: string): void {
    this.#byId.delete(id); this.#messageIds.delete(id);
    for (const key of this.#tools.keys()) if (key.startsWith(`${id}\0`)) this.#tools.delete(key);
  }
}
const subagentStatus = (state: unknown): HarnessSubagent['status'] => state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'failed';
/** ISO stamps on every subagent change: the panel times a running subagent and its silence from these. */
const stamp = (): string => new Date().toISOString();

/** A reported diff as DSH's own edit row (or write row for a new file); the edit card reads its hunk from these arguments. */
const diffTool = (itemId: string, diff: acp.Diff): HostItemOf<'toolExecution'> => ({ type: 'toolExecution', itemId: hostItemIdSchema.parse(itemId), namespace: 'edit',
  ...(typeof diff.oldText === 'string' ? { toolName: 'edit', arguments: { file_path: diff.path, old_string: diff.oldText, new_string: diff.newText } }
    : { toolName: 'write', arguments: { file_path: diff.path, content: diff.newText } }) });
function diffItem(itemId: string, diff: acp.Diff): HostItem {
  const raw = record(diff);
  if (!Array.isArray(raw.changes)) return diffTool(itemId, diff);
  const patch = record(raw.patch), unifiedDiff = patch.format === 'git_patch' && typeof patch.text === 'string' ? patch.text : '';
  const changes: import('./contracts.js').HostFileChange[] = [];
  const validPath = (value: unknown): value is string => typeof value === 'string' && value.length <= 4096 && isAbsolute(value) && !value.includes('\0');
  for (const value of raw.changes) {
    const change = record(value), path = change.path;
    if (!validPath(path) || !['add', 'delete', 'modify', 'move', 'copy'].includes(String(change.operation)) || ((change.operation === 'move' || change.operation === 'copy') && !validPath(change.oldPath)) || (raw.patch && patch.format !== 'git_patch')) {
      return { type: 'toolExecution', itemId: hostItemIdSchema.parse(itemId), namespace: 'edit', toolName: 'file_diff', arguments: jsonOf(raw) };
    }
    if (change.operation === 'move' && typeof change.oldPath === 'string') changes.push({ path: change.oldPath, kind: 'delete', unifiedDiff });
    changes.push({ path, kind: change.operation === 'add' || change.operation === 'copy' || change.operation === 'move' ? 'add' : change.operation === 'delete' ? 'delete' : 'update', unifiedDiff });
  }
  return { type: 'fileChange', itemId: hostItemIdSchema.parse(itemId), changes };
}

// ── Session ─────────────────────────────────────────────────────────────────────────────────────────────────────────

type Pending = { interaction: HostInteraction; settle(response: acp.RequestPermissionResponse | acp.CreateElicitationResponse): void; kind: 'permission' | 'form' | 'url'; form?: Form; elicitationId?: string;
  /** Asked by a subagent, which can outlive the main agent's part of the turn. */
  child?: boolean };
interface ActiveTurn {
  hostId: HostTurnId; transcript: TranscriptTurn; cancelled: boolean;
  v2MessageId?: string; v2SeenMessages?: Set<string>; v2ExpectedIds?: Set<string>; v2SteerPending?: number; v2Idle?: Record<string, unknown>;
  /** No prompt of the user's: the turn shows a cycle the agent ran on its own, and ends with it. */
  continuation?: true;
  /** Requests that waited for this turn and are not answered yet. */
  waiting?: number;
  /** The outcome of a turn whose work is over, kept until its subagents' requests are answered and its steered messages settle. */
  held?: TurnOutcome;
  message?: HostItemOf<'agentMessage'>; messageId?: string;
  thought?: HostItemOf<'reasoning'>; thoughtId?: string;
  tools: Map<string, HostItemOf<'commandExecution'> | HostItemOf<'toolExecution'>>;
  announced: Map<string, acp.ToolCallUpdate>;
  compaction: Map<string, HostItemOf<'contextCompaction'>>;
  interactions: Map<HostInteractionId, Pending>;
  done: PromiseWithResolvers<void>;
}
interface SessionOptions { profile: AcpProfile; environment: NodeJS.ProcessEnv; input: OpenSessionInput; additionalCatalog?: HarnessModelCatalog; onClosed(): void }
type V2Terminal = { decoder: StringDecoder; output: string; command?: string; exitCode?: number | null; toolCallId?: string;
  /** The end of the output, which `output` drops once truncated, and whether it says that the command was killed. */
  tail: string; killed?: boolean };
/** How Claude Code ends a background command's log. claude-agent-acp reports such a terminal's exit without a code (dist/v2/tasks.js `exitTerminal`). */
const LOGGED_END = /\n\[(?:exited with code (-?\d+)|killed)\]\s*$/;

class AcpSession implements HarnessSession {
  readonly harnessId: HarnessId;
  capabilities: HarnessSessionCapabilities;
  readonly initialUsage: HostUsage | null;
  readonly steer?: (input: HostInput[]) => Promise<HarnessResult<{ accepted: true }>>;
  readonly #channel = new HarnessOutputChannel<HarnessOutput>();
  readonly outputs = this.#channel.outputs;
  readonly #transcript: Transcript;
  readonly #subagents = new Subagents();
  /** Background tasks (backgrounded shells) still running; they keep going after the turn ends. */
  readonly #backgroundTasks = new Set<string>();
  readonly #taskDetails = new Map<string, HarnessBackgroundTask>();
  readonly #taskTools = new Map<string, acp.ToolCallUpdate>();
  readonly #taskEnds = new Set<string>();
  readonly #v2Terminals = new Map<string, V2Terminal>();
  readonly #v2BackgroundKinds = new Map<string, 'terminal' | 'tool_call'>();
  readonly #v2StoppedTasks = new Set<string>();
  /** Subagents the main session runs in the background; like background tasks they outlive the turn and die with the process. */
  #backgroundAgents = new Set<string>();
  /** Finished background tasks whose wake-up cycle has not reported its result yet, and when the last one changed. */
  #pendingWakes = 0;
  #wakeAt = 0;
  readonly #process: AcpProcess;
  readonly #sessionId: string;
  readonly #cwd: string;
  readonly #roots: string[];
  readonly #profile: AcpProfile;
  readonly #environment: NodeJS.ProcessEnv;
  readonly #bypassPermissions: boolean;
  #catalogs: Catalogs;
  readonly #additionalCatalog: HarnessModelCatalog;
  readonly #requestedThinking?: string;
  readonly #lockedMode?: string;
  #modes: Opened['modes'];
  /** The `models` extension of session/new: per-model effort support, which no later update repeats. */
  readonly #models: unknown;
  readonly #onClosed: () => void;
  #state: HarnessSessionState;
  #initialized = false;
  #usage: HostUsage | null;
  #totals = { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0 };
  #commands: HarnessSkill[] = [];
  #rawCommands: acp.AvailableCommand[] = [];
  #titlePending: boolean;
  #titling = false;
  #v2Title?: { seen: Set<string>; id?: string; idle: boolean; done: PromiseWithResolvers<void> };
  #active: ActiveTurn | null = null;
  /** What the agent wrote between turns, kept for the turn that shows it; `ended` once that cycle's result arrived. */
  #detached: { updates: acp.SessionUpdate[]; ended: boolean; waiting: number; adopted: PromiseWithResolvers<void> } | null = null;
  #fault: HarnessError | null = null;
  #closing: Promise<void> | null = null;

  private constructor(options: SessionOptions, process_: AcpProcess, sessionId: string, opened: Opened, catalogs: Catalogs, commands: HarnessSkill[], bypassPermissions = false) {
    this.#profile = options.profile; this.#environment = options.environment; this.#bypassPermissions = bypassPermissions; this.#process = process_; this.#sessionId = sessionId; this.#cwd = options.input.cwd; this.#roots = options.input.additionalDirectories ?? []; this.#onClosed = options.onClosed;
    this.#transcript = new Transcript(() => limitsOf(options.profile).toolOutputChars);
    this.harnessId = harnessIdSchema.parse(options.profile.harnessId);
    this.#catalogs = catalogs; this.#additionalCatalog = options.additionalCatalog ?? { models: [], thinkingOptions: [] }; this.#modes = opened.modes; this.#models = record(opened as unknown).models;
    this.#requestedThinking = options.input.thinkingOptionId;
    if (options.input.discussion && (options.profile.kind === 'workbuddy' || options.profile.kind === 'devin')) this.#lockedMode = options.input.permissionModeId;
    this.#commands = commands;
    this.capabilities = capabilitiesOf(process_.initialized.agentCapabilities, catalogs, options.profile);
    if (process_.protocolVersion === 2 || record(record(process_.initialized._meta).steering).supported === true) this.steer = input => this.#steer(input);
    this.#titlePending = options.input.kind === 'create' && !!options.profile.titleCommand;
    this.#state = {
      nativeRef: nativeSessionRefSchema.parse({ harnessId: this.harnessId, nativeSessionId: sessionId, formatVersion: 1 }),
      ...(catalogs.currentModel ? { effectiveModel: modelRef(catalogs.currentModel), resolvedModelLabel: catalogs.catalog.models.find(model => model.ref.id === modelRef(catalogs.currentModel!).id)?.label ?? catalogs.currentModel } : {}),
      ...(catalogs.currentThinking ? { effectiveThinkingOptionId: harnessThinkingOptionIdSchema.parse(catalogs.currentThinking), availableThinkingOptions: catalogs.catalog.thinkingOptions } : {}),
      ...(catalogs.currentMode ? { effectivePermissionModeId: harnessPermissionModeIdSchema.parse(catalogs.currentMode) } : {}),
      ...(catalogs.configOptions.size ? { configValues: Object.fromEntries([...catalogs.configOptions].map(([id, option]) => [id, option.currentValue])) } : {}),
    };
    // Counters restart with each agent process; the persisted totals stay the baseline the Host subtracts from.
    this.initialUsage = this.#usage = options.input.usage ?? null;
    if (this.#usage) this.#totals = { inputTokens: this.#usage.inputTokens ?? 0, cachedInputTokens: this.#usage.cachedInputTokens ?? 0, cacheWriteInputTokens: this.#usage.cacheWriteInputTokens ?? 0, outputTokens: this.#usage.outputTokens ?? 0 };
  }

  static async open(options: SessionOptions): Promise<AcpSession> {
    const { profile, input } = options;
    const kind = profile.kind ?? profile.harnessId;
    if (kind === 'antigravity' && input.discussion && input.permissionModeId !== 'plan') throw new Error('Antigravity 只读会话需要计划模式');
    if (kind === 'devin' && input.discussion && input.permissionModeId !== 'ask') throw new Error('Devin 只读会话需要 Ask 模式');
    if (kind === 'workbuddy' && input.discussion && input.permissionModeId !== 'plan') throw new Error('WorkBuddy 只读会话需要计划模式');
    if (isFullAccessOnly(kind)) {
      if (input.discussion) {
        if (input.permissionModeId !== 'plan') throw new Error('只读会话需要计划模式');
      } else if (input.permissionModeId !== 'default') {
        throw new Error('请先选择完全访问');
      }
    }
    // Fixed modes are enforced at launch, so unknown permission ids must never fall back to an unrestricted launch.
    const fixedModes = !input.discussion ? profile.permissionModes?.().availableModes.filter(mode => mode.id !== 'plan' || kind === 'opencode').map(mode => mode.id) : undefined;
    if (fixedModes && (!input.permissionModeId || !fixedModes.includes(input.permissionModeId))) throw new Error(`这个 Harness 不支持权限模式 ${input.permissionModeId}`);
    if (!input.discussion && input.permissionModeId === 'blocked') throw new Error('这个 Harness 不支持权限模式 blocked，请先选择权限模式');
    const gate = fixedModes ? input.permissionModeId !== 'default' : false;
    if (gate && !profile.permissionRestarts) throw new Error('这个 Harness 不支持切换权限模式');
    const bypass = kind === 'antigravity' && !input.discussion && input.permissionModeId === 'bypassPermissions';
    const modelEnvironment = await profile.modelEnvironment?.(input.model, input.thinkingOptionId, input.cwd);
    options = { ...options, environment: { ...options.environment, ...modelEnvironment }, additionalCatalog: await profile.modelCatalog?.() };
    let session: AcpSession | undefined;
    const replay: acp.SessionNotification[] = [];
    let commands: acp.AvailableCommand[] | undefined;
    const models = pendingModels(profile);
    let authStatus: unknown;
    let sessionId = input.kind === 'resume' ? input.nativeRef.nativeSessionId : undefined;
    // The policy reaches the gate extension (Pi), OpenCode config, or launch flags (Antigravity) through the environment.
    // Managed sessions on OpenCode enforce `allow-all` in opencode.jsonc so user/project rules cannot override managed permissions.
    const managed = input.mcpServers !== undefined;
    const gatePolicy = gate ? input.permissionModeId : (kind === 'opencode' && managed && input.permissionModeId === 'default' ? 'allow-all' : undefined);
    const managedMcp = (kind === 'pi' || kind === 'opencode') && input.mcpServers?.length ? JSON.stringify(input.mcpServers) : undefined;
    const gateEnvironment = { DSH_PERMISSION_GATE: gatePolicy, ...(managedMcp ? { DSH_MCP_SERVERS: managedMcp } : {}) };
    const process_ = await AcpProcess.connect(profile, { ...options.environment, ...gateEnvironment, DSH_PERMISSION_MODE: kind === 'workbuddy' ? input.permissionModeId : bypass ? 'bypassPermissions' : undefined, DSH_DISCUSSION_READ_ONLY: input.discussion ? '1' : undefined }, input.cwd, {
      update: notification => {
        if (session) { session.#notify(notification); return; }
        models.observe(notification);
        if (sessionId === undefined) return;
        if (notification.sessionId === sessionId && notification.update.sessionUpdate === 'available_commands_update') commands = notification.update.availableCommands;
        else replay.push(notification);
      },
      usage: delta => { if (session) session.#addUsage(delta); },
      authStatus: status => { if (session) session.#authChanged(status); else authStatus = status; },
      permission: (params, signal) => session ? session.#permission(params, signal) : Promise.resolve({ outcome: { outcome: 'cancelled' } }),
      elicitation: (params, signal) => session ? session.#elicitation(params, signal) : Promise.resolve({ action: 'cancel' }),
      elicitationComplete: params => { if (session) session.#elicitationComplete(params); },
      fault: cause => { if (session) session.#faulted(toError(cause, 'ACP agent exited')); },
    }, input.instructions);
    try {
      const meta = profile.sessionMeta?.(input.kind, input.instructions, input.discussion, modelEnvironment, input.model && modelValue(input.model));
      // Both agents take the standard field on new, load and fork; omitted when empty so the request stays as before.
      const roots = input.additionalDirectories?.length ? { additionalDirectories: input.additionalDirectories } : {};
      const sessionMcp = kind === 'pi' || kind === 'opencode' ? [] : (input.mcpServers ?? []);
      let opened: Opened;
      if (input.kind === 'create') {
        const created = await request<acp.NewSessionResponse>(process_, 'session/new', { cwd: input.cwd, mcpServers: sessionMcp, ...roots, ...(meta ? { _meta: meta } : {}) });
        sessionId = created.sessionId; opened = created;
      } else {
        sessionId = input.nativeRef.nativeSessionId;
        opened = await request<acp.LoadSessionResponse>(process_, process_.protocolVersion === 2 ? 'session/resume' : 'session/load', { sessionId, cwd: input.cwd, mcpServers: sessionMcp, ...roots,
          ...(process_.protocolVersion === 2 ? { replayFrom: { type: 'start' } } : {}), ...(meta ? { _meta: meta } : {}) }, limitsOf(profile).loadTimeoutMs);
      }
      opened = withPermissionModes(profile, opened, input.discussion);
      await models.apply(opened, sessionId);
      const rawCatalogs = catalogsOf(opened, options.additionalCatalog, input.thinkingOptionId, kind === 'antigravity', profile.externalModelPrefix, process_.nativeModels);
      const catalogs = kind === 'antigravity' ? withAntigravityPermission(rawCatalogs, bypass) : rawCatalogs;
      const responseCommands = record(opened).availableCommands;
      const skills = (Array.isArray(responseCommands) ? responseCommands as acp.AvailableCommand[] : await waitFor(() => commands, 3_000)) ?? [];
      session = new AcpSession(options, process_, sessionId, opened, catalogs, skillsOf(profile, skills), bypass);
      session.#rawCommands = skills;
      session.#authChanged(authStatus);
      for (const notification of replay) for (const { sessionId: owner, update } of session.#terminalEvents(notification)) if (!session.#trackTask(owner, update) && !session.#routeSubagent(owner, update)) session.#transcript.replay(update);
      await session.#applyHints(input);
      session.#initialized = true;
      return session;
    } catch (cause) { await process_.close(); throw cause; }
  }

  /** Requested model / thinking / permission that differ from the agent's current values are applied before the first turn. */
  async #applyHints(input: OpenSessionInput): Promise<void> {
    const { profile } = this;
    const thinking = input.thinkingOptionId ? profile.legacyThinkingOptions?.[input.thinkingOptionId] ?? input.thinkingOptionId : undefined;
    if (this.#catalogs.compoundModels && this.#catalogs.modelConfigId) {
      const target = this.#resolveCompoundModel(input.model ? modelValue(input.model) : undefined, thinking);
      if (target && target !== this.#catalogs.currentRawModel) await this.#setConfig(this.#catalogs.modelConfigId, target);
    } else {
      let requestedModel = input.model ? modelValue(input.model) : undefined;
      let requestedThinking = thinking;
      // Legacy bindings saved under `agy-acp` may hold a compound model id like `gemini-4-neon-medium`.
      if ((profile.kind ?? profile.harnessId) === 'antigravity' && requestedModel && !this.#catalogs.catalog.models.some(model => modelValue(model.ref) === requestedModel)) {
        const parsed = parseCompoundModel(requestedModel, requestedModel);
        if (parsed.effort && this.#catalogs.catalog.models.some(model => modelValue(model.ref) === parsed.model)) {
          requestedModel = parsed.model;
          requestedThinking ??= parsed.effort;
        }
      }
      const external = this.#additionalCatalog.models.some(model => model.ref.id === input.model?.id);
      if (profile.kind === 'workbuddy' && requestedModel && !external && !this.#catalogs.catalog.models.some(m => modelValue(m.ref) === requestedModel)) {
        throw new Error('该模型不在 WorkBuddy 当前目录中，请重新选择模型。');
      }
      if (requestedModel && this.#catalogs.modelConfigId && requestedModel !== this.#catalogs.currentModel && !(input.model?.id.startsWith('dsh~') && (profile.kind ?? profile.harnessId) === 'codex')) await this.#setConfig(this.#catalogs.modelConfigId, requestedModel);
      if (!external && requestedThinking && this.#catalogs.thinkingConfigId && requestedThinking !== this.#catalogs.currentThinking && this.#catalogs.catalog.thinkingOptions.some(option => option.id === requestedThinking)) await this.#setConfig(this.#catalogs.thinkingConfigId, requestedThinking);
    }
    const mode = input.permissionModeId ? profile.legacyPermissionModes?.[input.permissionModeId] ?? input.permissionModeId : undefined;
    // agy-acp persists a new session binding on set_config_option, even before its first prompt.
    if ((profile.kind ?? profile.harnessId) === 'antigravity') {
      const offered = this.#catalogs.permissionModes?.modes.some(entry => entry.id === mode) ?? false;
      if (!input.discussion && mode && !offered && mode !== 'auto') {
        throw new Error(`这个 Harness 不支持权限模式 ${mode}`);
      }
      // `auto` is Antigravity's default when offered; a version or account without it starts in the native default mode instead.
      const target = input.discussion ? 'plan' : mode === 'bypassPermissions' ? 'default'
        : mode === 'auto' && !offered ? 'default' : mode ?? this.#catalogs.currentMode ?? 'default';
      await this.#setConfig('mode', target);
      if (input.discussion && this.#catalogs.configOptions.get('sandbox')?.currentValue === false) {
        await this.#setConfig('sandbox', true);
      }
    }
    else if ((profile.kind === 'workbuddy' || profile.kind === 'devin') && mode && !this.#catalogs.permissionModes?.modes.some(entry => entry.id === mode)) throw new Error(`${profile.kind === 'devin' ? 'Devin' : 'WorkBuddy'} 不支持该权限模式`);
    else if (mode && this.#catalogs.permissionModes?.modes.some(entry => entry.id === mode) && mode !== this.#catalogs.currentMode) await this.#setMode(mode);
    for (const [id, value] of Object.entries(input.configValues ?? {})) {
      if (!supportsModelConfig(this.harnessId, this.#state.effectiveModel?.id ?? input.model?.id, id, profile.kind)) continue;
      const option = this.#catalogs.configOptions.get(id);
      if (option && option.currentValue !== value) await this.#setConfig(id, value);
    }
  }
  get profile(): AcpProfile { return this.#profile; }
  /** State once the requested model / thinking / permission have been applied. */
  get initialState(): HarnessSessionState { return this.#state; }

  inspect(): Extract<HarnessInspection, { status: 'ready' }> {
    return { status: 'ready', catalog: this.#catalogs.catalog, ...(this.#catalogs.permissionModes ? { permissionModes: this.#catalogs.permissionModes } : {}), capabilities: this.capabilities };
  }
  async listSkills(): Promise<HarnessSkill[]> { return this.#commands; }
  subagents(): HarnessSubagent[] { return this.#subagents.list(); }
  hasBackgroundTasks(): boolean {
    return this.hasRunningBackgroundTasks() || (this.#pendingWakes > 0 && Date.now() - this.#wakeAt < WAKE_GRACE_MS);
  }
  hasRunningBackgroundTasks(): boolean {
    return this.#backgroundTasks.size > 0 || this.#backgroundAgents.size > 0 || !!this.#detached;
  }
  async stopBackgroundTask(id: string): Promise<HarnessResult<{ stopped: boolean }>> {
    const task = this.#taskDetails.get(id);
    if (!task) return failed('invalidRequest', 'Unknown background task');
    try {
      const kind = this.#v2BackgroundKinds.get(id);
      if (this.#process.protocolVersion === 2 && kind) {
        this.#v2StoppedTasks.add(id);
        await request(this.#process, kind === 'terminal' ? 'terminal/cancel' : 'tool_call/cancel',
          kind === 'terminal' ? { sessionId: task.sessionId, terminalId: id } : { sessionId: task.sessionId, toolCallId: id });
        return { ok: true, value: { stopped: true } };
      }
      return { ok: true, value: await request(this.#process, '_session/async_task/stop', { sessionId: this.#sessionId, asyncTaskId: id }) };
    } catch (cause) {
      this.#v2StoppedTasks.delete(id);
      return { ok: false, error: toError(cause, 'Unable to stop background task') };
    }
  }

  async readSnapshot(): Promise<HarnessResult<{ turns: HostTurnSnapshot[]; state: HarnessSessionState }>> {
    if (this.#fault) return { ok: false, error: this.#fault };
    // A native record that cannot be read leaves the inferred outcomes; it never makes a turn look settled.
    const native = await this.#profile.turnOutcomes?.(this.#sessionId).catch(() => undefined);
    return { ok: true, value: { turns: this.#transcript.snapshot(this.harnessId, this.#sessionId, native), state: this.#state } };
  }

  /**
   * `session/fork`; a boundary forks through that turn's last agent message (AIR fork point extension). The fork runs in
   * its own short-lived agent process: the agent keeps a fork it created open (Codex holds its writer), and the child
   * session must be loadable by another process while this one lives on.
   */
  async fork(throughTurn?: string | null): Promise<HarnessResult<NativeSessionRef | undefined>> {
    if (this.#active || this.#fault || this.#closing) return failed('sessionBusy', '请等待原生会话结束后再分支');
    if (throughTurn === null) return { ok: true, value: undefined };
    if (!this.capabilities.history.fork) return failed('unsupported', 'Harness 未提供原生会话分支');
    let meta: Record<string, unknown> | undefined;
    if (throughTurn !== undefined) {
      const turn = this.#transcript.turns.find(entry => this.#transcript.key(entry) === throughTurn);
      if (this.#profile.forkAtTurn === false) {
        if (!turn || turn !== this.#transcript.turns.at(-1)) return failed('unsupported', '这个 Harness 只支持从会话末尾分支');
      } else {
        if (!turn?.lastAgentMessageId) return failed('invalidRequest', '无法确认分支末尾的原生边界');
        meta = { jetbrains: { air: { fork: { version: 1, messageId: turn.lastAgentMessageId } } } };
      }
    }
    try {
      const process_ = await AcpProcess.connect(this.#profile, this.#environment, this.#cwd, IDLE_HANDLERS);
      try {
        const forked = await request<acp.ForkSessionResponse>(process_, 'session/fork', { sessionId: this.#sessionId, cwd: this.#cwd, ...(this.#roots.length ? { additionalDirectories: this.#roots } : {}), ...(meta ? { _meta: meta } : {}) }, limitsOf(this.#profile).loadTimeoutMs);
        if (!forked.sessionId || forked.sessionId === this.#sessionId) throw new Error('Harness 返回了错误的分支身份');
        return { ok: true, value: nativeSessionRefSchema.parse({ harnessId: this.harnessId, nativeSessionId: forked.sessionId, formatVersion: 1 }) };
      } finally { await process_.close(); }
    } catch (cause) { return { ok: false, error: toError(cause, '无法创建原生会话分支') }; }
  }

  #v2ReadyToFinish(active: ActiveTurn): boolean {
    if (!active.v2Idle || !active.v2MessageId || (active.v2SteerPending ?? 0) > 0 || this.#childAsks(active)) return false;
    const seen = active.v2SeenMessages;
    if (!seen?.has(active.v2MessageId)) return false;
    for (const id of active.v2ExpectedIds ?? []) if (!seen.has(id)) return false;
    return true;
  }

  #childAsks(active: ActiveTurn): boolean { return !!this.#profile.continuationEnd && !active.cancelled && (!!active.waiting || [...active.interactions.values()].some(pending => pending.child)); }
  /** Ends a turn that only waited for its subagents' requests or its steered messages. */
  #finishHeld(active: ActiveTurn): void {
    if (this.#active !== active || active.v2SteerPending || this.#childAsks(active)) return;
    if (active.held) this.#finish(active, active.held);
    else if (this.#v2ReadyToFinish(active)) this.#finishV2(active, active.v2Idle!);
  }

  async #steer(input: HostInput[]): Promise<HarnessResult<{ accepted: true }>> {
    const active = this.#active;
    if (!active || this.#fault) return failed('invalidState', '当前没有可插入的原生轮次');
    const prompt = blocksOf(input, this.#profile.kind === 'opencode' || this.#profile.kind === 'workbuddy' || this.#profile.kind === 'devin');
    // ACP v2 (claude-agent-acp 0.119+) steers a busy turn through `session/prompt`; adapters declaring `_meta.steering` keep `_session/steering`.
    if (this.#process.protocolVersion === 2 && record(record(this.#process.initialized._meta).steering).supported !== true) {
      active.v2SteerPending = (active.v2SteerPending ?? 0) + 1;
      // The response comes only once Claude reads the message, at its next tool boundary (dist/v2/session.js `prompt`), so it
      // has no time limit and the caller does not wait for it; the turn stays open until then.
      void this.#process.agent.request('session/prompt', { sessionId: this.#sessionId, prompt }).then(result => {
        const messageId = text(record(result).messageId, 200);
        if (messageId) (active.v2ExpectedIds ??= new Set()).add(messageId);
      }, cause => {
        if (this.#active !== active || this.#fault) return;
        this.#update({ sessionUpdate: 'notice', severity: 'warning', title: '插话未送达',
          description: active.cancelled ? '停止时 Harness 还没有读到这条插话，需要时请重新发送。' : `Harness 没有接收这条插话，请重新发送。${toError(cause, '').message}` } as acp.SessionUpdate);
      }).finally(() => {
        active.v2SteerPending!--;
        this.#finishHeld(active);
      });
      return { ok: true, value: { accepted: true } };
    }
    try {
      // DSH requeues late messages. Otherwise pi-acp also starts a detached prompt for the same message.
      const result = record(await request(this.#process, '_session/steering', { sessionId: this.#sessionId, prompt,
        ...(this.#profile.kind === 'pi' ? { _meta: { steering: { idleBehavior: 'promptRequired' } } } : {}) }));
      // A definite refusal: nothing reached the native turn, so the caller may send it again.
      if (result.outcome !== 'injected') return failed('invalidState', '原生轮次已结束，插入未被接收');
      return { ok: true, value: { accepted: true } };
    } catch (cause) { return { ok: false, error: toError(cause, '插入未被接收') }; }
  }

  execute(command: TurnStartCommand): Promise<HarnessResult<{ turnId: HostTurnId }>>;
  execute(command: TurnCancelCommand): Promise<HarnessResult<{ cancellationRequested: true }>>;
  execute(command: InteractionRespondCommand): Promise<HarnessResult<{ accepted: true }>>;
  execute(command: ModelSelectCommand | ThinkingSelectCommand | PermissionModeSelectCommand): Promise<HarnessResult<{ completed: true }>>;
  execute(command: import('./contracts.js').ConfigSelectCommand): Promise<HarnessResult<{ completed: true }>>;
  async execute(command: HostCommand): Promise<HarnessResult<unknown>> {
    if (this.#fault) return { ok: false, error: this.#fault };
    if (this.#closing) return failed('invalidState', 'ACP session closed');
    try {
      switch (command.type) {
        case 'turn.start': return this.#start(command);
        case 'turn.cancel': {
          const active = this.#active;
          if (!active || active.hostId !== command.turnId) return failed('invalidState', 'Turn is not active');
          active.cancelled = true;
          await this.#process.agent.notify('session/cancel', { sessionId: this.#sessionId });
          // The main agent is already idle and reports no further end.
          if (active.held || active.v2Idle) { active.held = { status: 'cancelled', reason: 'Cancelled by user' }; this.#finishHeld(active); }
          // Codex 0.157 never completes a turn interrupted inside a cua_repl call; the wedged process is dropped so Stop
          // still ends the turn, and the next turn resumes the native session in a fresh one.
          setTimeout(() => {
            if (this.#active !== active) return;
            this.#finish(active, { status: 'cancelled', reason: 'Cancelled by user' });
            void this.close();
          }, limitsOf(this.#profile).cancelTimeoutMs).unref();
          return { ok: true, value: { cancellationRequested: true } };
        }
        case 'interaction.respond': return this.#respond(command);
        case 'model.select': {
          if (this.#active) return failed('sessionBusy', 'Model selection requires an idle session', true);
          if (!this.#catalogs.modelConfigId) return failed('unsupported', 'Harness does not select models');
          if (!this.#catalogs.catalog.models.some(model => model.ref.id === command.model.id)) return failed('invalidRequest', 'Unknown model');
          const value = this.#catalogs.compoundModels
            ? this.#resolveCompoundModel(modelValue(command.model), this.#catalogs.currentThinking)
            : modelValue(command.model);
          if (!value) return failed('invalidRequest', 'Unknown model');
          await this.#setConfig(this.#catalogs.modelConfigId, value);
          return { ok: true, value: { completed: true } };
        }
        case 'thinking.select': {
          if (this.#active) return failed('sessionBusy', 'Thinking selection requires an idle session', true);
          if (this.#catalogs.compoundModels) {
            if (!this.#catalogs.modelConfigId) return failed('unsupported', 'Harness does not select thinking levels');
            const value = this.#resolveCompoundModel(this.#catalogs.currentModel, command.thinkingOptionId, true);
            if (!value) return failed('invalidRequest', 'Unknown thinking level');
            await this.#setConfig(this.#catalogs.modelConfigId, value);
            return { ok: true, value: { completed: true } };
          }
          if (!this.#catalogs.thinkingConfigId) return failed('unsupported', 'Harness does not select thinking levels');
          if (!this.#catalogs.catalog.thinkingOptions.some(option => option.id === command.thinkingOptionId)) return failed('invalidRequest', 'Unknown thinking level');
          await this.#setConfig(this.#catalogs.thinkingConfigId, command.thinkingOptionId);
          return { ok: true, value: { completed: true } };
        }
        case 'permissionMode.select': {
          if (this.#lockedMode && command.permissionModeId !== this.#lockedMode) return failed('invalidRequest', '只读会话不能变更权限');
          if (!this.#catalogs.permissionModes?.modes.some(mode => mode.id === command.permissionModeId)) return failed('invalidRequest', 'Unknown permission mode');
          const currentMode = this.#catalogs.currentMode ?? this.#modes?.currentModeId ?? '';
          const restarts = this.#profile.permissionRestarts?.(currentMode, command.permissionModeId)
            ?? ((this.#profile.kind ?? this.#profile.harnessId) === 'antigravity' && (currentMode === 'bypassPermissions') !== (command.permissionModeId === 'bypassPermissions'));
          // A mode fixed at launch ends the process; the binding keeps the new mode and the next turn resumes on it.
          if (restarts) { this.#modeChanged(command.permissionModeId); await this.close(); return { ok: true, value: { completed: true } }; }
          if (this.#bypassPermissions && command.permissionModeId === 'bypassPermissions') return { ok: true, value: { completed: true } };
          await this.#setMode(command.permissionModeId);
          return { ok: true, value: { completed: true } };
        }
        case 'config.select': {
          if (this.#active) return failed('sessionBusy', 'Configuration selection requires an idle session', true);
          if (!supportsModelConfig(this.harnessId, this.#state.effectiveModel?.id, command.configId, this.#profile.kind)) return failed('unsupported', '当前模型不支持这个配置');
          const option = this.#catalogs.configOptions.get(command.configId);
          if (!option || typeof option.currentValue !== typeof command.value
            || (isSelect(option) && !selectOptions(option).some(entry => entry.value === command.value))) return failed('invalidRequest', 'Unknown configuration value');
          await this.#setConfig(command.configId, command.value);
          return { ok: true, value: { completed: true } };
        }
      }
    } catch (cause) {
      const failure = toError(cause, 'ACP operation failed');
      if (failure.code === 'authenticationRequired') this.#authChanged({ kind: 'none', label: '未登录' });
      return { ok: false, error: failure };
    }
  }

  async #setConfig(configId: string, value: string | boolean): Promise<void> {
    if (configId === this.#catalogs.modelConfigId && typeof value === 'string' && value.startsWith('dsh~') && this.#profile.externalModelPrefix) value = this.#profile.externalModelPrefix + value;
    const response = await request<acp.SetSessionConfigOptionResponse>(this.#process, 'session/set_config_option', {
      sessionId: this.#sessionId, configId, value, ...(typeof value === 'boolean' ? { type: 'boolean' as const } : {}),
    });
    this.#configChanged(response.configOptions);
  }
  async #setMode(modeId: string): Promise<void> {
    if (this.#profile.permissionModes) {
      if (!this.#profile.permissionModes().availableModes.some(mode => mode.id === modeId)) throw new Error('这个 Harness 不支持该权限模式');
      this.#modeChanged(modeId);
      return;
    }
    if ((this.#profile.kind ?? this.#profile.harnessId) === 'antigravity') {
      await this.#setConfig('mode', modeId);
      return;
    }
    if (this.#profile.kind === 'workbuddy' || this.#profile.kind === 'devin') {
      await this.#setConfig('mode', modeId);
      if (this.#catalogs.currentMode !== modeId) throw new Error(`${this.#profile.kind === 'devin' ? 'Devin' : 'WorkBuddy'} 未确认权限变更`);
      return;
    }
    const rawModeId = this.#catalogs.rawModeIds.get(modeId) ?? modeId;
    if (this.#process.protocolVersion === 2) {
      if (!this.#catalogs.modeConfigId) throw new Error('ACP v2 未提供权限模式配置');
      await this.#setConfig(this.#catalogs.modeConfigId, rawModeId);
      return;
    }
    await request(this.#process, 'session/set_mode', { sessionId: this.#sessionId, modeId: rawModeId });
    this.#modeChanged(rawModeId);
  }
  #modeChanged(rawModeId: string): void {
    const modeId = permissionModeId(rawModeId);
    if (this.#modes) this.#modes = { ...this.#modes, currentModeId: rawModeId };
    this.#catalogs.currentMode = modeId;
    if (this.#catalogs.permissionModes) this.#catalogs.permissionModes.defaultModeId = modeId;
    this.#publish({ ...this.#state, effectivePermissionModeId: modeId });
  }
  #resolveCompoundModel(model?: string, thinking?: string, strict = false): string | undefined {
    const compound = this.#catalogs.compoundModels;
    if (!compound) return model;
    const legacy = model ? compound.parts.get(model) : undefined;
    const base = legacy?.model ?? model ?? this.#catalogs.currentModel;
    if (!base) return undefined;
    const variants = compound.variants.get(base);
    if (!variants) return undefined;
    const desired = thinking ?? legacy?.thinking ?? this.#catalogs.currentThinking;
    if (desired && variants.has(desired)) return variants.get(desired);
    if (strict) return undefined;
    return compound.defaultVariant.get(base);
  }
  #configChanged(options: acp.SessionConfigOption[]): void {
    const isAntigravity = (this.#profile.kind ?? this.#profile.harnessId) === 'antigravity';
    const configOptions = this.#profile.permissionModes ? options.filter(option => option.category !== 'mode') : options;
    const rawCatalogs = catalogsOf({ configOptions, ...(this.#modes ? { modes: this.#modes } : {}), ...(this.#models ? { models: this.#models } : {}) } as Opened, this.#additionalCatalog, this.#requestedThinking ?? this.#state.effectiveThinkingOptionId, isAntigravity, this.#profile.externalModelPrefix, this.#process.nativeModels);
    const catalogs = this.#catalogs = isAntigravity ? withAntigravityPermission(rawCatalogs, this.#bypassPermissions) : rawCatalogs;
    this.capabilities = capabilitiesOf(this.#process.initialized.agentCapabilities, catalogs, this.#profile);
    const { effectiveModel: _model, resolvedModelLabel: _label, effectiveThinkingOptionId: _thinking, availableThinkingOptions: _options,
      effectivePermissionModeId: _mode, configValues: _configs, ...base } = this.#state;
    this.#publish({ ...base,
      ...(catalogs.currentModel ? { effectiveModel: modelRef(catalogs.currentModel), resolvedModelLabel: catalogs.catalog.models.find(model => model.ref.id === modelRef(catalogs.currentModel!).id)?.label ?? catalogs.currentModel } : {}),
      ...(catalogs.currentThinking ? { effectiveThinkingOptionId: harnessThinkingOptionIdSchema.parse(catalogs.currentThinking), availableThinkingOptions: catalogs.catalog.thinkingOptions } : {}),
      ...(catalogs.currentMode ? { effectivePermissionModeId: harnessPermissionModeIdSchema.parse(catalogs.currentMode) } : {}),
      configValues: Object.fromEntries([...catalogs.configOptions].map(([id, option]) => [id, option.currentValue])),
    });
  }
  #authChanged(raw: unknown): void {
    const status = record(raw);
    const kind = text(status.kind, 80), label = text(status.label, 500);
    if (!kind || !label) return;
    const account = record(status.account);
    const authStatus = { kind, label, ...(text(status.detail, 500) ? { detail: text(status.detail, 500)! } : {}),
      ...(status.account ? { account: Object.fromEntries(['email', 'plan', 'organization'].flatMap(key => text(account[key], 500) ? [[key, text(account[key], 500)!]] : [])) } : {}) };
    if (JSON.stringify(authStatus) === JSON.stringify(this.#state.authStatus)) return;
    this.#state = { ...this.#state, authStatus };
    this.#emit({ type: 'session.auth.changed', authStatus });
  }
  #publish(state: HarnessSessionState): void {
    this.#state = state;
    // initialState owns setup changes; replaying them after open can falsely revoke discussion permissions.
    if (this.#initialized) this.#emit({ type: 'session.state.changed', state });
  }

  async #start(command: TurnStartCommand): Promise<HarnessResult<{ turnId: HostTurnId }>> {
    if (this.#active) return failed('sessionBusy', 'Turn is active', true);
    if (command.continuation) return this.#continue(command.turnId);
    if (!command.input.some(part => part.type === 'image' ? part.base64Data.length > 0 : part.text.trim())) return failed('invalidRequest', 'A non-empty prompt is required');
    const blocks = blocksOf(command.input, this.#profile.kind === 'opencode' || this.#profile.kind === 'workbuddy' || this.#profile.kind === 'devin');
    const lead = blocks[0];
    if (lead?.type === 'text' && this.#profile.skillInvocation) {
      // A slash-menu pick arrives as `/name …`; the agent may need its own spelling for an explicit skill mention.
      const match = /^\/([^\s]+)(?=\s|$)/u.exec(lead.text);
      const picked = match && this.#rawCommands.find(entry => this.#profile.skillName?.(entry) === match[1] && this.#profile.skillInvocation!(entry) !== `/${match[1]}`);
      if (picked) lead.text = this.#profile.skillInvocation(picked) + lead.text.slice(match![0].length);
    }
    if (this.#titlePending) {
      this.#titlePending = false;
      // Only the user's own leading text names the session.
      const lead = blocks.find(block => block.type === 'text');
      const title = text(lead?.type === 'text' ? lead.text.split('\n').find(line => line.trim()) : undefined, 60);
      // A local command that hangs must not hold the turn; the timeout cancels the request on the agent.
      // The command's own output ("Session renamed to: …") arrives before any turn exists; it is no follow-up of the agent's.
      if (title) {
        this.#titling = true;
        try {
          if (this.#process.protocolVersion === 2) {
            const state: { seen: Set<string>; id?: string; idle: boolean; done: PromiseWithResolvers<void> } = { seen: new Set(), idle: false, done: Promise.withResolvers<void>() };
            this.#v2Title = state;
            const response = await request<{ messageId: string }>(this.#process, 'session/prompt', { sessionId: this.#sessionId, prompt: [{ type: 'text', text: this.#profile.titleCommand!(title) }] }, TITLE_TIMEOUT_MS);
            state.id = response.messageId;
            if (state.id && state.seen.has(state.id) && state.idle) state.done.resolve();
            await Promise.race([state.done.promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('ACP v2 命名轮次未结束')), TITLE_TIMEOUT_MS).unref())]);
          } else await request(this.#process, 'session/prompt', { sessionId: this.#sessionId, prompt: [{ type: 'text', text: this.#profile.titleCommand!(title) }] }, TITLE_TIMEOUT_MS).catch(() => {});
        } catch (cause) { await this.close(); throw cause; }
        finally { this.#v2Title = undefined; this.#titling = false; }
      }
    }
    const transcript = this.#transcript.begin(promptText(blocks));
    const active: ActiveTurn = { hostId: command.turnId, transcript, cancelled: false, tools: new Map(), announced: new Map(), compaction: new Map(), interactions: new Map(), done: Promise.withResolvers() };
    this.#active = active;
    this.#emit({ type: 'turn.started', turnId: command.turnId, nativeTurnRef: this.#turnRef(this.#transcript.key(transcript)) });
    // A prompt sent before the Host opened a turn for the agent's own follow-up shows that follow-up first.
    this.#adoptDetached();
    this.#process.agent.request<acp.PromptResponse>('session/prompt', { sessionId: this.#sessionId, prompt: blocks })
      .then(response => {
        if (this.#process.protocolVersion === 1) this.#finishPrompt(active, response);
        else {
          active.v2MessageId = text(record(response).messageId, 200);
          if (this.#v2ReadyToFinish(active)) this.#finishV2(active, active.v2Idle!);
        }
      }, cause => {
        const failure = toError(cause, 'Turn failed', this.#profile.kind === 'workbuddy' && !this.#state.effectiveModel?.id.startsWith('dsh~'));
        if (this.#profile.kind === 'devin' && failure.code === 'authenticationRequired') failure.message = '请在终端运行 devin auth login 登录 Devin 后重试。';
        if (this.#closedClaudeQuery(failure)) return;
        if (failure.code === 'authenticationRequired') this.#authChanged({ kind: 'none', label: '未登录' });
        this.#finish(active, active.cancelled ? { status: 'cancelled', reason: 'Cancelled by user' } : { status: 'failed', error: failure });
      });
    return { ok: true, value: { turnId: command.turnId } };
  }
  /**
   * The turn of a cycle the agent ran on its own. It carries no native turn key: history replays the cycle under the
   * text of the notification that woke the agent, which is never forwarded live (claude-agent-acp acp-agent.js 4633).
   */
  #continue(turnId: HostTurnId): HarnessResult<{ turnId: HostTurnId }> {
    const ended = this.#detached?.ended ?? true;
    const active: ActiveTurn = { hostId: turnId, transcript: this.#transcript.begin(CONTINUATION_INPUT), cancelled: false, continuation: true, tools: new Map(), announced: new Map(), compaction: new Map(), interactions: new Map(), done: Promise.withResolvers() };
    this.#active = active;
    this.#emit({ type: 'turn.started', turnId });
    this.#adoptDetached();
    if (ended) { active.held = { status: 'succeeded' }; this.#finishHeld(active); }
    return { ok: true, value: { turnId } };
  }
  #adoptDetached(): void {
    const detached = this.#detached;
    this.#detached = null;
    if (detached && this.#active) this.#active.waiting = detached.waiting;
    for (const update of detached?.updates ?? []) this.#update(update);
    detached?.adopted.resolve();
  }
  /** Runs a request that came between turns once a turn can show it. */
  #inNextTurn<T>(work: () => Promise<T>): Promise<T> {
    if (!this.#detached) {
      this.#detached = { updates: [], ended: true, waiting: 0, adopted: Promise.withResolvers() };
      this.#emit({ type: 'session.continued', reason: 'request' });
    }
    this.#detached.waiting++;
    return this.#detached.adopted.promise.then(() => {
      const active = this.#active;
      return work().finally(() => { if (active) { active.waiting!--; this.#finishHeld(active); } });
    });
  }
  /** A request without a turn to show it: of the agent's own follow-up, or of a subagent Claude Code left running in the background. */
  #asksBetweenTurns(sessionId: string): boolean {
    return !this.#active && (!!this.#detached || (this.#process.protocolVersion === 2 && !!this.#profile.continuationEnd && sessionId !== this.#sessionId && this.#owns(sessionId)));
  }
  #turnRef(key: string) { return { harnessId: this.harnessId, nativeSessionId: this.#sessionId, nativeTurnKey: key, formatVersion: 1 as const }; }

  #finishV2(active: ActiveTurn, update: Record<string, unknown>): void {
    const reason = update.stopReason;
    if (reason === 'error') {
      const failure = record(update.error);
      const code = failure.code === -32000 ? 'authenticationRequired' : 'nativeFailure';
      if (this.#closedClaudeQuery(error(code, text(failure.message, 1000) ?? 'ACP v2 轮次失败'))) return;
      if (code === 'authenticationRequired') this.#authChanged({ kind: 'none', label: '未登录' });
      this.#finish(active, { status: 'failed', error: error(code, text(failure.message, 1000) ?? 'ACP v2 轮次失败', code === 'authenticationRequired') });
    } else if (typeof reason !== 'string' || !['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled'].includes(reason)) {
      this.#finish(active, { status: 'failed', error: error('internalError', 'ACP v2 未报告可确认的轮次结果', true) });
    } else this.#finishPrompt(active, { stopReason: reason, ...(update.usage ? { usage: update.usage } : {}), ...(update._meta ? { _meta: update._meta } : {}) } as acp.PromptResponse);
  }

  #addUsage(delta: HostUsage): void {
    for (const key of ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteInputTokens'] as const) this.#totals[key] += delta[key] ?? 0;
    this.#publishUsage({ ...delta, ...this.#totals, totalTokens: this.#totals.inputTokens + this.#totals.outputTokens }, this.#active?.hostId);
  }

  #finishPrompt(active: ActiveTurn, response: acp.PromptResponse): void {
    if (response.usage) {
      // Both bundled adapters report inputTokens without cached tokens (codex-acp dist/index.js toTokenCount subtracts
      // cachedInputTokens; claude-agent-acp acp-agent.js accumulates Anthropic's cache-exclusive input_tokens), while
      // HostUsage counts cached input in inputTokens — usageDelta subtracts the buckets per turn. Fold them in here.
      const cachedInput = (response.usage.cachedReadTokens ?? 0) + (response.usage.cachedWriteTokens ?? 0);
      this.#addUsage({ inputTokens: response.usage.inputTokens + cachedInput, cachedInputTokens: response.usage.cachedReadTokens ?? 0,
        cacheWriteInputTokens: response.usage.cachedWriteTokens ?? 0, outputTokens: response.usage.outputTokens });
    }
    const failure = sessionFailure(response._meta);
    if (failure?.severity === 'error' && failure.connectionLost) { this.#faulted(error('processExited', failure.title, true)); return; }
    if (failure?.severity === 'error') { this.#finish(active, { status: 'failed', error: error('nativeFailure', failure.title, true) }); return; }
    if (response.stopReason === 'cancelled') this.#finish(active, { status: 'cancelled', reason: 'Cancelled by user' });
    else if (response.stopReason === 'refusal') this.#finish(active, { status: 'failed', error: error('nativeFailure', 'The agent refused the request') });
    else this.#finish(active, { status: 'succeeded' });
  }

  #finish(active: ActiveTurn, outcome: TurnOutcome): void {
    if (this.#active !== active) return;
    for (const pending of [...active.interactions.values()]) pending.settle(pending.kind === 'permission' ? { outcome: { outcome: 'cancelled' } } : { action: 'cancel' });
    this.#completeMessage(active, outcome);
    this.#completeThought(active, outcome);
    if (outcome.status !== 'succeeded') this.#subagents.settle(outcome.status === 'cancelled' ? 'cancelled' : 'failed', this.#fault || this.#closing ? undefined : this.#backgroundAgents);
    for (const [id, item] of active.tools) { active.tools.delete(id); this.#emit({ type: 'item.completed', turnId: active.hostId, snapshot: { item, outcome: outcome.status === 'succeeded' ? { status: 'succeeded' } : outcome } }); }
    for (const [id, item] of active.compaction) { active.compaction.delete(id); this.#emit({ type: 'item.completed', turnId: active.hostId, snapshot: { item, outcome } }); }
    this.#emit({ type: 'turn.completed', turnId: active.hostId, ...(active.continuation ? {} : { nativeTurnRef: this.#turnRef(this.#transcript.key(active.transcript)) }), outcome });
    // A turn that only showed a subagent's request has no counterpart in the native history.
    if (active.continuation && !active.transcript.hasOutput) this.#transcript.turns.splice(this.#transcript.turns.indexOf(active.transcript), 1);
    this.#active = null;
    active.done.resolve();
  }

  // ── session/update ────────────────────────────────────────────────────────────────────────────────────────────────

  #terminalEvents(notification: acp.SessionNotification): acp.SessionNotification[] {
    if (this.#process.protocolVersion !== 2) return [notification];
    const update = record(notification.update), terminalId = text(update.terminalId, 200);
    const makeUpdate = (terminal: V2Terminal): acp.SessionNotification | undefined => terminal.toolCallId ? {
      sessionId: notification.sessionId,
      update: { sessionUpdate: 'tool_call_update', toolCallId: terminal.toolCallId, rawOutput: { output: terminal.output, ...(terminal.exitCode !== undefined ? { exitCode: terminal.exitCode } : {}) } },
    } : undefined;
    if ((update.sessionUpdate === 'terminal_update' || update.sessionUpdate === 'terminal_output_chunk') && terminalId) {
      const data = update.sessionUpdate === 'terminal_update' ? record(update.output).data : update.data;
      if (typeof data === 'string' && !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}(?:==)?|[A-Za-z0-9+/]{3}=?)?$/.test(data)) {
        this.#faulted(error('internalError', 'Invalid ACP terminal output'));
        return [];
      }
      const key = `${notification.sessionId}\0${terminalId}`;
      const terminal = this.#v2Terminals.get(key) ?? { decoder: new StringDecoder('utf8'), output: '', tail: '' };
      this.#v2Terminals.set(key, terminal);
      if (update.sessionUpdate === 'terminal_update' && typeof update.command === 'string' && update.command) terminal.command = update.command;
      if (update.sessionUpdate === 'terminal_update' && 'output' in update) {
        terminal.decoder = new StringDecoder('utf8'); terminal.output = '';
        const data = record(update.output).data;
        if (typeof data === 'string') terminal.output = terminal.decoder.write(Buffer.from(data, 'base64'));
        terminal.tail = terminal.output.slice(-64);
      } else if (update.sessionUpdate === 'terminal_output_chunk' && typeof update.data === 'string') {
        const chunk = terminal.decoder.write(Buffer.from(update.data, 'base64'));
        terminal.output += chunk; terminal.tail = (terminal.tail + chunk).slice(-64);
      }
      if (update.sessionUpdate === 'terminal_update' && 'exitStatus' in update) {
        terminal.exitCode = update.exitStatus === null ? undefined : typeof record(update.exitStatus).exitCode === 'number' ? record(update.exitStatus).exitCode as number : null;
        if (update.exitStatus !== null) terminal.output += terminal.decoder.end();
        const logged = terminal.exitCode === null ? LOGGED_END.exec(terminal.tail) : null;
        if (logged) { if (logged[1] !== undefined) terminal.exitCode = Number(logged[1]); else terminal.killed = true; }
      }
      terminal.output = truncate(terminal.output, limitsOf(this.#profile).toolOutputChars + 1).text;
      if (this.#backgroundTasks.has(terminalId)) {
        const previous = this.#taskDetails.get(terminalId);
        if (previous && previous.sessionId === notification.sessionId) {
          this.#publishTask({ ...previous, ...(terminal.command ? { name: terminal.command, command: terminal.command } : {}), output: terminal.output, ...(terminal.exitCode !== undefined && terminal.exitCode !== null ? { exitCode: terminal.exitCode } : {}) });
        }
      }
      const synthetic = makeUpdate(terminal);
      return synthetic ? [synthetic] : [];
    }
    if (update.sessionUpdate === 'tool_call_update' && typeof update.toolCallId === 'string' && Array.isArray(update.content)) {
      const related: acp.SessionNotification[] = [];
      for (const value of update.content) {
        const part = record(value);
        if (part.type !== 'terminal' || typeof part.terminalId !== 'string') continue;
        const key = `${notification.sessionId}\0${part.terminalId}`;
        const terminal = this.#v2Terminals.get(key) ?? { decoder: new StringDecoder('utf8'), output: '', tail: '' };
        terminal.toolCallId = update.toolCallId; this.#v2Terminals.set(key, terminal);
        const synthetic = makeUpdate(terminal);
        if (synthetic) related.push(synthetic);
      }
      if ((update.status === 'completed' || update.status === 'failed') && related.length) {
        const terminalOutput = record(related.at(-1)?.update).rawOutput;
        return [{ ...notification, update: { ...notification.update, rawOutput: { ...record(update.rawOutput), ...record(terminalOutput) } } as acp.SessionUpdate }];
      }
      return [notification, ...related];
    }
    return [notification];
  }

  #notify(notification: acp.SessionNotification): void {
    for (const event of this.#terminalEvents(notification)) this.#notifyEvent(event);
  }
  #syncV2Background(sessionId: string, update: Record<string, unknown>): void {
    if (!Array.isArray(update.background)) return;
    const activeIds = new Set<string>(), agents = new Set<string>();
    for (const raw of update.background) {
      const item = record(raw);
      if (item.type === 'subagent' && typeof item.sessionId === 'string') agents.add(item.sessionId);
      const kind = item.type === 'terminal' ? 'terminal' : item.type === 'tool_call' ? 'tool_call' : undefined;
      const id = kind === 'terminal' ? text(item.terminalId, 200) : kind === 'tool_call' ? text(item.toolCallId, 200) : undefined;
      if (!kind || !id) continue;
      activeIds.add(id);
      const isNew = !this.#backgroundTasks.has(id);
      this.#backgroundTasks.add(id);
      this.#v2BackgroundKinds.set(id, kind);
      const terminal = kind === 'terminal' ? this.#v2Terminals.get(`${sessionId}\0${id}`) : undefined;
      const toolCallId = kind === 'tool_call' ? id : terminal?.toolCallId ?? id;
      const call = this.#taskTools.get(`${sessionId}\0${toolCallId}`);
      if (isNew || !this.#taskDetails.has(id)) {
        const name = terminal?.command ?? commandOf(call?.rawInput) ?? text(call?.title, 200) ?? id;
        this.#publishTask({
          id, sessionId, name, status: 'running', toolCallId,
          ...(terminal?.command ? { command: terminal.command } : {}),
          ...(terminal?.output ? { output: terminal.output } : {}),
        }, call);
      }
    }
    if (sessionId === this.#sessionId) {
      // One follow-up answers every subagent that ended by then; one that ends inside a turn is answered there.
      if (!this.#active && this.#profile.continuationEnd && [...this.#backgroundAgents].some(id => !agents.has(id))) { this.#pendingWakes ||= 1; this.#wakeAt = Date.now(); }
      this.#backgroundAgents = agents;
    }
    for (const [id, kind] of [...this.#v2BackgroundKinds.entries()]) {
      const existing = this.#taskDetails.get(id);
      if (!existing || existing.sessionId !== sessionId || activeIds.has(id)) continue;
      this.#v2BackgroundKinds.delete(id);
      const removed = this.#backgroundTasks.delete(id);
      const stopped = this.#v2StoppedTasks.delete(id);
      if (removed && !stopped && this.#profile.continuationEnd) { this.#pendingWakes++; this.#wakeAt = Date.now(); }
      const terminal = kind === 'terminal' ? this.#v2Terminals.get(`${sessionId}\0${id}`) : undefined;
      const call = existing.toolCallId ? this.#taskTools.get(`${sessionId}\0${existing.toolCallId}`) : undefined;
      const exitCode = terminal?.exitCode !== undefined && terminal.exitCode !== null ? terminal.exitCode : exitCodeOf(call?.rawOutput);
      const ended = kind === 'tool_call' ? call?.status as string | undefined : terminal?.killed ? 'cancelled' : undefined;
      const status = stopped || ended === 'cancelled' ? 'stopped' : ended === 'failed' || (exitCode !== undefined && exitCode !== 0) ? 'failed' : 'completed';
      this.#publishTask({
        ...existing, status,
        ...(terminal?.command ? { command: terminal.command } : {}),
        ...(terminal?.output ? { output: terminal.output } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
      }, call, true);
    }
  }

  #notifyEvent(notification: acp.SessionNotification): void {
    if (this.#fault) return;
    const failure = sessionFailure(notification.update._meta);
    if (notification.sessionId === this.#sessionId && failure?.severity === 'error' && failure.connectionLost) {
      this.#faulted(error('processExited', failure.title, true));
      return;
    }
    if (this.#process.protocolVersion === 2) {
      const update = record(notification.update);
      if (update.sessionUpdate === 'state_update') this.#syncV2Background(notification.sessionId, update);
      if (notification.sessionId === this.#sessionId) {
        const active = this.#active;
        const title = this.#v2Title;
        if (title && (update.sessionUpdate === 'user_message' || update.sessionUpdate === 'user_message_chunk') && typeof update.messageId === 'string') { title.seen.add(update.messageId); title.idle = false; return; }
        if (title && update.sessionUpdate === 'state_update' && update.state === 'idle' && title.seen.size) {
          title.idle = true;
          if (title.id && title.seen.has(title.id)) title.done.resolve();
          return;
        }
        if (update.sessionUpdate === 'config_option_update') {
          this.#configChanged(v2Options(update.configOptions));
          return;
        }
        if (active && (update.sessionUpdate === 'user_message' || update.sessionUpdate === 'user_message_chunk') && typeof update.messageId === 'string') {
          (active.v2SeenMessages ??= new Set()).add(update.messageId);
          active.v2Idle = undefined;
          if (!active.continuation) active.held = undefined;
          return;
        }
        if (active && update.sessionUpdate === 'state_update' && update.state !== 'idle') {
          active.v2Idle = undefined;
          if (!active.continuation) active.held = undefined;
          return;
        }
        if (active && update.sessionUpdate === 'state_update' && active.v2SeenMessages?.size) {
          // An idle that repeats without a stop reason only carries a new background list.
          if (!active.v2Idle || update.stopReason !== undefined) active.v2Idle = update;
          if (this.#v2ReadyToFinish(active)) this.#finishV2(active, active.v2Idle);
          return;
        }
      }
    }
    const background = this.#ofBackgroundCall(notification);
    if (!this.#trackTask(notification.sessionId, notification.update) && !this.#routeSubagent(notification.sessionId, notification.update) && !background) this.#update(notification.update);
  }
  /**
   * Whether an update belongs to a tool call of an earlier turn that goes on in the background (a command's output, its end),
   * which is the task's news and not the main agent writing again. Such calls keep their id; claude-agent-acp names the ones
   * it starts for tasks without a call `task_<id>` (dist/v2/tasks.js `adoptTasks`).
   */
  #ofBackgroundCall({ sessionId, update }: acp.SessionNotification): boolean {
    if (this.#process.protocolVersion !== 2 || !this.#profile.continuationEnd || sessionId !== this.#sessionId || (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')) return false;
    const id = update.toolCallId, active = this.#active;
    if (active ? active.tools.has(id) || active.announced.has(id) : this.#detached?.updates.some(entry => 'toolCallId' in entry && entry.toolCallId === id)) return false;
    return this.#taskTools.has(`${sessionId}\0${id}`) || ((!active || !!active.held) && id.startsWith('task_'));
  }
  /** Background output also arrives between prompt turns, before the ordinary transcript routing can take it. */
  #trackTask(sessionId: string, update: acp.SessionUpdate): boolean {
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const key = `${sessionId}\0${update.toolCallId}`, previous = this.#taskTools.get(key);
      // Claude Code also backgrounds tools that run no command (Workflow); their title and end come from the call alone.
      if (!previous && !commandOf(update.rawInput) && !(this.#process.protocolVersion === 2 && this.#profile.continuationEnd)) return false;
      const call = { ...previous, ...Object.fromEntries(Object.entries(update).filter(([, value]) => value != null)) } as acp.ToolCallUpdate;
      const normalized = terminalUpdate(update, String(record(previous?.rawOutput).output ?? ''), limitsOf(this.#profile).toolOutputChars);
      if (normalized.rawOutput !== undefined) call.rawOutput = normalized.rawOutput;
      if (typeof record(call.rawOutput).aggregatedOutput === 'string') {
        const { aggregatedOutput, ...rest } = record(call.rawOutput);
        call.rawOutput = { ...rest, output: truncate(aggregatedOutput as string, limitsOf(this.#profile).toolOutputChars).text };
      }
      if (typeof record(call.rawOutput).output === 'string') call.rawOutput = { ...record(call.rawOutput), output: truncate(record(call.rawOutput).output as string, limitsOf(this.#profile).toolOutputChars).text };
      this.#taskTools.set(key, call);
      if (this.#taskTools.size > 128) for (const key of this.#taskTools.keys()) {
        if ([...this.#taskDetails.values()].some(task => this.#backgroundTasks.has(task.id) && `${task.sessionId}\0${task.toolCallId}` === key)) continue;
        this.#taskTools.delete(key); break;
      }
      for (const task of this.#taskDetails.values()) if (task.sessionId === sessionId && task.toolCallId === update.toolCallId) this.#publishTask(task, call);
      return false;
    }
    const task = update as unknown as AsyncTaskUpdate;
    if (task.sessionUpdate === 'async_task_spawned') this.#backgroundTasks.add(task.asyncTaskId);
    else if (task.sessionUpdate === 'async_task_state_update') {
      if (task.state === 'running' || task.state === 'paused') this.#backgroundTasks.add(task.asyncTaskId);
      // An agent that answers finished tasks on its own (Claude Code) is about to be woken; the process must outlive the wait.
      else if (this.#backgroundTasks.delete(task.asyncTaskId) && this.#profile.continuationEnd) { this.#pendingWakes++; this.#wakeAt = Date.now(); }
    } else if (task.sessionUpdate !== 'async_task_progress') return false;
    const previous = this.#taskDetails.get(task.asyncTaskId);
    const details: HarnessBackgroundTask = { ...previous, id: task.asyncTaskId, sessionId, name: task.name ?? previous?.name ?? task.asyncTaskId,
      status: task.state ?? previous?.status ?? 'running',
      ...(task.toolCallId ? { toolCallId: task.toolCallId } : {}), ...(task.outputFilePath ? { outputFilePath: task.outputFilePath } : {}),
      ...(task.summary ? { summary: task.summary } : {}) };
    this.#publishTask(details, details.toolCallId ? this.#taskTools.get(`${sessionId}\0${details.toolCallId}`) : undefined);
    return true;
  }
  /** `final`: nothing about the task follows, whatever its tool call's status says. */
  #publishTask(task: HarnessBackgroundTask, call?: acp.ToolCallUpdate, final = false): void {
    const output = record(call?.rawOutput), command = commandOf(call?.rawInput);
    const body = typeof output.output === 'string' ? output.output : typeof output.aggregatedOutput === 'string' ? output.aggregatedOutput
      : typeof call?.rawOutput === 'string' ? call.rawOutput : undefined;
    const details = { ...task, ...(command ? { command } : {}), ...(body !== undefined ? { output: body } : {}),
      ...(exitCodeOf(call?.rawOutput) !== undefined ? { exitCode: exitCodeOf(call?.rawOutput)! } : {}) };
    this.#taskDetails.set(task.id, details);
    if (!final && task.status === 'completed' && task.toolCallId && !task.outputFilePath && details.exitCode === undefined && call && call.status !== 'completed' && call.status !== 'failed') {
      // Codex publishes the task end before the completed command's output/exit metadata.
      this.#taskEnds.add(task.id);
      return;
    }
    this.#taskEnds.delete(task.id);
    this.#emit({ type: 'session.task.changed', task: details });
  }
  /** The main session or one of its Codex subagent sessions; their approvals and questions reach the user alike. */
  #owns(sessionId: string): boolean { return sessionId === this.#sessionId || this.#subagents.has(sessionId); }
  /**
   * Takes what belongs to subagents; false leaves the update to the main transcript. Codex announces child sessions and
   * streams each under its own id; Claude Code tags a subagent's events with its Agent call, which itself stays in the main transcript.
   */
  #routeSubagent(sessionId: string, update: acp.SessionUpdate): boolean {
    const v2 = record(update);
    if (this.#process.protocolVersion === 2 && v2.sessionUpdate === '_subagent_update' && typeof v2.subagentSessionId === 'string') {
      this.#subagents.upsert(v2.subagentSessionId, { name: text(v2.name, 200), task: text(v2.task, 4000), ...(sessionId !== this.#sessionId ? { parentId: sessionId } : {}) });
      if (v2.state === 'completed' || v2.state === 'failed' || v2.state === 'cancelled') this.#subagents.finish(v2.subagentSessionId, v2.state);
      return true;
    }
    if (this.#process.protocolVersion === 2 && v2.sessionUpdate === 'subagent_update' && typeof v2.sessionId === 'string') {
      this.#subagents.upsert(v2.sessionId, { name: text(v2.title, 200), ...(sessionId !== this.#sessionId ? { parentId: sessionId } : {}) });
      this.#subagents.updateV2(v2.sessionId, text(v2.description, 4000), record(v2.state));
      return true;
    }
    if (this.#process.protocolVersion === 2 && v2.sessionUpdate === 'session_message' && typeof v2.recipientSessionId === 'string' && v2.recipientSessionId !== this.#sessionId) {
      const task = text(fullMessageText(v2.content), 4000);
      if (task) this.#subagents.delegate(v2.recipientSessionId, v2.senderSessionId, this.#sessionId, task);
      return true;
    }
    const lifecycle = update as unknown as SubagentLifecycle;
    if (lifecycle.sessionUpdate === 'subagent_spawned') {
      this.#subagents.upsert(lifecycle.subagentSessionId, { name: text(lifecycle.name, 200), task: text(lifecycle.task, 4000), ...(sessionId !== this.#sessionId ? { parentId: sessionId } : {}) });
      return true;
    }
    if (lifecycle.sessionUpdate === 'subagent_state_update') { this.#subagents.finish(lifecycle.subagentSessionId, subagentStatus(lifecycle.state)); return true; }
    const showThoughts = this.#profile.showThoughts !== false;
    if (sessionId !== this.#sessionId) { this.#subagents.append(sessionId, update, showThoughts); return true; }
    const claude = record(record((update as { _meta?: unknown })._meta).claudeCode);
    const parent = text(claude.parentToolUseId, 200);
    // A replayed result of a background-launched Agent call comes bare (claude-agent-acp 0.84): its call id is what names it.
    if ((update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') && (claude.subagent === true || claude.toolName === 'Agent' || claude.toolName === 'Task' || this.#subagents.has(update.toolCallId))) {
      const input = record(update.rawInput);
      this.#subagents.upsert(update.toolCallId, { name: text(input.description, 200) ?? text(update.title, 200), task: text(input.prompt, 4000), ...(parent ? { parentId: parent } : {}) });
      if (update.status === 'completed' || update.status === 'failed') this.#subagents.finish(update.toolCallId, update.status);
    }
    if (!parent) return false;
    this.#subagents.upsert(parent, {});
    this.#subagents.append(parent, update, showThoughts);
    return true;
  }

  #update(update: acp.SessionUpdate): void {
    if (update.sessionUpdate === 'available_commands_update') { this.#rawCommands = update.availableCommands; this.#commands = skillsOf(this.#profile, update.availableCommands); return; }
    if (update.sessionUpdate === 'config_option_update') { this.#configChanged(update.configOptions); return; }
    if (update.sessionUpdate === 'current_mode_update') { if (!this.#profile.permissionModes && !this.#bypassPermissions) this.#modeChanged(update.currentModeId); return; }
    if (update.sessionUpdate === 'usage_update') {
      if (update.size > 0) this.#publishUsage({ contextUsedTokens: update.used, contextWindowTokens: update.size }, this.#active?.hostId);
      const account = this.#profile.accountUpdate?.(record(update._meta));
      if (account) this.#emit({ type: 'session.account.changed', account });
      if (this.#profile.continuationEnd?.(update)) {
        // One wake answered; another may already be queued behind it, so the wait for it starts over.
        if (this.#pendingWakes) { this.#pendingWakes--; this.#wakeAt = Date.now(); }
        const active = this.#active;
        if (active?.continuation) { active.held = active.cancelled ? { status: 'cancelled', reason: 'Cancelled by user' } : { status: 'succeeded' }; this.#finishHeld(active); }
        else if (this.#detached) this.#detached.ended = true;
      }
      return;
    }
    const active = this.#active;
    const notice = noticeOf(update);
    if (notice) {
      if (active) {
        this.#completeMessage(active, { status: 'succeeded' });
        this.#emit({ type: 'item.started', turnId: active.hostId, item: notice });
        this.#emit({ type: 'item.completed', turnId: active.hostId, snapshot: { item: notice, outcome: { status: 'succeeded' } } });
      } else this.#emit({ type: 'session.notice', notice });
      return;
    }
    if (!active) {
      // The agent writes between turns when a finished background task wakes it; the Host opens a turn that takes this over.
      if (!this.#profile.continuationEnd || this.#titling) return;
      const wrote = ['agent_message', 'agent_thought', 'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update'].includes(update.sessionUpdate);
      if (!this.#detached) {
        if (!wrote) return;
        this.#detached = { updates: [], ended: false, waiting: 0, adopted: Promise.withResolvers() };
        this.#emit({ type: 'session.continued' });
      }
      // ponytail: a follow-up no turn takes over stops being kept at the cap; spill to disk if cycles ever run that long unseen.
      if (this.#detached.updates.length < DETACHED_LIMIT) this.#detached.updates.push(update);
      // The idle state that follows a cycle's end does not reopen it.
      if (wrote) this.#detached.ended = false;
      return;
    }
    const wrote = ['agent_message', 'agent_message_chunk', 'tool_call', 'tool_call_update'].includes(update.sessionUpdate);
    if (wrote || update.sessionUpdate === 'agent_thought_chunk') active.held = undefined;
    active.transcript.hasOutput ||= wrote;
    const { hostId: turnId } = active;
    const full = record(update);
    if (this.#process.protocolVersion === 2 && (full.sessionUpdate === 'agent_message' || full.sessionUpdate === 'agent_thought')) {
      const thought = full.sessionUpdate === 'agent_thought';
      if (thought && this.#profile.showThoughts === false) return;
      this.#update({ sessionUpdate: thought ? 'agent_thought_chunk' : 'agent_message_chunk', messageId: full.messageId as string,
        content: { type: 'text', text: '' } } as acp.SessionUpdate);
      const item = thought ? active.thought : active.message;
      if (item && full.content !== undefined) {
        item.text = fullMessageText(full.content);
        this.#emit({ type: 'item.updated', turnId, itemId: item.itemId, update: { type: 'text.replace', text: item.text } });
      }
      return;
    }
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        if (update.content.type !== 'text') return;
        if (update.messageId) active.transcript.lastAgentMessageId = update.messageId;
        if (active.message && update.messageId && active.messageId && update.messageId !== active.messageId) this.#completeMessage(active, { status: 'succeeded' });
        this.#completeThought(active, { status: 'succeeded' });
        if (!active.message) {
          active.message = { type: 'agentMessage', itemId: newItemId(), text: '' };
          active.messageId = update.messageId ?? undefined;
          this.#emit({ type: 'item.started', turnId, item: active.message });
        }
        active.message.text += update.content.text;
        this.#emit({ type: 'item.updated', turnId, itemId: active.message.itemId, update: { type: 'text.append', text: update.content.text } });
        return;
      }
      case 'agent_thought_chunk': {
        if (this.#profile.showThoughts === false) return;
        if (update.content.type !== 'text') return;
        this.#completeMessage(active, { status: 'succeeded' });
        if (active.thought && update.messageId && active.thoughtId && update.messageId !== active.thoughtId) this.#completeThought(active, { status: 'succeeded' });
        if (!active.thought) {
          active.thought = { type: 'reasoning', itemId: newItemId(), text: '' };
          active.thoughtId = update.messageId ?? undefined;
          this.#emit({ type: 'item.started', turnId, item: active.thought });
        }
        active.thought.text += update.content.text;
        this.#emit({ type: 'item.updated', turnId, itemId: active.thought.itemId, update: { type: 'text.append', text: update.content.text } });
        return;
      }
      case 'tool_call': case 'tool_call_update': {
        const toolCallId = update.toolCallId;
        this.#completeMessage(active, { status: 'succeeded' });
        this.#completeThought(active, { status: 'succeeded' });
        let item = active.tools.get(update.toolCallId);
        // Output can stream before the row exists (pi-acp's bash has no input to show early); it then sits on the announced call.
        update = terminalUpdate(update, item?.type === 'commandExecution' ? item.output ?? '' : item ? item.output?.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('') ?? ''
          : String(record(active.announced.get(update.toolCallId)?.rawOutput).output ?? ''), limitsOf(this.#profile).toolOutputChars);
        const merged = { ...active.announced.get(update.toolCallId), ...Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined && value !== null)) } as acp.ToolCallUpdate;
        active.announced.set(update.toolCallId, merged);
        if (!item) {
          // Agents announce a call before its input has streamed; keep sparse reports through completion.
          const ended = update.status === 'completed' || update.status === 'failed';
          // Claude Code asks through an elicitation; the host records that exchange as its own question row.
          if (merged.name === 'AskUserQuestion') { if (ended) active.announced.delete(update.toolCallId); return; }
          // A call first seen finished that only carried diffs (Codex's "Editing files") is shown as those edits alone.
          const edits = (merged.content ?? []).flatMap(part => part.type === 'diff' ? [part] : []);
          if (ended && merged.kind === 'edit' && edits.length && !dshTool(merged)) {
            active.announced.delete(update.toolCallId);
            const outcome: HostItemOutcome = update.status === 'completed' ? { status: 'succeeded' } : { status: 'failed', error: error('nativeFailure', 'File edit failed') };
            edits.forEach((diff, index) => this.#emitDone(active, diffItem(`${toolCallId}#${index}`, diff), outcome));
            return;
          }
          // Claude streams Bash input one field at a time; wait for its required description before creating the DSH row.
          if (merged.name === 'Bash' && commandOf(merged.rawInput)
            && !text(record(merged.rawInput).description, 200) && !ended) return;
          // A terminal call's title becomes its command only once it runs (pi-acp titles it "bash" while its input streams).
          if (!hasInput(merged.rawInput) && !ended && !(merged.kind === 'execute' && merged.status === 'in_progress' && terminalCall(merged))) return;
          if (!merged.title && !merged.name) return;
          item = toolItem({ ...merged, title: merged.title ?? merged.name ?? 'tool' });
          active.tools.set(update.toolCallId, item);
          this.#emit({ type: 'item.started', turnId, item });
        }
        const native = dshTool(merged);
        if (item.type === 'toolExecution' && native && !fileRow(item)) item = { ...item, toolName: native.toolName, arguments: native.arguments };
        // An update that delivers the input describes the call (Claude Code repeats the Bash description there); its content is not output.
        const terminal = update.status === 'completed' || update.status === 'failed';
        const describing = hasInput(update.rawInput) && !terminal;
        const rawOutput = typeof update.rawOutput === 'string' ? update.rawOutput : typeof record(update.rawOutput).output === 'string' ? record(update.rawOutput).output as string : typeof record(update.rawOutput).aggregatedOutput === 'string' ? record(update.rawOutput).aggregatedOutput as string : undefined;
        const outputText = describing ? '' : item.type === 'commandExecution' && terminal && rawOutput !== undefined ? rawOutput
          : (update.content ?? []).flatMap(part => part.type === 'content' && part.content.type === 'text' ? [part.content.text] : []).join('') || rawOutput || '';
        const images = describing ? [] : toolImages(merged);
        const diffs = (merged.content ?? []).flatMap(part => part.type === 'diff' ? [part] : []);
        if (outputText || images.length) {
          const { text: output, truncated } = truncate(outputText, limitsOf(this.#profile).toolOutputChars);
          if (item.type === 'commandExecution') { item = { ...item, output, outputTruncated: truncated || item.outputTruncated === true }; }
          else {
            // Images come from the whole call; an update without text of its own (a bare completion) keeps the text already shown.
            const kept = outputText ? undefined : item.output;
            item = { ...item, output: { content: [...(kept ? kept.content.filter(part => part.type === 'text') : output ? [{ type: 'text' as const, text: output }] : []), ...images],
              ...(truncated || kept?.truncated ? { truncated: true } : {}) } };
          }
          active.tools.set(update.toolCallId, item);
        }
        const exitCode = exitCodeOf(update.rawOutput);
        if (item.type === 'commandExecution' && exitCode !== undefined) { item = { ...item, exitCode }; active.tools.set(update.toolCallId, item); }
        if (update.status === 'completed' || update.status === 'failed') {
          active.tools.delete(update.toolCallId);
          active.announced.delete(update.toolCallId);
          const outcome: HostItemOutcome = update.status === 'completed' ? { status: 'succeeded' } : { status: 'failed', error: error('nativeFailure', `Tool '${item.type === 'commandExecution' ? item.command : item.toolName}' failed`) };
          const snapshot = { item, outcome };
          active.transcript.items.push(snapshot);
          this.#emit({ type: 'item.completed', turnId, snapshot });
          // Claude Code's Edit/Write row already shows its change; any other call's diffs become edit rows of their own.
          if (!fileRow(item)) {
            diffs.forEach((diff, index) => this.#emitDone(active, diffItem(`${toolCallId}#${index}`, diff), outcome));
          }
        }
        return;
      }
      case 'plan': case 'plan_update': {
        const plan = update.sessionUpdate === 'plan' ? update.entries : update.plan.type === 'items' ? update.plan.entries : update.plan.type === 'markdown' ? update.plan.content : ((update.plan as { uri?: string }).uri ?? '');
        const item: HostItem = Array.isArray(plan) ? { type: 'toolExecution', itemId: newItemId(), toolName: 'todo_write', arguments: jsonOf({ todos: plan }) }
          : { type: 'toolExecution', itemId: newItemId(), toolName: 'Todo', arguments: jsonOf(plan) };
        this.#emit({ type: 'item.started', turnId, item });
        this.#emit({ type: 'item.completed', turnId, snapshot: { item, outcome: { status: 'succeeded' } } });
        return;
      }
      case 'compaction_update': {
        let item = active.compaction.get(update.compactionId);
        if (!item) { item = { type: 'contextCompaction', itemId: newItemId() }; active.compaction.set(update.compactionId, item); this.#emit({ type: 'item.started', turnId, item }); }
        if (update.status !== 'in_progress') {
          active.compaction.delete(update.compactionId);
          this.#emit({ type: 'item.completed', turnId, snapshot: { item, outcome: update.status === 'completed' ? { status: 'succeeded' } : update.status === 'cancelled' ? { status: 'cancelled' } : { status: 'failed', error: error('nativeFailure', update.error ?? 'Context compaction failed', true) } } });
        }
        return;
      }
      default: return;
    }
  }
  #emitDone(active: ActiveTurn, item: HostItem, outcome: HostItemOutcome): void {
    const snapshot = { item, outcome };
    active.transcript.items.push(snapshot);
    this.#emit({ type: 'item.started', turnId: active.hostId, item });
    this.#emit({ type: 'item.completed', turnId: active.hostId, snapshot });
  }
  #completeMessage(active: ActiveTurn, outcome: HostItemOutcome): void {
    const item = active.message;
    if (!item) return;
    active.message = undefined; active.messageId = undefined;
    const snapshot = { item, outcome };
    active.transcript.items.push(snapshot);
    this.#emit({ type: 'item.completed', turnId: active.hostId, snapshot });
  }
  #completeThought(active: ActiveTurn, outcome: HostItemOutcome): void {
    const item = active.thought;
    if (!item) return;
    active.thought = undefined; active.thoughtId = undefined;
    this.#emit({ type: 'item.completed', turnId: active.hostId, snapshot: { item, outcome } });
  }
  #publishUsage(delta: HostUsage, turnId?: HostTurnId): void {
    const next = { ...this.#usage, ...delta };
    if (this.#usage && Object.entries(next).every(([key, value]) => this.#usage![key as keyof HostUsage] === value)) return;
    this.#usage = next;
    this.#emit({ type: 'session.usage.changed', usage: next, ...(turnId ? { observedForTurnId: turnId } : {}) });
  }

  // ── Interactions ──────────────────────────────────────────────────────────────────────────────────────────────────

  #permission(params: acp.RequestPermissionRequest, signal: AbortSignal): Promise<acp.RequestPermissionResponse> {
    const active = this.#active;
    // An approval the agent needs for its own follow-up waits for the turn that shows it instead of being refused unseen.
    if (this.#asksBetweenTurns(params.sessionId)) return this.#inNextTurn(() => this.#permission(params, signal));
    if (!active || signal.aborted || this.#lockedMode || !this.#owns(params.sessionId) || !params.options.length || (this.#profile.kind === 'opencode' && this.#catalogs.currentMode === 'plan')) return Promise.resolve({ outcome: { outcome: 'cancelled' } });
    const meta = record(params._meta);
    const presentation = record(record(record(meta.jetbrains).air).permission ?? meta.permission);
    const command = commandOf(params.toolCall.rawInput);
    const title = text(presentation.title, 4000) ?? text(params.toolCall.title, 4000) ?? command ?? text(params.toolCall.name, 120) ?? 'Approval required';
    const description = [text(presentation.description), command && command !== title ? command : undefined,
      ...(params.toolCall.locations ?? []).map(location => location.path).slice(0, 5)].filter((value): value is string => !!value).join('\n');
    // pi-acp forwards an extension's `ui.select` with every option marked allow_once; the gate extension offers
    // allow first and refuse after, so the Host sees the refusal for what it is.
    // The request names its kind, or the tool call it gates was announced with one.
    const action = params.toolCall.kind ?? active.announced.get(params.toolCall.toolCallId)?.kind;
    const choices = record(params.toolCall.rawInput).method === 'select' && this.#profile.permissionModes
      ? params.options.map((option, index) => ({ ...option, kind: index === 0 ? 'allow_once' as const : 'reject_once' as const })) : params.options;
    const interaction: HostApprovalInteraction = {
      type: 'approval', interactionId: hostInteractionIdSchema.parse(randomUUID()), turnId: active.hostId, title, ...(description ? { description } : {}),
      ...(action ? { action } : {}), subject: { type: 'nativeAction' },
      actions: choices.map(option => ({ id: option.optionId, label: option.name,
        effect: option.kind === 'allow_once' ? 'allowOnce' : option.kind === 'allow_always' ? 'allowAlways' : option.kind === 'reject_once' ? 'denyOnce' : 'denyAlways' })),
    };
    return this.#ask(active, interaction, 'permission', signal, { child: params.sessionId !== this.#sessionId }) as Promise<acp.RequestPermissionResponse>;
  }
  #elicitation(params: acp.CreateElicitationRequest, signal: AbortSignal): Promise<acp.CreateElicitationResponse> {
    const active = this.#active;
    const owner = 'sessionId' in params ? String(params.sessionId) : this.#sessionId, child = owner !== this.#sessionId;
    if (this.#asksBetweenTurns(owner)) return this.#inNextTurn(() => this.#elicitation(params, signal));
    if (!active || signal.aborted || ('sessionId' in params && !this.#owns(String(params.sessionId)))) return Promise.resolve({ action: 'cancel' });
    const title = text(params.message, 200) ?? 'Input required';
    if (params.mode === 'url') {
      const url = 'url' in params ? String(params.url) : '';
      const interaction: HostApprovalInteraction = { type: 'approval', interactionId: hostInteractionIdSchema.parse(randomUUID()), turnId: active.hostId, title, description: url,
        subject: { type: 'nativeAction' }, actions: [{ id: 'accept', label: 'Continue after completing the browser step', effect: 'allowOnce' }, { id: 'decline', label: 'Cancel', effect: 'denyOnce' }] };
      return this.#ask(active, interaction, 'url', signal, { child, ...('elicitationId' in params ? { elicitationId: String(params.elicitationId) } : {}) }) as Promise<acp.CreateElicitationResponse>;
    }
    if (params.mode !== 'form') return Promise.resolve({ action: 'cancel' });
    const form = formOf(params.requestedSchema as acp.ElicitationSchema);
    if (!form) return Promise.resolve({ action: 'cancel' });
    const interaction: HostQuestionInteraction = { type: 'question', interactionId: hostInteractionIdSchema.parse(randomUUID()), turnId: active.hostId, title, questions: form.questions };
    return this.#ask(active, interaction, 'form', signal, { child, form }) as Promise<acp.CreateElicitationResponse>;
  }
  #ask(active: ActiveTurn, interaction: HostInteraction, kind: Pending['kind'], signal: AbortSignal, details: Pick<Pending, 'form' | 'elicitationId' | 'child'>) {
    return new Promise<acp.RequestPermissionResponse | acp.CreateElicitationResponse>(resolve => {
      const pending: Pending = { interaction, kind, ...details, settle: response => {
        if (!active.interactions.delete(interaction.interactionId)) return;
        signal.removeEventListener('abort', onAbort);
        resolve(response);
        // After the caller reported the interaction closed.
        queueMicrotask(() => this.#finishHeld(active));
      } };
      const onAbort = () => { this.#emit({ type: 'interaction.closed', interactionId: interaction.interactionId, turnId: active.hostId, reason: 'cancelled' }); pending.settle(kind === 'permission' ? { outcome: { outcome: 'cancelled' } } : { action: 'cancel' }); };
      signal.addEventListener('abort', onAbort, { once: true });
      // Text streamed before the agent asks belongs ahead of the question in the conversation.
      this.#completeMessage(active, { status: 'succeeded' });
      this.#completeThought(active, { status: 'succeeded' });
      active.interactions.set(interaction.interactionId, pending);
      this.#channel.emit({ kind: 'interaction', interaction });
    });
  }
  #elicitationComplete(params: acp.CompleteElicitationNotification): void {
    const active = this.#active;
    if (!active) return;
    for (const pending of active.interactions.values()) if (pending.elicitationId && pending.elicitationId === String(record(params as unknown).elicitationId)) {
      this.#emit({ type: 'interaction.closed', interactionId: pending.interaction.interactionId, turnId: active.hostId, reason: 'superseded' });
      pending.settle({ action: 'accept' });
    }
  }
  async #respond(command: InteractionRespondCommand): Promise<HarnessResult<{ accepted: true }>> {
    const active = this.#active, pending = active?.interactions.get(command.interactionId);
    if (!active || !pending) return failed('invalidState', 'Interaction is no longer pending');
    const invalid = validateHostInteractionResponse(pending.interaction, command.response);
    if (invalid) return { ok: false, error: invalid };
    let response: acp.RequestPermissionResponse | acp.CreateElicitationResponse;
    if (command.response.type === 'approval') {
      response = pending.kind === 'permission' ? { outcome: { outcome: 'selected', optionId: command.response.actionId } }
        : command.response.actionId === 'accept' ? { action: 'accept' } : { action: 'decline' };
    } else if (command.response.cancelled || !pending.form) response = { action: 'cancel' };
    else {
      try { response = { action: 'accept', content: formContent(pending.form, command.response.answers) }; }
      catch (cause) { return failed('invalidRequest', cause instanceof Error ? cause.message : 'Invalid answer'); }
    }
    pending.settle(response);
    this.#emit({ type: 'interaction.closed', interactionId: command.interactionId, turnId: active.hostId, reason: 'responded' });
    return { ok: true, value: { accepted: true } };
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────────────────────────────────────────────

  #flushTaskEnds(): void {
    for (const id of this.#taskEnds) {
      this.#emit({ type: 'session.task.changed', task: this.#taskDetails.get(id)! });
    }
    this.#taskEnds.clear();
  }
  #closedClaudeQuery(failure: HarnessError): boolean {
    // Old live connections may reject the next prompt without the AIR failure that originally closed the Query.
    if ((this.#profile.kind ?? this.harnessId) !== 'claude-code' || !/The Claude Agent (?:session has ended|process exited unexpectedly)\. Please start a new session\.$/.test(failure.message)) return false;
    this.#faulted(failure);
    return true;
  }
  #faulted(cause: HarnessError): void {
    if (this.#fault || this.#closing) return;
    this.#fault = { ...cause, code: 'processExited', retryable: true };
    if (this.#active) this.#finish(this.#active, { status: 'failed', error: this.#fault });
    this.#subagents.settle('failed');
    this.#backgroundAgents.clear();
    this.#emit({ type: 'session.faulted', error: this.#fault });
    this.#flushTaskEnds();
    this.#channel.end();
    void this.#process.close().catch(() => {});
    this.#onClosed();
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      try {
        const active = this.#active;
        if (active && !this.#fault) {
          active.cancelled = true;
          await this.#process.agent.notify('session/cancel', { sessionId: this.#sessionId }).catch(() => {});
          await Promise.race([active.done.promise, new Promise(resolve => setTimeout(resolve, CLOSE_TIMEOUT_MS).unref())]);
          if (this.#active === active) this.#finish(active, { status: 'cancelled', reason: 'Session closed' });
        }
        if (!this.#fault) await request(this.#process, 'session/close', { sessionId: this.#sessionId }, 2_000).catch(() => {});
      } finally {
        await this.#process.close();
        this.#flushTaskEnds();
        this.#channel.end();
        this.#onClosed();
      }
    })();
  }
  #emit(event: HostEvent): void { this.#channel.emit({ kind: 'event', event: structuredClone(event) }); }
}

function blocksOf(input: HostInput[], joinText = false): acp.ContentBlock[] {
  const blocks = input.map(part => part.type === 'text' ? { type: 'text' as const, text: part.text } : { type: 'image' as const, mimeType: part.mimeType, data: part.base64Data });
  if (!joinText) return blocks;
  // OpenCode and WorkBuddy put newlines between text blocks on disk; keep the replay key equal to DSH's direct concatenation.
  const text = blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
  return [...(text ? [{ type: 'text' as const, text }] : []), ...blocks.filter(block => block.type === 'image')];
}
function skillsOf(profile: AcpProfile, commands: acp.AvailableCommand[]): HarnessSkill[] {
  return commands.flatMap(command => {
    const name = profile.skillName ? profile.skillName(command) : command.name;
    return name ? [{ name, description: [command.description, command.input?.hint ? `<${command.input.hint}>` : ''].filter(Boolean).join(' '), modelInvocable: true }] : [];
  });
}
function sessionFailure(meta: unknown): { title: string; details?: string; severity: string; connectionLost: boolean } | undefined {
  const failure = record(record(record(record(meta).jetbrains).air).sessionFailure);
  const title = text(failure.title, 1000);
  return title ? { title, severity: String(failure.severity), connectionLost: failure.category === 'connection' && Array.isArray(failure.actions) && failure.actions.includes('new_session'),
    ...(text(failure.details, 4000) ? { details: text(failure.details, 4000)! } : {}) } : undefined;
}

// ── Adapter ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface AcpAdapterOptions { profile: AcpProfile; environment: NodeJS.ProcessEnv }

/** Sessions, catalogs and skills of one ACP agent program; every operation runs in its own agent process. */
export class AcpAdapter implements HarnessAdapter {
  readonly harnessId: HarnessId;
  readonly #options: AcpAdapterOptions;
  readonly #sessions = new Set<AcpSession>();
  readonly #pending = new Set<Promise<unknown>>();
  #closing: Promise<void> | null = null;
  constructor(options: AcpAdapterOptions) { this.#options = options; this.harnessId = harnessIdSchema.parse(options.profile.harnessId); }

  isInstalled(): boolean { return this.#options.profile.isInstalled?.() ?? true; }

  /** A throwaway session reports the agent's catalogs; it is closed before it ever prompts, so nothing persists. */
  inspect(input: { cwd?: string } = {}): Promise<HarnessInspection> {
    return this.#track(async () => {
      const startedAt = Date.now();
      try {
        return await this.#probe(input.cwd ?? process.cwd(), async (process_, opened, _commands, fallback): Promise<HarnessInspection> => {
          const isAntigravity = (this.#options.profile.kind ?? this.#options.profile.harnessId) === 'antigravity';
          const rawCatalogs = catalogsOf(opened, await this.#options.profile.modelCatalog?.(), undefined, isAntigravity, this.#options.profile.externalModelPrefix, process_.nativeModels);
          const catalogs = isAntigravity ? withAntigravityPermission(rawCatalogs) : rawCatalogs;
          if (fallback && this.#options.profile.kind === 'workbuddy') delete catalogs.catalog.defaultModel;
          return { status: 'ready', catalog: catalogs.catalog, ...(catalogs.permissionModes ? { permissionModes: catalogs.permissionModes } : {}),
            capabilities: capabilitiesOf(process_.initialized.agentCapabilities, catalogs, this.#options.profile) };
        });
      } catch (cause) {
        const failure = toError(cause, 'Harness could not start', this.#options.profile.kind === 'workbuddy');
        return { status: failure.code === 'notInstalled' ? 'notInstalled' : failure.code === 'authenticationRequired' ? 'unavailable' : 'error', error: { ...failure, durationMs: Date.now() - startedAt } };
      }
    });
  }
  /** Agents publish the command list in waves (Claude Code adds project skills after discovery); the last quiet wave wins. */
  listSkills({ cwd }: { cwd: string }): Promise<HarnessSkill[]> {
    return this.#track(() => this.#probe(cwd, async (_process, _opened, commands) => {
      let latest = await waitFor(() => commands.value, 5_000);
      for (let quiet = 0; latest && quiet < 3; quiet++) {
        await new Promise(resolve => setTimeout(resolve, 500));
        if (commands.value !== latest) { latest = commands.value; quiet = -1; }
      }
      return skillsOf(this.#options.profile, latest ?? []);
    }));
  }
  listPlugins({ cwd }: { cwd: string }): Promise<HarnessPlugin[]> {
    if (this.#closing || !this.#options.profile.listPlugins) return Promise.resolve([]);
    return this.#track(() => this.#options.profile.listPlugins!(cwd));
  }
  inspectAccount(): Promise<HarnessAccountSnapshot | Quota | null> {
    if (this.#closing || !this.#options.profile.inspectAccount) return Promise.resolve(null);
    return this.#track(() => this.#options.profile.inspectAccount!().catch(() => null));
  }
  #login?: Promise<void>;
  #loginProcess?: AcpProcess;
  loginWorkbuddy(): Promise<void> {
    const { profile, environment } = this.#options;
    if (this.#closing || profile.kind !== 'workbuddy') return Promise.reject(new Error('无法启动 WorkBuddy 登录'));
    return this.#login ??= this.#track(async () => {
      const cwd = homedir();
      const agent = this.#loginProcess = await AcpProcess.connect(profile, environment, cwd, IDLE_HANDLERS);
      try {
        if (this.#closing || !agent.initialized.authMethods?.some(method => method.id === 'external')) throw new Error('当前 WorkBuddy 不支持独立登录');
        await request(agent, 'authenticate', { methodId: 'external' }, 180_000)
          .catch(() => { throw new Error('WorkBuddy 授权未完成，请重试并在浏览器中确认。'); });
      } finally {
        this.#loginProcess = undefined;
        await agent.close();
      }
      // A successful callback alone does not prove that the next CLI can restore the login.
      await this.#probeModel(cwd, async () => {}).catch(() => { throw new Error('WorkBuddy 新进程无法恢复登录，请重试。'); });
    }).finally(() => { this.#login = undefined; });
  }
  async open(input: OpenSessionInput): Promise<HarnessResult<HarnessSession>> {
    if (this.#closing) return failed('invalidState', 'Harness adapter is closing');
    if (input.kind === 'resume' && (!nativeSessionRefSchema.safeParse(input.nativeRef).success || input.nativeRef.harnessId !== this.harnessId)) return failed('invalidRequest', 'Native session belongs to another Harness');
    const openWith = (input: OpenSessionInput) => this.#track(() => AcpSession.open({ profile: this.#options.profile, environment: { ...this.#options.environment, ...input.environment }, input, onClosed: () => this.#sessions.delete(session) }));
    let session: AcpSession;
    try {
      try { session = await openWith(input); }
      catch (cause) {
        // Like the probe: a CLI with no login of its own still runs on the first DSH model its catalog offers, which the
        // menu already shows as the default; the Host then records that model on the binding.
        if (this.#options.profile.kind === 'workbuddy' || toError(cause, '').code !== 'authenticationRequired' || input.model) throw cause;
        const fallback = (await this.#options.profile.modelCatalog?.())?.models[0];
        if (!fallback) throw cause;
        const { thinkingOptionId, ...rest } = input;
        session = await openWith({ ...rest, model: fallback.ref, ...(thinkingOptionId && fallback.supportedThinkingOptionIds?.includes(thinkingOptionId) ? { thinkingOptionId } : {}) });
      }
      if (this.#closing) { await session.close(); return failed('invalidState', 'Harness adapter is closing'); }
      this.#sessions.add(session);
      return { ok: true, value: session };
    } catch (cause) { return { ok: false, error: toError(cause, 'Harness session could not open', this.#options.profile.kind === 'workbuddy' && !input.model?.id.startsWith('dsh~')) }; }
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      await this.#loginProcess?.close();
      await Promise.allSettled([...this.#pending]);
      const results = await Promise.allSettled([...this.#sessions].map(session => session.close()));
      this.#sessions.clear();
      await this.#options.profile.close?.();
      const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (failures.length) throw new AggregateError(failures, 'Harness session cleanup failed');
    })();
  }
  async #probe<T>(cwd: string, work: (process_: AcpProcess, opened: acp.NewSessionResponse, commands: { value?: acp.AvailableCommand[] }, fallback?: boolean) => Promise<T>): Promise<T> {
    try { return await this.#probeModel(cwd, work); }
    catch (cause) {
      if (toError(cause, '').code !== 'authenticationRequired') throw cause;
      const model = (await this.#options.profile.modelCatalog?.())?.models[0]?.ref;
      if (!model) throw cause;
      return this.#probeModel(cwd, work, model);
    }
  }
  async #probeModel<T>(cwd: string, work: (process_: AcpProcess, opened: acp.NewSessionResponse, commands: { value?: acp.AvailableCommand[] }, fallback?: boolean) => Promise<T>, model?: HarnessModelRef): Promise<T> {
    if (this.#closing) throw error('invalidState', 'Harness adapter is closing');
    const models = pendingModels(this.#options.profile);
    const commands: { value?: acp.AvailableCommand[] } = {};
    const modelEnvironment = await this.#options.profile.modelEnvironment?.(model, undefined, cwd);
    const process_ = await AcpProcess.connect(this.#options.profile, { ...this.#options.environment, ...modelEnvironment, DSH_PERMISSION_MODE: undefined }, cwd, { ...IDLE_HANDLERS,
      update: notification => { models.observe(notification); if (notification.update.sessionUpdate === 'available_commands_update') commands.value = notification.update.availableCommands; } });
    try {
      const meta = this.#options.profile.sessionMeta?.('create', undefined, undefined, modelEnvironment);
      const opened = withPermissionModes(this.#options.profile, await request<acp.NewSessionResponse>(process_, 'session/new', { cwd, mcpServers: [], ...(meta ? { _meta: meta } : {}) }));
      if (commands.value === undefined && Array.isArray(record(opened).availableCommands)) commands.value = record(opened).availableCommands as acp.AvailableCommand[];
      try { await models.apply(opened, opened.sessionId); return await work(process_, opened, commands, !!model); }
      finally { await request(process_, this.#options.profile.deletesProbes ? 'session/delete' : 'session/close', { sessionId: opened.sessionId }, 2_000).catch(() => {}); }
    } finally { await process_.close(); }
  }
  async #track<T>(work: () => Promise<T>): Promise<T> {
    const promise = work();
    this.#pending.add(promise);
    try { return await promise; } finally { this.#pending.delete(promise); }
  }
}
