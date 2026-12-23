/**
 * The Host ⇄ Harness contract this plugin runs on: DshRunner and HarnessService consume it, the Codex and Claude Code
 * adapters implement it. Shapes follow the codexhost adapter contract the plugin started from, trimmed to what is used here.
 */
import { z } from 'zod';
import type { Quota } from './native-quota.js';

const opaqueId = z.string().refine(value => value.trim().length > 0, 'Identifier must not be empty or whitespace');
export const harnessIdSchema = opaqueId.brand<'HarnessId'>();
export const hostTurnIdSchema = opaqueId.brand<'HostTurnId'>();
export const hostItemIdSchema = opaqueId.brand<'HostItemId'>();
export const hostInteractionIdSchema = opaqueId.brand<'HostInteractionId'>();
export type HarnessId = z.infer<typeof harnessIdSchema>;
export type HostTurnId = z.infer<typeof hostTurnIdSchema>;
export type HostItemId = z.infer<typeof hostItemIdSchema>;
export type HostInteractionId = z.infer<typeof hostInteractionIdSchema>;

const transportSafe = (label: string, max: number) => opaqueId.max(max).regex(/^[A-Za-z0-9._~-]+$/u, `${label} must use transport-safe characters`);
export const harnessModelRefSchema = z.object({ id: transportSafe('Model Ref', 512).brand<'HarnessModelRefId'>() }).strict();
export const harnessThinkingOptionIdSchema = transportSafe('Thinking option ID', 128).brand<'HarnessThinkingOptionId'>();
export const harnessPermissionModeIdSchema = transportSafe('Permission Mode ID', 128).brand<'HarnessPermissionModeId'>();
export type HarnessModelRef = z.infer<typeof harnessModelRefSchema>;
export type HarnessThinkingOptionId = z.infer<typeof harnessThinkingOptionIdSchema>;
export type HarnessPermissionModeId = z.infer<typeof harnessPermissionModeIdSchema>;

export const BUILTIN_EXTERNAL_HARNESSES = ['codex', 'claude-code', 'antigravity', 'pi', 'opencode', 'workbuddy', 'devin'] as const;
export type BuiltinExternalHarness = (typeof BUILTIN_EXTERNAL_HARNESSES)[number];
/** Harnesses whose tools run without approval: a session runs only once full access is chosen, a discussion read-only. */
export const isFullAccessOnly = (_kind: string | undefined): _kind is never => false;
export type CustomHarnessKind = 'codex' | 'claude-code';
export const CUSTOM_HARNESS_ID_PATTERN = /^(?!dsh$|last$|harness$|codex$|claude-code$|antigravity$|pi$|opencode$|workbuddy$|devin$)[a-z0-9][a-z0-9_-]{0,63}$/;
export const EXTERNAL_HARNESS_ID_PATTERN = /^(?!dsh$|last$|harness$)[a-z0-9][a-z0-9_-]{0,63}$/;
export const HARNESS_SELECTION_PATTERN = /^(?!last$|harness$)[a-z0-9][a-z0-9_-]{0,63}$/;
export interface HarnessMeta {
  id: string;
  label: string;
  kind: 'dsh' | BuiltinExternalHarness;
  /** A custom Harness's YAML name, under the page-edited `label`. */
  custom?: { label: string };
}

export const supportsModelConfig = (harness: string, model: string | undefined, configId: string, kind?: string): boolean => {
  if (!model?.startsWith('dsh~')) return true;
  const resolved = kind ?? harness;
  if (resolved === 'claude-code') return !['fast', 'ultracode'].includes(configId);
  if (resolved === 'codex') return configId !== 'fast-mode';
  return true;
};

