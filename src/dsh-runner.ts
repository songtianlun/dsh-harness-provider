import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, sep } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent';
import { SessionId } from '@deepseek-ai/dsh-session';
import { createUserMessage, type UserMessage, type TokenUsage, type ToolCallId } from '@deepseek-ai/dsh-llm';
import type {} from '@deepseek-ai/dsh-user-questions';
import type {} from '@deepseek-ai/dsh-workspace';
import type {} from '@deepseek-ai/dsh-agent-default-model';
import type {} from '@deepseek-ai/dsh-session-title';
import type { HarnessAccountSnapshot, HarnessAdapter, HarnessSession, HarnessResult, HarnessOutput, HarnessSubagent, HostInteraction, HostInteractionResponse, HarnessSessionState, HostItemOf, HostUsage, ManagedSession, BuiltinExternalHarness } from './contracts.js';
import { BUILTIN_EXTERNAL_HARNESSES, hostTurnIdSchema } from './contracts.js';
import { Bindings, DISCUSSION_PERMISSION, type Binding } from './bindings.js';
import { SecretQuestions } from './secret-questions.js';
import { harnessInput } from './media.js';
import { DshOutput } from './dsh-output.js';
import { modelValue } from './acp-adapter.js';
import { delegationInstructions, type DelegationBridge } from './delegation.js';
import { TEAM_HINT, TEAMMATE_REQUEST_PREFIX, teamEnabled } from './team.js';
import { branchTranscript } from './branch-context.js';
import { workingDirectory } from './working-directory.js';
import { BackgroundJobs } from './background-jobs.js';
import { checkpointChanges, checkpoint, repository, type Checkpoint } from './checkpoints.js';