export type JsonValue = z.infer<ReturnType<typeof z.json>>;
export const creditQuotaSchema = z.object({
  kind: z.literal('credits'), source: z.literal('workbuddy'), plan: z.string().nullable(), resetsAt: z.string().nullable(),
  remaining: z.number().nonnegative().nullable(), total: z.number().nonnegative().nullable(), used: z.number().nonnegative(),
});
export const modelStatusSchema = z.object({ status: z.enum(['green', 'yellow', 'red', 'gray']), updatedAt: z.string().optional() });
export type ModelStatus = z.infer<typeof modelStatusSchema>;
export const nativeSessionRefSchema = z.strictObject({
  harnessId: harnessIdSchema, nativeSessionId: opaqueId, locator: z.json().optional(), formatVersion: z.literal(1),
});
export type NativeSessionRef = z.infer<typeof nativeSessionRefSchema>;
export interface NativeTurnRef { harnessId: HarnessId; nativeSessionId: string; nativeTurnKey: string; formatVersion: 1 }

export interface HarnessThinkingOption { id: HarnessThinkingOptionId; label: string }
export interface HarnessModel { billingLabel?: string; ref: HarnessModelRef; label: string; resolvedModelLabel?: string; supportedThinkingOptionIds?: HarnessThinkingOptionId[]; defaultThinkingOptionId?: HarnessThinkingOptionId }
export type HarnessConfigValue = string | boolean;
export interface HarnessConfigOption {
  id: string; label: string; description?: string; currentValue: HarnessConfigValue;
  choices?: Array<{ value: string; label: string; description?: string }>;
}
export interface HarnessModelCatalog {
  models: HarnessModel[]; defaultModel?: HarnessModelRef; thinkingOptions: HarnessThinkingOption[]; defaultThinkingOptionId?: HarnessThinkingOptionId;
  configOptions?: HarnessConfigOption[];
}
export interface HarnessPermissionMode { id: HarnessPermissionModeId; label: string; description?: string; dangerous?: boolean }
export interface HarnessPermissionModeCatalog { modes: HarnessPermissionMode[]; defaultModeId: HarnessPermissionModeId }
export interface HarnessSessionCapabilities {
  configuration: { selectModel: boolean; selectThinkingOption: boolean; selectPermissionMode: boolean; permissionModeScope: 'live' | 'atCreate' };
  history: { fork: boolean; forkAcrossCwd: boolean; rollbackLastTurn: boolean };
}
export type HarnessInspection =
  | { status: 'ready'; catalog: HarnessModelCatalog; permissionModes?: HarnessPermissionModeCatalog; capabilities: HarnessSessionCapabilities }
  | { status: 'notInstalled' | 'unavailable' | 'error'; error: HarnessError };

/** Read-only quota of the Harness's current native authentication. */
export interface HarnessAccountSnapshot {
  email?: string; plan?: string;
  credits: {
    label?: string; usedPercent: number; resetsAt?: string;
    periodType: 'weekly' | 'monthly' | 'five_hour' | 'seven_day' | 'unknown';
    productUsage?: Array<{ product: string; usagePercent: number; resetsAt?: string }>;
  };
}

export type HarnessErrorCode = 'notInstalled' | 'unavailable' | 'authenticationRequired' | 'sessionNotFound' | 'sessionBusy'
  | 'unsupported' | 'invalidRequest' | 'invalidState' | 'protocolError' | 'processExited' | 'nativeFailure' | 'internalError';
export interface HarnessError { code: HarnessErrorCode; message: string; retryable: boolean; stage?: string; durationMs?: number; stderrTail?: string }
export type HarnessResult<T> = { ok: true; value: T } | { ok: false; error: HarnessError };

/**
 * Cumulative counters are whatever scope the Harness counts in (Codex: the native thread; Claude Code: the native process).
 * `inputTokens` includes cached input; context fields travel together.
 */
export interface HostUsage {
  inputTokens?: number; cachedInputTokens?: number; cacheWriteInputTokens?: number; outputTokens?: number; totalTokens?: number;
  contextWindowTokens?: number; contextUsedTokens?: number;
}

/** Tools and instructions supplied by the plugin that owns an automated session; never persisted with credentials. */
export interface ManagedSessionContext {
  instructions: string;
  environment?: Record<string, string | undefined>;
  mcpServers: Array<{ type: 'http'; name: string; url: string; headers: Array<{ name: string; value: string }> }>;
}
export interface ManagedSession {
  owner: string;
  context: () => Promise<ManagedSessionContext>;
}

interface SessionHints {
  discussion?: true;
  cwd: string; environment?: Record<string, string | undefined>;
  /** Absolute directories beside `cwd` the session may work in (ACP `additionalDirectories`). */
  additionalDirectories?: string[];
  model?: HarnessModelRef; thinkingOptionId?: HarnessThinkingOptionId; permissionModeId?: HarnessPermissionModeId;
  configValues?: Record<string, HarnessConfigValue>;
  /** The last usage the Host persisted for this session; each adapter decides what of it still holds after reopening. */
  usage?: HostUsage;
  /** Host capability text for the model: the agent's own instruction channel when it has one, otherwise the end of every prompt. */
  instructions?: string;
  mcpServers?: ManagedSessionContext['mcpServers'];
}
export type OpenSessionInput = (SessionHints & { kind: 'create' }) | (SessionHints & { kind: 'resume'; nativeRef: NativeSessionRef });

export interface HarnessAuthStatus { kind: string; label: string; detail?: string; account?: { email?: string; plan?: string; organization?: string } }
export interface HarnessSessionState {
  authStatus?: HarnessAuthStatus;
  nativeRef?: NativeSessionRef; effectiveModel?: HarnessModelRef; resolvedModelLabel?: string;
  effectiveThinkingOptionId?: HarnessThinkingOptionId; availableThinkingOptions?: HarnessThinkingOption[];
  effectivePermissionModeId?: HarnessPermissionModeId;
  configValues?: Record<string, HarnessConfigValue>;
}

export interface HostTextInput { type: 'text'; text: string }
export type HostInput = HostTextInput | { type: 'image'; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; base64Data: string };
/** `continuation` sends nothing: the turn shows what the agent wrote on its own since the last turn (see `session.continued`) and ends with that cycle. */
export interface TurnStartCommand { type: 'turn.start'; turnId: HostTurnId; input: HostInput[]; continuation?: true }
export interface TurnCancelCommand { type: 'turn.cancel'; turnId: HostTurnId }
export interface ModelSelectCommand { type: 'model.select'; model: HarnessModelRef }
export interface ThinkingSelectCommand { type: 'thinking.select'; thinkingOptionId: HarnessThinkingOptionId }
export interface PermissionModeSelectCommand { type: 'permissionMode.select'; permissionModeId: HarnessPermissionModeId }
export interface ConfigSelectCommand { type: 'config.select'; configId: string; value: HarnessConfigValue }

export interface HostChoiceQuestion {
  id: string; type: 'choice'; prompt: string; options: Array<{ value: string; label: string; description?: string }>;
  multiple: boolean; allowOther: boolean; optional: boolean; secret?: boolean;
}
export interface HostTextQuestion { id: string; type: 'text'; prompt: string; multiline: boolean; secret: boolean; optional: boolean; placeholder?: string; prefill?: string }
export type HostQuestion = HostChoiceQuestion | HostTextQuestion;
export interface HostQuestionInteraction {
  type: 'question'; interactionId: HostInteractionId; turnId: HostTurnId; itemId?: HostItemId; title?: string; questions: HostQuestion[]; expiresAt?: string;
}
export type HostApprovalEffect = 'allowOnce' | 'allowForSession' | 'allowAlways' | 'denyOnce' | 'denyAlways';
export interface HostApprovalAction { id: string; label: string; effect: HostApprovalEffect }
export interface HostApprovalInteraction {
  type: 'approval'; interactionId: HostInteractionId; turnId: HostTurnId; title: string; description?: string;
  /** What the Harness wants to do, as an ACP tool kind (`read`, `edit`, `execute`…), when it says. */
  action?: string;
  subject: { type: 'nativeAction' }; actions: HostApprovalAction[]; expiresAt?: string;
}
export type HostInteraction = HostQuestionInteraction | HostApprovalInteraction;
export interface HostQuestionResponse { type: 'question'; answers: Record<string, string[]>; cancelled?: boolean }
export interface HostApprovalResponse { type: 'approval'; actionId: string }
export type HostInteractionResponse = HostQuestionResponse | HostApprovalResponse;
export interface InteractionRespondCommand { type: 'interaction.respond'; interactionId: HostInteractionId; response: HostInteractionResponse }
export type HostCommand = TurnStartCommand | TurnCancelCommand | InteractionRespondCommand | ModelSelectCommand | ThinkingSelectCommand | PermissionModeSelectCommand | ConfigSelectCommand;
export interface TurnStartAccepted { turnId: HostTurnId }
export interface TurnCancelAccepted { cancellationRequested: true }
export interface InteractionRespondAccepted { accepted: true }
export interface ModelSelectCompleted { completed: true }
export interface ThinkingSelectCompleted { completed: true }
export interface PermissionModeSelectCompleted { completed: true }
export interface ConfigSelectCompleted { completed: true }