export function unwrap<T>(result: HarnessResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
/** Answers a Harness request; one it withdrew meanwhile (no longer pending) needs no answer, and fails nothing. */
async function respond(session: HarnessSession, interaction: HostInteraction, response: HostInteractionResponse): Promise<void> {
  const result = await session.execute({ type: 'interaction.respond', interactionId: interaction.interactionId, response });
  if (!result.ok && result.error.code === 'invalidState') return;
  unwrap(result);
}
/** The other projects a session links, as registered now: one the Host no longer lists drops out, as does the session's own directory. */
export function linkedWorkspaces(ctx: Context, binding: Pick<Binding, 'cwd' | 'linked'>) {
  return binding.linked?.length ? (ctx.get('workspaceRegistry')?.list() ?? []).filter(workspace => binding.linked!.includes(workspace.id) && workspace.path !== binding.cwd) : [];
}
/** Every directory beside `cwd` a session may work in, named for the model: its linked projects, then the directories picked for it alone. */
export function linkedDirectories(ctx: Context, binding: Pick<Binding, 'cwd' | 'linked' | 'linkedPaths'>): Array<{ title: string; path: string }> {
  const projects = linkedWorkspaces(ctx, binding).map(({ title, path }) => ({ title, path }));
  const taken = new Set([binding.cwd, ...projects.map(project => project.path)]);
  // A directory deleted since it was picked is left out: the agent would be handed a workspace root that does not exist.
  return [...projects, ...(binding.linkedPaths ?? []).filter(path => !taken.has(path) && existsSync(path)).map(path => ({ title: basename(path), path }))];
}
type Live = { session: HarnessSession; cwd: string; revision: number; usage: HostUsage | null; managedKey?: string; modelLabel?: string; queue: HarnessOutput[]; ended: boolean; wake: () => void; activeAt: number; held?: HostItemOf<'notice'>[]; turnId?: import('./contracts.js').HostTurnId; continuation?: boolean; ready?: Promise<unknown>; steering?: Promise<void>; steerError?: unknown; steerMessages?: UserMessage[] };
/**
 * How long an external Harness session may sit idle — no turn, and off screen — before its process is closed; the next
 * turn resumes it from its binding. Clients report a shown session every 15 seconds, well inside this window.
 */
const IDLE_CLOSE_MS = 60_000;
/** How often the idle reclaimer looks for sessions to close; short idle windows (tests) sweep proportionally faster. */
const idleSweepMs = (idleCloseMs: number) => Math.min(60_000, Math.max(5, Math.floor(idleCloseMs / 4)));
/** Drains the native session continuously: usage readings land as they arrive (also between turns), everything else queues for the turn loop. */
function pump(live: Live, jobs: BackgroundJobs, sessionEvent: (event: Extract<import('./contracts.js').HostEvent, { type: 'session.auth.changed' | 'session.account.changed' | 'session.notice' | 'session.continued' }>) => void): void {
  void (async () => {
    try {
      for await (const value of live.session.outputs) {
        if (value.kind === 'event' && value.event.type === 'session.task.changed') { jobs.update(value.event.task); continue; }
        if (value.kind === 'event' && value.event.type === 'session.usage.changed') { live.usage = value.event.usage; continue; }
        if (value.kind === 'event' && (value.event.type === 'session.auth.changed' || value.event.type === 'session.account.changed' || value.event.type === 'session.notice' || value.event.type === 'session.continued')) { sessionEvent(value.event); continue; }
        live.queue.push(value);
        live.wake();
      }
    } finally { jobs.close(); live.ended = true; live.wake(); }
  })();
}
/** Persisted across restarts: the context reading for display, and the cumulative counters usageDelta subtracts from. */
const USAGE_KEYS = ['contextUsedTokens', 'contextWindowTokens', 'totalTokens', 'inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens'] as const;
/**
 * This turn's token usage as DSH's per-message buckets: the Harness reports cumulative counts, with cached input included
 * in inputTokens and also reported on its own.
 */
export function usageDelta(before: HostUsage | null, after: HostUsage | null): TokenUsage | undefined {
  if (!after) return undefined;
  const step = (key: 'inputTokens' | 'cachedInputTokens' | 'cacheWriteInputTokens' | 'outputTokens') => Math.max(0, (after[key] ?? 0) - (before?.[key] ?? 0));
  const input = step('inputTokens'), outputTokens = step('outputTokens');
  if (!input && !outputTokens) return undefined;
  const cacheReadTokens = step('cachedInputTokens');
  const cacheWriteTokens = step('cacheWriteInputTokens');
  return { inputTokens: Math.max(0, input - cacheReadTokens - cacheWriteTokens), outputTokens, cacheReadTokens, cacheWriteTokens };
}
/** A Harness notice outside any turn item, as a notice message of the DSH session. */
function note(agent: Agent, notice: HostItemOf<'notice'>): void {
  agent.session.append('user/message', createUserMessage({ source: { kind: 'dsh-harness-provider', form: 'notice', summary: notice.title },
    content: [{ type: 'text', text: `${notice.title}${notice.text ? `\n${notice.text}` : ''}` }] }), { surfaceOp: 'append' });
}
/** Marks the message that opens a turn for what the agent did on its own after a background task finished; it is never sent to the agent. */
const CONTINUATION = '后台任务完成后继续';
const isContinuation = (message: UserMessage) => { const source = message.source as { kind?: string; summary?: string }; return source.kind === 'dsh-harness-provider' && source.summary === CONTINUATION; };
async function take(live: Live): Promise<HarnessOutput | undefined> {
  while (!live.queue.length) {
    if (live.ended) return undefined;
    await new Promise<void>(resolve => { live.wake = resolve; });
  }
  return live.queue.shift();
}
/** What an approval asks to do, by ACP tool kind. */
const APPROVAL_ACTIONS: Record<string, string> = { read: '读取文件', edit: '修改文件', delete: '删除文件', move: '移动文件', search: '搜索文件',
  execute: '运行命令', fetch: '访问网络', switch_mode: '切换权限模式' };

export function testEvidence(item: import('./contracts.js').HostItem) {
  if (item.type !== 'commandExecution' || /[|;&$<>\n`]/.test(item.command)) return;
  const name = item.command.trim().match(/^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:test|check)|node --test|pytest|vitest|go test|cargo test)(?=\s|$)/)?.[0];
  if (name) return { name, code: item.exitCode ?? null };
}

const LIMIT_MESSAGE = /(usage limit reached|hit your (?:usage )?limit|usage_limit_reached|exceeded your (?:usage )?quota|quota (?:reached|exceeded|exhausted)|rate limit (?:reached|exceeded)|额度已耗尽|已达到使用上限|配额已用尽)/i;
const RESET_UNITS: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };
/** Whether a Harness error (or its final reply) says the account hit its usage limit. */
export const isLimitMessage = (message: string) => LIMIT_MESSAGE.test(message);
/** The reset a limit message states relative to when it arrived, e.g. Antigravity's "Resets in 2h40m40s". */
export function messageReset(message: string, at: number): number | undefined {
  const span = /resets? in\s+((?:\d+\s*[dhms][a-z]*[\s,]*)+)/i.exec(message)?.[1];
  if (!span) return;
  let ms = 0;
  for (const [, n, unit] of span.matchAll(/(\d+)\s*([dhms])/gi)) ms += Number(n) * RESET_UNITS[unit!.toLowerCase()]!;
  return ms > 0 ? at + ms : undefined;
}
/**
 * When a limit failure's quota comes back: the reset its message states (already past means now), else the latest reset
 * of the exhausted quota windows. Undefined when the failure is no limit or no reset is known.
 */
export function limitReset(message: string, windows: readonly { usedPercent: number; resetsAt: string | null }[], now: number, failedAt = now) {
  if (!isLimitMessage(message)) return;
  const stated = messageReset(message, failedAt);
  if (stated !== undefined) return stated - now < 2147483000 ? Math.max(stated, now) : undefined;
  const resets = windows.filter(w => w.usedPercent >= 100).map(w => Date.parse(w.resetsAt ?? ''));
  const at = Math.max(...resets);
  if (at > now && at - now < 2147483000) return at;
}

export class DshRunner {
  readonly limits = new Map<string, { message: string; harness: string; failedAt?: number; timer?: NodeJS.Timeout; at?: number }>();
  /** Told after a turn ends on a usage limit, so the service can plan the continuation. */
  onLimit: (sessionId: string) => void = () => {};
  cancelLimit(id: string) {
    clearTimeout(this.limits.get(id)?.timer);
    this.limits.delete(id);
  }

  readonly live = new Map<string, Live>();
  /** Worktree sessions whose checkout is being merged or removed; a new turn there would write past the merge. */
  /** Checkouts being merged or removed: no turn starts in one, whoever's session it is. */
  readonly closingWorktrees = new Set<string>();
  /** Whether `cwd` lies in a worktree being merged or removed, where no turn may start. */
  closingWorktree(cwd: string): boolean { return [...this.closingWorktrees].some(path => cwd === path || cwd.startsWith(path + sep)); }
  /** Steered messages the native turn refused, already in the log, that the next turn sends without logging again. */
  private readonly resent = new Set<string>();
  readonly managed = new Map<string, ManagedSession>();
  readonly fileTurns = new Map<string, string>();
  /** Subagents of sessions whose process was reclaimed, so the card keeps showing them until the session resumes. */
  readonly retainedSubagents = new Map<string, HarnessSubagent[]>();
  /** When a client last reported each session on screen. */
  private readonly viewedAt = new Map<string, number>();
  /** The current idle window, in ms. */
  private readonly idleCloseMs: () => number;
  constructor(private readonly ctx: Context, private readonly bindings: Bindings,
    private readonly adapters: Record<string, HarnessAdapter>, private readonly delegation?: DelegationBridge, readonly secrets = new SecretQuestions(),
    idleClose: number | (() => number) = IDLE_CLOSE_MS, private readonly branchContextChars: () => number = () => 60_000, private readonly authChanged: (harness: Binding['harness'], status: import('./contracts.js').HarnessAuthStatus) => void = () => {},
    private readonly accountChanged: (harness: Binding['harness'], account: HarnessAccountSnapshot) => void = () => {},
    private readonly harnessKind: (harness: string) => BuiltinExternalHarness | undefined = id => (BUILTIN_EXTERNAL_HARNESSES as readonly string[]).includes(id) ? id as BuiltinExternalHarness : undefined,
    private readonly discussionHarnesses?: () => Array<{ id: string; label: string }>,
    private readonly harnessLabel: (harness: string) => string = id => id) {
    this.idleCloseMs = typeof idleClose === 'function' ? idleClose : () => idleClose;
    ctx.inject(['jobs'], scope => { scope.jobs.attachController('harness'); });
    // A Harness process holds the native conversation, so it lives as long as the session does; idling that long
    // buys nothing and keeps a CLI process (and its memory) resident, so it is closed and resumed on the next turn.
    // Each sweep schedules the next from the current window, so a changed setting takes effect by the following sweep.
    ctx.effect(() => {
      let timer: NodeJS.Timeout;
      const schedule = () => { timer = setTimeout(() => { void this.reclaimIdle().catch(() => {}); schedule(); }, idleSweepMs(this.idleCloseMs())); timer.unref(); };
      schedule();
      return () => clearTimeout(timer);
    }, 'harness: idle session reclamation');
    ctx.inject(['sessionTitle'], scope => {
      const titles = scope.sessionTitle;
      // DSH has no public automatic-start API: consume its scheduled work, keeping cadence, pins and cancellation there.
      const work: unknown = Reflect.get(titles, 'work'), startPending: unknown = Reflect.get(titles, 'startPending');
      if (!(work instanceof Map) || typeof startPending !== 'function') {
        scope.logger.warn('当前 DSH 标题服务不兼容，Harness 会话仅保留兜底标题');
        return;
      }
      let disposed = false;
      scope.effect(() => () => { disposed = true; }, 'harness: automatic titles');
      scope.on('session/event', (session, event) => {
        if (event.type !== 'user/message' || event.data.source.kind !== 'user' || !this.live.has(session.id)) return;
        // Wait for all title-service listeners, and coalesce messages appended together into their latest revision.
        queueMicrotask(() => {
          if (disposed) return;
          const state = work.get(session);
          if (!state?.pending) return;
          try {
            const selection = scope.get('agentDefaultModel')?.currentSelection();
            startPending.call(titles, session, state, state.pending,
              selection ? { provider: selection.provider, model: selection.model } : undefined);
          } catch (error) { scope.logger.warn(`会话 ${session.id} 自动标题启动失败：${String(error)}`); }
        });
      });
    });
  }

  /** A client shows this session; its process stays open while it is on screen and for the idle window after. */
  viewed(id: string): void { this.viewedAt.set(id, Date.now()); }

  /** Closes every Harness session whose process has been idle past the window; the binding keeps it resumable. */
  private async reclaimIdle(): Promise<void> {
    const now = Date.now(), idleCloseMs = this.idleCloseMs();
    for (const [id, at] of this.viewedAt) if (now - at >= idleCloseMs) this.viewedAt.delete(id);
    for (const [id, live] of [...this.live]) {
      if (live.turnId) continue;
      // A backgrounded shell dies with the process; the idle window restarts once the last one ends.
      if (live.session.hasBackgroundTasks?.()) { live.activeAt = now; continue; }
      if (now - Math.max(live.activeAt, this.viewedAt.get(id) ?? -Infinity) < idleCloseMs) continue;
      const agent = this.ctx.agents.get(SessionId(id));
      if (!agent || agent.status === 'running' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length) continue;
      // A session awaiting result confirmation stays open: the user is about to reconcile it against the native record.
      const binding = await this.bindings.read(id);
      if (!binding || binding.pending) continue;
      if (this.live.get(id) !== live || live.turnId) continue; // a turn started while the binding was read
      const subagents = live.session.subagents?.();
      if (subagents?.length) this.retainedSubagents.set(id, subagents);
      try { await live.session.close(); } finally { if (this.live.get(id) === live) this.live.delete(id); }
    }
  }

  pendingSteering(id: string): readonly UserMessage[] { return this.live.get(id)?.steerMessages ?? []; }

  drainSteering(agent: Agent): void {
    const live = this.live.get(agent.id);
    // A follow-up the agent runs on its own has no prompt to steer; the message waits in the inbox for the next turn.
    if (!live?.turnId || live.continuation || !live.session.steer) return;
    for (const message of [...agent.inbox.nextStep]) {
      (live.steerMessages ??= []).push(message);
      agent.inbox.remove(message.id);
      live.steering = (live.steering ?? Promise.resolve()).then(async () => {
        await live.ready;
        const input = await harnessInput(this.ctx, [message], new AbortController().signal);
        agent.session.append('user/message', message, { surfaceOp: 'append' });
        await this.ctx.sessions.flush(agent.session);
        const result = await live.session.steer!(input);
        if (!result.ok && (result.error.code === 'invalidState' || result.error.code === 'unsupported')) {
          // The native turn took nothing (already ended, or adapter does not support mid-turn steering); queue for the next turn.
          this.resent.add(message.id);
          live.steerMessages = live.steerMessages?.filter(entry => entry !== message);
          // Once idle: a wake sent while the ending turn is settling would be dropped by the host loop.
          void agent.whenIdle().then(() => { if (this.ctx.agents.get(agent.id) === agent) agent.followup(message); else this.resent.delete(message.id); });
          return;
        }
        unwrap(result);
      }).catch(async error => {
        live.steerError = error;
        agent.cancel({ kind: 'user' }, { keepInbox: true });
      });
    }
  }

  /** Requests whose turn failed before their message reached the session log, by session; so callers waiting on one can stop. */
  readonly unsent = new Map<string, Array<{ turn: number; rpc: string }>>();

  async run(payload: { agent: Agent; messages: UserMessage[]; turn: number; step: number; signal: AbortSignal }, binding: Binding): Promise<void> {
    try { await this.start(payload, binding); }
    catch (error) {
      // Bookkeeping only: the turn's own error is what the host must see.
      try {
        const logged = new Set(payload.agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' ? [event.data.id] : []));
        const lost = payload.messages.flatMap(message => !logged.has(message.id) && message.source?.kind === 'user' && 'rpcId' in message.source && message.source.rpcId
          ? [{ turn: payload.turn, rpc: message.source.rpcId }] : []);
        if (lost.length) this.unsent.set(payload.agent.id, [...this.unsent.get(payload.agent.id) ?? [], ...lost].slice(-20));
      } catch { /* a session without a readable log records nothing */ }
      throw error;
    }
  }

  private async start(payload: { agent: Agent; messages: UserMessage[]; turn: number; step: number; signal: AbortSignal }, binding: Binding): Promise<void> {
    this.cancelLimit(binding.sessionId);
    if (binding.managedBy && this.managed.get(binding.sessionId)?.owner !== binding.managedBy) throw new Error('工单管理接口尚未恢复，受控会话暂停执行');
    const directory = workingDirectory(payload.agent);
    const cwd = !binding.delegation?.worktree && directory ? directory.get(payload.agent.session) : binding.cwd;
    const repo = await repository(cwd).catch(() => undefined);
    if (repo) await this.bindings.serial(`files:${repo}`, async () => {
      binding = await this.bindings.read(binding.sessionId) ?? binding;
      if (binding.fileRewind) throw new Error('文件与对话恢复尚未完成，请先完成恢复。');
      this.fileTurns.set(binding.sessionId, repo);
    });
    try { await this.runTurn(payload, binding); }
    finally { this.fileTurns.delete(binding.sessionId); }
  }

  private async runTurn(payload: { agent: Agent; messages: UserMessage[]; turn: number; step: number; signal: AbortSignal }, binding: Binding): Promise<void> {
    const { agent, messages, turn, step, signal } = payload;
    signal.throwIfAborted();
    const managed = binding.managedBy ? await this.managed.get(agent.id)!.context() : undefined;
    const managedKey = managed ? JSON.stringify(managed) : undefined;
    const worktree = binding.delegation?.worktree;
    if (worktree?.removed) throw new Error('该会话的独立 worktree 已合并或删除，无法继续对话；如需继续，请派出新的队友。');
    if (this.closingWorktree(binding.cwd)) throw new Error('该会话所在的独立 worktree 正在合并或删除，本轮未执行；请稍后再试。');
    // A worktree delegation keeps its DSH session in the source workspace while the Harness works in the checkout.
    const directory = workingDirectory(agent);
    if (directory && !worktree) binding.cwd = directory.get(agent.session);
    if (binding.cwd !== agent.session.header.cwd && !worktree && !directory) throw new Error('Harness workspace identity mismatch');
    if (binding.pending) throw new Error('上次 Harness 请求的结果尚未确认；为避免重复执行，本会话暂停发送。');
    if (binding.fileRewind) throw new Error('文件与对话恢复尚未完成，请先完成恢复。');
    const continuation = messages.length > 0 && messages.every(isContinuation);
    const input = await harnessInput(this.ctx, messages.filter(message => !isContinuation(message)), signal);
    if (!input.length && !continuation) throw new Error('Harness prompt is empty');
    const delegation = this.delegation;
    const discussion = binding.delegation?.discussion;
    const adapter = this.adapters[binding.harness];
    if (!adapter) throw new Error(`Harness "${binding.harness}" 未配置或已移除，请在 cordis.patch.yml 中恢复后再继续`);
    const kind = this.harnessKind(binding.harness);
    const discussionPermission = kind ? DISCUSSION_PERMISSION[kind] : undefined;
    if (discussion && !discussionPermission) throw new Error(`Harness "${binding.harness}" 不支持只读会话`);
    if (discussion) binding.permission = discussionPermission as Binding['permission'];
    // Only sessions launched with the session CLI instructions can act on the hint.
    if (input.length && delegation && !discussion && !binding.managedBy && teamEnabled(agent)) input.push({ type: 'text', text: TEAM_HINT });
    let live = this.live.get(agent.id);
    // A session the adapter closed on its own (a wedged native turn) is reopened like a reclaimed one.
    if (live?.ended) { this.live.delete(agent.id); live = undefined; }
    if (live && live.session.harnessId && live.session.harnessId !== binding.harness) {
      if (live.session.hasBackgroundTasks?.()) throw new Error('当前会话有后台任务，请等待任务结束后再切换 Harness');
      await live.session.close();
      this.live.delete(agent.id);
      live = undefined;
    }
    if (live && managedKey !== live.managedKey) {
      if (live.session.hasBackgroundTasks?.()) throw new Error('工单上下文已更新，请等待后台任务结束后继续');
      await live.session.close(); this.live.delete(agent.id); live = undefined;
    }
    if (live && live.cwd !== binding.cwd) {
      if (live.session.hasBackgroundTasks?.()) throw new Error('当前会话有后台任务，请等待任务结束后再恢复新工作目录');
      await live.session.close();
      this.live.delete(agent.id);
      live = undefined;
    }
    if (!live && continuation) {
      // The process that was writing is gone, and so is what it had not shown yet; nothing is opened to show nothing.
      agent.session.append('step/start', { turn, step });
      for (const message of messages) if (!this.resent.delete(message.id)) agent.session.append('user/message', message, { surfaceOp: 'append' });
      agent.session.append('step/end', { turn, step });
      await this.turnStopping(agent, turn, signal, binding);
      return;
    }
    if (!live) {
      // The adapter places the instructions: the agent's system prompt, or Codex's developer instructions at launch. A branch
      // switched from another Harness gets its inherited history there on every open, since its native session lacks it.
      const carried = binding.carry ? branchTranscript(agent.session.snapshotEvents(), binding.carry.throughSeq, this.branchContextChars(), binding.carry) : '';
      // Named for the model as well: the directories alone do not say which project each one is.
      const linked = discussion ? [] : linkedDirectories(this.ctx, binding);
      const linkedNote = linked.length ? `\n\n[DSH 关联项目]\n本会话除工作目录外还关联了以下项目，可按当前权限直接访问其目录：\n${linked.map(workspace => `- ${workspace.title}：${workspace.path}`).join('\n')}\n[/DSH 关联项目]` : '';
      const access = !managed && !discussion && delegation ? await delegation.environment(agent.id) : undefined;
      const hints = { ...(managed ? { ...managed, instructions: managed.instructions + carried + linkedNote }
        : discussion ? { discussion, instructions: binding.delegation!.requestHash.startsWith(TEAMMATE_REQUEST_PREFIX)
          ? '当前是只读会话。只分析和提出建议；不能修改文件、执行有副作用的操作或创建子会话。需要授权的操作会请用户逐条批准，被拒绝时换用其他方式继续。'
          : '当前是只读会话。只分析和提出建议；不能修改文件、执行有副作用的操作、创建子会话或请求用户授权。' + carried }
        : delegation ? { environment: { ...process.env, ...access }, instructions: delegationInstructions(this.discussionHarnesses?.()) + carried + linkedNote }
        : carried || linkedNote ? { instructions: carried + linkedNote } : {}),
        ...(linked.length ? { additionalDirectories: linked.map(workspace => workspace.path) } : {}),
        ...(binding.model ? { model: binding.model } : {}), ...(binding.thinking ? { thinkingOptionId: binding.thinking } : {}),
        ...(binding.permission ? { permissionModeId: binding.permission } : {}), ...(!discussion && binding.configs ? { configValues: binding.configs } : {}),
        ...(binding.usage ? { usage: binding.usage } : {}) };
      const revoke = () => { if (access) delegation!.revoke(access.DSH_DELEGATE_TOKEN!); };
      let session: HarnessSession;
      try {
        session = unwrap(await adapter.open(binding.nativeRef
          ? { kind: 'resume', cwd: binding.cwd, nativeRef: binding.nativeRef, ...hints }
          : { kind: 'create', cwd: binding.cwd, ...hints }));
      } catch (error) { revoke(); throw error; }
      // Every path that ends this process closes the session; its credential ends with it.
      if (access) { const close = session.close.bind(session); session.close = async () => { try { await close(); } finally { revoke(); } }; }
      live = { session, cwd: binding.cwd, revision: 0, usage: session.initialUsage, managedKey, queue: [], ended: false, wake: () => {}, activeAt: Date.now(),
        ...(session.initialState.resolvedModelLabel ? { modelLabel: session.initialState.resolvedModelLabel } : {}) };
      const opened = live;
      pump(opened, new BackgroundJobs(this.ctx, agent, session), event => {
        if (event.type === 'session.auth.changed') {
          if (!binding.model?.id.startsWith('dsh~') && !session.initialState.effectiveModel?.id.startsWith('dsh~')) {
            this.authChanged(binding.harness, event.authStatus);
          }
        } else if (event.type === 'session.account.changed') this.accountChanged(binding.harness, event.account);
        // The adapter's turn is over, yet this turn's tool results may still be queued here: the notice waits for the step to end.
        else if (event.type === 'session.continued') {
          if (this.ctx.agents.get(agent.id) === agent) agent.followup(createUserMessage({ source: { kind: 'dsh-harness-provider', form: 'notice', summary: CONTINUATION }, content: [{ type: 'text', text: event.reason === 'request' ? '后台子代理需要你确认后才能继续。' : '后台任务已结束，Harness 继续执行。' }] }));
        }
        else if (opened.held) opened.held.push(event.notice);
        else note(agent, event.notice);
      });
      this.live.set(agent.id, live);
      this.retainedSubagents.delete(agent.id);
      const owned = live;
      agent.ctx.effect(() => async () => {
        this.retainedSubagents.delete(agent.id);
        try { await session.close(); } finally { if (this.live.get(agent.id) === owned) this.live.delete(agent.id); }
      }, 'harness: native session');
      try {
        if (discussion && discussionPermission && session.initialState.effectivePermissionModeId !== discussionPermission) throw new Error('只读会话无法确认只读权限，已停止');
        await this.saveState(binding, session.initialState);
      }
      catch (error) {
        // An identity mismatch must not leave a reusable live session behind.
        this.live.delete(agent.id);
        await session.close().catch(() => {});
        throw error;
      }
    }
    signal.throwIfAborted();
    const current = live;
    const turnId = hostTurnIdSchema.parse(`dsh:${agent.id}:${turn}`);
    const turnAbort = new AbortController();
    const questionSignal = AbortSignal.any([signal, turnAbort.signal]);
    const output = new DshOutput(this.ctx, agent, { turn, step }, () => ++current.revision, () => ({
      provider: 'sourceProvider' in current.session && typeof current.session.sourceProvider === 'string' ? current.session.sourceProvider : current.session.harnessId || binding.harness,
      // The turn-usage panel shows this as provider / model: the model's display name, as in the composer, over the
      // transport-encoded ref (`b64.…`).
      model: current.modelLabel ?? (binding.model ?? current.session.initialState.effectiveModel ? modelValue((binding.model ?? current.session.initialState.effectiveModel)!) : 'unreported'),
    }));
    const usageBefore = current.usage;
    const started = Date.now();
    const checks: Array<{ name: string; code: number | null }> = [];
    let before: Checkpoint | undefined;
    const checkpointId = randomUUID();
    let submitted = false, completed = false;
    let cancelWork: Promise<void> | undefined;
    let interactionError: unknown;
    const questions = new Set<Promise<void>>();
    const cancel = () => {
      cancelWork ??= (async () => {
        const result = await current.session.execute({ type: 'turn.cancel', turnId });
        if (!result.ok) await current.session.close();
      })().catch(error => { interactionError ??= error; });
    };
    agent.session.append('step/start', { turn, step });
    for (const message of messages) if (!this.resent.delete(message.id)) agent.session.append('user/message', message, { surfaceOp: 'append' });
    live.activeAt = Date.now();
    try {
      current.held = [];
      await this.ctx.sessions.flush(agent.session);
      signal.throwIfAborted();
      // Nothing is sent for a continuation, so no result can be left unconfirmed.
      if (!continuation) {
        if (!discussion && !current.session.hasBackgroundTasks?.()) {
          try { before = await checkpoint(current.cwd, `${checkpointId}:before`); }
          catch { /* A missing checkpoint leaves this turn unavailable for file rewind. */ }
        }
        if (before) binding.pendingCheckpoint = before; else delete binding.pendingCheckpoint;
        delete binding.stashed;
        binding.pending = turnId; await this.saveBinding(binding);
      }
      signal.throwIfAborted();
      submitted = true;
      current.turnId = turnId; current.continuation = continuation; current.steerError = undefined; current.steerMessages = [];
      const starting = current.session.execute({ type: 'turn.start', turnId, input, ...(continuation ? { continuation } : {}) });
      current.ready = starting;
      this.drainSteering(agent);
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      unwrap(await starting);
      // A request the Harness withdraws takes its popup with it; an answer it no longer awaits is no failure of the turn.
      const withdrawn = new Map<string, AbortController>();
      let lastReply = '';
      while (!completed) {
        const value = await take(current);
        if (!value) throw new Error('Harness disconnected before confirming the turn');
        if (value.kind === 'interaction') {
          const closing = new AbortController();
          withdrawn.set(value.interaction.interactionId, closing);
          const task = this.answer(agent, value.interaction, AbortSignal.any([questionSignal, closing.signal]), current.session, output, binding.harness)
            .catch(error => { if (!questionSignal.aborted && !closing.signal.aborted) { interactionError = error; cancel(); } })
            .finally(() => { questions.delete(task); withdrawn.delete(value.interaction.interactionId); });
          questions.add(task);
          continue;
        }
        const event = value.event;
        if (event.type === 'session.state.changed') {
          if (event.state.effectiveModel) current.modelLabel = event.state.resolvedModelLabel;
          await this.saveState(binding, event.state); continue;
        }
        if (event.type === 'session.faulted') throw new Error(event.error.message);
        if (!('turnId' in event) || event.turnId !== turnId) continue;
        switch (event.type) {
          case 'interaction.closed':
            this.secrets.cancel(agent.id, event.interactionId);
            if (event.reason !== 'responded') withdrawn.get(event.interactionId)?.abort();
            break;
          case 'turn.started':
            if (event.nativeTurnRef) { binding.pendingNative = event.nativeTurnRef.nativeTurnKey; await this.saveBinding(binding); }
            break;
          case 'item.started': output.start(event.item); break;
          case 'item.updated': output.update(event.itemId, event.update); break;
          case 'item.completed': {
            if (event.snapshot.item.type === 'agentMessage') lastReply = event.snapshot.item.text;
            const check = testEvidence(event.snapshot.item);
            if (check) checks.push(check);
            await output.complete(event.snapshot);
            break;
          }
          case 'turn.completed': {
            current.turnId = undefined;
            await current.steering;
            if (current.steerError) throw new Error('插入请求的结果未确认，已暂停会话；请核对原生记录后恢复');
            const delta = usageDelta(usageBefore, current.usage);
            await output.finish(delta);
            await this.ctx.sessions.flush(agent.session);
            const uncertain = event.outcome.status === 'failed' && ['processExited', 'protocolError', 'internalError'].includes(event.outcome.error.code);
            if (current.usage) binding.usage = Object.fromEntries(USAGE_KEYS.flatMap(key => current.usage![key] !== undefined ? [[key, current.usage![key]]] : []));
            let after: Checkpoint | undefined;
            if (before && !uncertain && !current.session.hasBackgroundTasks?.()) {
              try { after = await checkpoint(current.cwd, `${checkpointId}:after`); }
              catch { /* Keep the dialogue result even when file capture fails. */ }
            }
            if (event.nativeTurnRef) binding.turns = [...(binding.turns ?? []).filter(entry => entry.turn !== turn), { turn, key: event.nativeTurnRef.nativeTurnKey,
              ...(before && after && before.repo === after.repo ? { checkpoint: { before, after } } : {}) }];
            if (!uncertain) { delete binding.pending; delete binding.pendingNative; delete binding.pendingCheckpoint; }
            await this.saveBinding(binding);
            completed = true;
            const files = before && after ? await checkpointChanges(before, after).catch(() => null) : null;
            await this.bindings.record(agent.id, {
              turn, harness: binding.harness, model: current.modelLabel ?? binding.model?.id ?? '—', thinking: binding.thinking ?? null,
              started, ended: Date.now(), status: event.outcome.status, checks, files,
              tokens: delta ? delta.inputTokens + delta.outputTokens + (delta.cacheReadTokens ?? 0) + (delta.cacheWriteTokens ?? 0) : null,
              cached: delta?.cacheReadTokens ?? null,
            }).catch(() => {});
            const plannable = !binding.delegation && !binding.managedBy && !signal.aborted;
            if (event.outcome.status === 'failed') {
              if (!uncertain && plannable) {
                this.limits.set(agent.id, { message: event.outcome.error.message, harness: binding.harness, failedAt: Date.now() });
                this.onLimit(agent.id);
              }
              throw new Error(event.outcome.error.message);
            }
            // Some Harnesses (Antigravity) end the turn normally with the limit as their reply: only a short reply that
            // states a reset counts, so a reply that merely discusses quotas plans nothing.
            const reply = lastReply.trim();
            if (event.outcome.status === 'completed' && plannable && reply.length < 400 && isLimitMessage(reply) && messageReset(reply, Date.now())) {
              this.limits.set(agent.id, { message: reply, harness: binding.harness, failedAt: Date.now() });
              this.onLimit(agent.id);
            }
            if (event.outcome.status === 'cancelled' && !signal.aborted && !interactionError) throw new Error('Harness cancelled the turn');
            break;
          }
        }
      }
      if (discussion) await Promise.allSettled(questions);
      if (interactionError) throw interactionError;
      signal.throwIfAborted();
    } catch (error) {
      // A projection/storage/transport failure must not leave native tools running.
      if (binding.pending && !submitted) {
        delete binding.pending; delete binding.pendingCheckpoint; await this.saveBinding(binding);
      // A stopped follow-up whose end the Harness confirmed leaves the background work it was about running.
      } else if (binding.pending || discussion || (continuation && !completed)) {
        cancel();
        await cancelWork;
        try { await current.session.close(); } finally { this.live.delete(agent.id); }
      }
      throw error;
    } finally {
      current.turnId = undefined; current.continuation = false;
      current.activeAt = Date.now();
      await current.steering;
      signal.removeEventListener('abort', cancel);
      turnAbort.abort();
      await Promise.allSettled(questions);
      await cancelWork;
      try { await output.finish(); } finally {
        agent.session.append('step/end', { turn, step: output.step });
        for (const notice of current.held?.splice(0) ?? []) note(agent, notice);
        current.held = undefined;
      }
    }
    // The intercepted pre-step returns no Host messages, so its loop skips the usual turn-stopping event.
    await this.turnStopping(agent, turn, signal, binding);
  }

  /** A Harness turn's stop boundary. `externalHarness` names the CLI that ran it, so a memory plugin can leave the
   *  write-back to that CLI's own integration instead of saving the same conversation twice. Passed as a variable:
   *  the field is outside dsh's declared payload, which `agentEvents` forwards as is. */
  private async turnStopping(agent: Agent, turn: number, signal: AbortSignal, binding: Binding): Promise<void> {
    const payload = { turn, signal, externalHarness: binding.harness };
    await agentEvents(this.ctx, agent).serial('agent/turn-stopping', payload);
  }

  private async saveBinding(binding: Binding): Promise<void> {
    await this.bindings.serial(binding.sessionId, async () => {
      const stored = await this.bindings.read(binding.sessionId);
      const agent = this.ctx.agents?.get(SessionId(binding.sessionId));
      const directory = agent && workingDirectory(agent);
      // A directory switch may commit while this native turn still holds its old binding.
      binding.cwd = directory && agent && !binding.delegation?.worktree ? directory.get(agent.session) : stored?.cwd ?? binding.cwd;
      await this.bindings.write(binding);
    });
  }

  private async saveState(binding: Binding, state: HarnessSessionState): Promise<void> {
    const discussionPermission = (() => { const kind = this.harnessKind(binding.harness); return kind ? DISCUSSION_PERMISSION[kind] : undefined; })();
    if (binding.delegation?.discussion && state.effectivePermissionModeId !== undefined && discussionPermission && state.effectivePermissionModeId !== discussionPermission) {
      throw new Error('只读会话权限发生变化，已停止');
    }
    if (state.nativeRef) {
      if (state.nativeRef.harnessId !== binding.harness) throw new Error('Harness returned a different identity');
      if (binding.nativeRef && binding.nativeRef.nativeSessionId !== state.nativeRef.nativeSessionId) throw new Error('Harness changed native session identity');
      binding.nativeRef = state.nativeRef;
    }
    if (state.effectiveModel) binding.model = state.effectiveModel;
    if (state.effectiveThinkingOptionId) binding.thinking = state.effectiveThinkingOptionId;
    if (state.effectivePermissionModeId) binding.permission = state.effectivePermissionModeId;
    if (state.configValues) binding.configs = state.configValues;
    await this.saveBinding(binding);
  }

  /** The live Team root a member's questions go to: the host takes none from a subagent session. */
  private teamRoot(member: Agent): Agent | undefined {
    try {
      const root = this.ctx.get('subagents')?.rootOf(member);
      return root && root.id !== member.id ? this.ctx.agents.get(root.id) : undefined;
    } catch { return undefined; }
  }

  private async answer(agent: Agent, interaction: HostInteraction, signal: AbortSignal, session: HarnessSession, output: DshOutput, harness: string): Promise<void> {
    const discussion = (await this.bindings.readDelegated(agent.id))?.delegation.discussion;
    const teammate = agent.session?.header?.origin === 'subagent';
    const asker = teammate ? this.teamRoot(agent) : agent;
    let routed = !discussion;
    // A read-only teammate's approval is the user's to grant, once at a time, so the read-only lock never widens for good.
    if (discussion && teammate && interaction.type === 'approval') {
      const actions = interaction.actions.filter(action => action.effect === 'allowOnce' || action.effect === 'denyOnce');
      if (actions.some(action => action.effect === 'allowOnce')) { interaction = { ...interaction, actions }; routed = true; }
    }
    // Nobody to ask (a Lead that is not loaded) refuses as a read-only session does.
    if (!routed || !asker) {
      signal.throwIfAborted();
      let response: HostInteractionResponse;
      if (interaction.type === 'approval') {
        const action = interaction.actions.find(action => action.effect === 'denyOnce');
        if (!action) throw new Error(discussion ? '只读会话不支持安全拒绝本次权限请求，已停止' : '团队主会话不在运行，无法询问，也无法安全拒绝本次权限请求，已停止');
        response = { type: 'approval', actionId: action.id };
      } else response = { type: 'question', answers: {}, cancelled: true };
      await respond(session, interaction, response);
      return;
    }
    if (interaction.type === 'question' && interaction.questions.some(q => q.secret)) {
      const response = await this.secrets.ask(agent.id, interaction, signal);
      if (!response) return;
      signal.throwIfAborted();
      await respond(session, interaction, response);
      return;
    }
    const label = this.harnessLabel(harness);
    const who = teammate ? `队友 ${(() => { try { return this.ctx.get('subagents')?.namesOf(agent).self || agent.id; } catch { return agent.id; } })()}（${label}）` : '';
    // The answer comes back as a label, so two actions sharing one (an allow and a deny) are told apart by their position.
    const labels = interaction.type === 'approval'
      ? interaction.actions.map((action, index, all) => all.findIndex(other => other.label === action.label) === index ? action.label : `${action.label}（${index + 1}）`) : [];
    // An approval names who asks and what for; the Harness's own wording, often a bare path or command, is the detail.
    const questions = interaction.type === 'approval' ? [{
      id: 'approval', question: `${who || `${label} `}请求${APPROVAL_ACTIONS[interaction.action ?? ''] ?? '授权'}`,
      detail: [interaction.title, interaction.description].filter(Boolean).join('\n'),
      options: labels.map(label => ({ label })),
    }] : interaction.questions.map(question => ({
      id: question.id, question: who ? `${who}：${question.prompt}` : question.prompt,
      ...(question.type === 'choice' ? { options: question.options.map(option => ({ label: option.label,
        ...(option.description === undefined ? {} : { description: option.description }) })), multiSelect: question.multiple } : {}),
    }));
    // A member's question waits its turn in the Lead with any others there, the worktree merge question included.
    const ask = (callId?: ToolCallId) => teammate
      ? this.bindings.serial(`lead-question:${asker.id}`, () => this.ctx.userQuestions.ask({ agent: asker, questions, signal }))
      : this.ctx.userQuestions.ask({ agent, questions, signal, ...(callId ? { wait: { callId } } : {}) });
    // Approvals stay transient like DSH's own; a question leaves the same answered row DSH's ask_user_question tool does.
    const answer = interaction.type === 'approval' ? await ask() : await output.question(interaction.interactionId, questions, ask);
    signal.throwIfAborted();
    let response: HostInteractionResponse;
    if (interaction.type === 'approval') {
      const result = answer.answers.find(a => a.id === 'approval');
      const action = result?.selected.length === 1 ? interaction.actions[labels.indexOf(result.selected[0]!)] : undefined;
      if (!action || result?.custom) throw new Error('请选择明确的审批选项');
      response = { type: 'approval', actionId: action.id };
    } else {
      response = { type: 'question', answers: Object.fromEntries(interaction.questions.map(q => {
        const result = answer.answers.find(a => a.id === q.id);
        const selected = result?.selected.map(label => q.type === 'choice' ? q.options.find(o => o.label === label)?.value ?? label : label) ?? [];
        return [q.id, [...selected, ...(result?.custom ? [result.custom] : [])]];
      })) };
    }
    await respond(session, interaction, response);
  }
}