export interface HostToolOutput { content: Array<{ type: 'text'; text: string } | { type: 'image'; mimeType: string; base64Data: string } | { type: 'imageFile'; path: string }>; truncated?: boolean }
export interface HostFileChange { path: string; kind: 'add' | 'update' | 'delete'; unifiedDiff: string }
export type HostSubagentStatus = 'pending' | 'running' | 'completed' | 'failed' | 'interrupted';
export interface HostSubagentState {
  subagentId: string; nativeSubagentId?: string; description: string; role?: string; model?: string; reasoningEffort?: string;
  background: boolean; status: HostSubagentStatus; resultSummary?: string;
}
/**
 * A Harness-internal subagent as the sidebar shows it; `parentId` names the subagent that spawned it.
 * ISO stamps time a running subagent and show how long a silent one has been quiet, so a reclaimed-process
 * snapshot keeps the reading it was taken with. `updatedAt` follows the last activity while it runs and then
 * freezes at `finishedAt`: the two are equal once it has settled.
 */
export interface HarnessSubagent {
  id: string; parentId: string | null; name: string; task: string | null;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  startedAt: string; updatedAt: string; finishedAt: string | null;
  entries: HarnessSubagentEntry[];
}
export type HarnessSubagentEntry =
  | { kind: 'message' | 'thought'; text: string }
  | { kind: 'tool'; title: string; status: 'running' | 'completed' | 'failed'; output: string | null };
/** Native background work, correlated with its originating tool call when the agent supplies one. */
export interface HarnessBackgroundTask {
  id: string; sessionId: string; name: string; status: 'running' | 'paused' | 'completed' | 'failed' | 'stopped';
  command?: string; toolCallId?: string; output?: string; outputFilePath?: string; exitCode?: number; summary?: string;
}
export type HostItem =
  | { type: 'agentMessage'; itemId: HostItemId; text: string }
  | { type: 'reasoning'; itemId: HostItemId; text: string }
  | { type: 'contextCompaction'; itemId: HostItemId }
  | { type: 'notice'; itemId: HostItemId; severity: 'info' | 'warning' | 'error'; title: string; text: string }
  | { type: 'commandExecution'; itemId: HostItemId; command: string; description?: string; cwd?: string; output?: string; outputTruncated?: boolean; exitCode?: number | null; durationMs?: number }
  | { type: 'toolExecution'; itemId: HostItemId; toolName: string; namespace?: string; arguments: JsonValue; output?: HostToolOutput; durationMs?: number }
  | { type: 'fileChange'; itemId: HostItemId; changes: HostFileChange[] }
  | { type: 'subagentDelegation'; itemId: HostItemId; operation: 'spawn' | 'send'; prompt?: string; subagents: HostSubagentState[] };
export type HostItemOf<T extends HostItem['type']> = Extract<HostItem, { type: T }>;
export type HostItemUpdate =
  | { type: 'text.append'; text: string } | { type: 'text.replace'; text: string } | { type: 'output.append'; text: string } | { type: 'output.replace'; output: HostToolOutput }
  | { type: 'fileChanges.replace'; changes: HostFileChange[] } | { type: 'subagents.replace'; subagents: HostSubagentState[] };
export type HostItemOutcome = { status: 'succeeded' } | { status: 'failed'; error: HarnessError } | { status: 'cancelled'; reason?: string };
export interface HostItemSnapshot { item: HostItem; outcome: HostItemOutcome }
export type TurnOutcome = HostItemOutcome;
export interface HostTurnSnapshot {
  nativeTurnRef: NativeTurnRef; input: HostTextInput[]; items: HostItemSnapshot[];
  outcome: HostItemOutcome | { status: 'unknown'; reason: string };
}

export type HostEvent =
  | { type: 'session.task.changed'; task: HarnessBackgroundTask }
  | { type: 'session.state.changed'; state: HarnessSessionState }
  | { type: 'session.usage.changed'; usage: HostUsage | null; observedForTurnId?: HostTurnId }
  | { type: 'session.faulted'; error: HarnessError }
  | { type: 'session.auth.changed'; authStatus: HarnessAuthStatus }
  | { type: 'session.account.changed'; account: HarnessAccountSnapshot }
  | { type: 'session.notice'; notice: HostItemOf<'notice'> }
  /**
   * The agent started writing between turns (a finished background task woke it), or (`request`) a background subagent asks
   * the user something; a `continuation` turn takes that over.
   */
  | { type: 'session.continued'; reason?: 'request' }
  | { type: 'turn.started'; turnId: HostTurnId; nativeTurnRef?: NativeTurnRef }
  | { type: 'turn.completed'; turnId: HostTurnId; nativeTurnRef?: NativeTurnRef; outcome: TurnOutcome }
  | { type: 'item.started'; turnId: HostTurnId; item: HostItem }
  | { type: 'item.updated'; turnId: HostTurnId; itemId: HostItemId; update: HostItemUpdate }
  | { type: 'item.completed'; turnId: HostTurnId; snapshot: HostItemSnapshot }
  | { type: 'interaction.closed'; interactionId: HostInteractionId; turnId: HostTurnId; reason: 'responded' | 'cancelled' | 'expired' | 'superseded' };
export type HarnessOutput = { kind: 'event'; event: HostEvent } | { kind: 'interaction'; interaction: HostInteraction };

export interface HarnessSession {
  readonly harnessId: HarnessId;
  readonly capabilities: HarnessSessionCapabilities;
  readonly initialState: HarnessSessionState;
  /** Usage that already holds when the session opens: the baseline the Host subtracts per-turn deltas from. */
  readonly initialUsage: HostUsage | null;
  readonly outputs: AsyncIterable<HarnessOutput>;
  fork?(throughTurn?: string | null): Promise<HarnessResult<NativeSessionRef | undefined>>;
  steer?(input: HostInput[]): Promise<HarnessResult<{ accepted: true }>>;
  refreshUsage?(): Promise<void>;
  /** The agent's current slash-menu entries when it publishes them per session. */
  listSkills?(): Promise<HarnessSkill[]>;
  /** The current directory pushed by this session, without opening a probe process. */
  inspect?(): Extract<HarnessInspection, { status: 'ready' }>;
  readSnapshot?(): Promise<HarnessResult<{ turns: HostTurnSnapshot[]; state: HarnessSessionState }>>;
  /** Subagents the Harness ran in this session (live and replayed), oldest first, with what each one said and did. */
  subagents?(): HarnessSubagent[];
  /** Whether work outlives the turn — a backgrounded shell, or the agent's own follow-up to one; closing the process would kill it. */
  hasBackgroundTasks?(): boolean;
  /** Whether a background task or detached continuation is actively running right now (excludes post-finish wake grace). */
  hasRunningBackgroundTasks?(): boolean;
  stopBackgroundTask?(id: string): Promise<HarnessResult<{ stopped: boolean }>>;
  execute(command: TurnStartCommand): Promise<HarnessResult<TurnStartAccepted>>;
  execute(command: TurnCancelCommand): Promise<HarnessResult<TurnCancelAccepted>>;
  execute(command: InteractionRespondCommand): Promise<HarnessResult<InteractionRespondAccepted>>;
  execute(command: ModelSelectCommand): Promise<HarnessResult<ModelSelectCompleted>>;
  execute(command: ThinkingSelectCommand): Promise<HarnessResult<ThinkingSelectCompleted>>;
  execute(command: PermissionModeSelectCommand): Promise<HarnessResult<PermissionModeSelectCompleted>>;
  execute(command: ConfigSelectCommand): Promise<HarnessResult<ConfigSelectCompleted>>;
  close(): Promise<void>;
}
export interface HarnessSkill { name: string; description: string; path?: string; modelInvocable: boolean }
/** An installed, enabled plugin the Harness injects when the prompt mentions it; `mention` is that exact prompt text. */
export interface HarnessPlugin { name: string; displayName: string; description: string | null; mention: string }
export interface HarnessAdapter {
  readonly harnessId: HarnessId;
  /** Lightweight local executable check (no subprocess); omitted adapters are treated as installed. */
  isInstalled?(): boolean;
  inspect(input?: { cwd?: string; refresh?: boolean }): Promise<HarnessInspection>;
  listSkills(input: { cwd: string }): Promise<HarnessSkill[]>;
  listPlugins?(input: { cwd: string }): Promise<HarnessPlugin[]>;
  /** Fresh, bounded quota read for the current native authentication: plan windows as a snapshot, or a balance view; null when unavailable. */
  inspectAccount?(): Promise<HarnessAccountSnapshot | Quota | null>;
  loginWorkbuddy?(): Promise<void>;
  open(input: OpenSessionInput): Promise<HarnessResult<HarnessSession>>;
  close(): Promise<void>;
}

/** Single-consumer async queue of adapter outputs. */
export class HarnessOutputChannel<T> {
  readonly outputs: AsyncIterable<T>;
  #consumed = false;
  #ended = false;
  readonly #pending: Array<(result: IteratorResult<T>) => void> = [];
  readonly #values: T[] = [];
  constructor() {
    this.outputs = { [Symbol.asyncIterator]: () => {
      if (this.#consumed) throw new Error('Harness outputs allow only one consumer');
      this.#consumed = true;
      return { next: () => this.#next() };
    } };
  }
  emit(value: T): boolean {
    if (this.#ended) return false;
    const resolve = this.#pending.shift();
    if (resolve) resolve({ done: false, value }); else this.#values.push(value);
    return true;
  }
  end(): void {
    if (this.#ended) return;
    this.#ended = true;
    if (!this.#values.length) for (const resolve of this.#pending.splice(0)) resolve({ done: true, value: undefined });
  }
  #next(): Promise<IteratorResult<T>> {
    if (this.#values.length) return Promise.resolve({ done: false, value: this.#values.shift()! });
    if (this.#ended) return Promise.resolve({ done: true, value: undefined });
    return new Promise(resolve => this.#pending.push(resolve));
  }
}

const invalidRequest = (message: string): HarnessError => ({ code: 'invalidRequest', message, retryable: false });
/** Returns the reason a response does not answer the pending interaction, or null when it does. */
export function validateHostInteractionResponse(interaction: HostInteraction | undefined, response: HostInteractionResponse): HarnessError | null {
  if (!interaction) return { code: 'invalidState', message: 'Interaction Response must reference a pending Interaction', retryable: false };
  if (interaction.type !== response.type) return invalidRequest('Interaction Response type does not match the pending Interaction');
  if (response.type === 'approval') {
    return (interaction as HostApprovalInteraction).actions.some(action => action.id === response.actionId) ? null : invalidRequest('Approval Response contains an undeclared action ID');
  }
  const { questions } = interaction as HostQuestionInteraction;
  if (response.cancelled) return Object.keys(response.answers).length ? invalidRequest('Cancelled Question Response must not contain answers') : null;
  if (Object.keys(response.answers).some(id => !questions.some(question => question.id === id))) return invalidRequest('Question Response contains an unknown Question ID');
  for (const question of questions) {
    const answers = response.answers[question.id] ?? [];
    if (!question.optional && !answers.length) return invalidRequest('Question Response omits a required answer');
    if (question.type === 'text') { if (answers.length > 1) return invalidRequest('Text Question accepts at most one answer'); continue; }
    const selected = answers.filter(answer => question.options.some(option => option.value === answer));
    if (!question.multiple && selected.length > 1) return invalidRequest('Single-choice Question accepts at most one choice');
    if (answers.length - selected.length > 1) return invalidRequest('Choice Question accepts at most one custom answer');
    if (!question.allowOther && answers.some(answer => !question.options.some(option => option.value === answer))) return invalidRequest('Question Response contains an undeclared choice');
  }
  return null;
}
