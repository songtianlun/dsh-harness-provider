import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { flowRow, quotaWindowSchema, reportSchema } from './remote.js';
import type { QuotaWindow } from './native-quota.js';
import {
  EXTERNAL_HARNESS_ID_PATTERN, HARNESS_SELECTION_PATTERN, type BuiltinExternalHarness, type HarnessModelRef, type HarnessThinkingOptionId,
  nativeSessionRefSchema, harnessModelRefSchema, harnessThinkingOptionIdSchema, harnessPermissionModeIdSchema,
} from './contracts.js';

export const harnessChoice = z.string().regex(EXTERNAL_HARNESS_ID_PATTERN, 'Invalid Harness ID');
const delegationSchema = z.object({ parentSessionId: z.string(), requestHash: z.string(), reportBack: z.boolean().optional(), notifiedSeq: z.number().int().optional(),
  discussion: z.literal(true).optional(),
  /** The isolated checkout the Harness works in (binding `cwd`); `removed` once merged or discarded. */
  worktree: z.object({ repo: z.string(), path: z.string(), base: z.string(), removed: z.boolean().optional() }).strict().optional(),
}).strict();
type Delegation = z.infer<typeof delegationSchema>;
const checkpointSchema = z.object({ repo: z.string().min(1), commit: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/) }).strict();
const usageSchema = z.object({ contextUsedTokens: z.number().optional(), contextWindowTokens: z.number().optional(), totalTokens: z.number().optional(),
  inputTokens: z.number().optional(), cachedInputTokens: z.number().optional(), cacheWriteInputTokens: z.number().optional(), outputTokens: z.number().optional() });
const turnEntrySchema = z.object({ turn: z.number().int(), key: z.string(), checkpoint: z.object({ before: checkpointSchema, after: checkpointSchema }).strict().optional() });
const carrySchema = z.object({ handoff: z.string().max(100000).optional(), handoffThrough: z.number().int().nonnegative().optional(), throughSeq: z.number().int().nonnegative(), fromSeq: z.number().int().nonnegative().optional(), reason: z.enum(['branch', 'switch']).optional() }).strict();
const stashedHarnessSchema = z.object({
  harness: harnessChoice,
  anchorSeq: z.number().int(),
  nativeRef: nativeSessionRefSchema.optional(),
  turns: z.array(turnEntrySchema).optional(),
  usage: usageSchema.optional(),
  carry: carrySchema.optional(),
  clearedThroughSeq: z.number().int().nonnegative().optional(),
  model: harnessModelRefSchema.optional(),
  thinking: harnessThinkingOptionIdSchema.optional(),
  permission: harnessPermissionModeIdSchema.optional(),
  beforePlan: harnessPermissionModeIdSchema.optional(),
  configs: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
}).strict().refine(value => !value.nativeRef || value.nativeRef.harnessId === value.harness, 'Stashed Harness identity mismatch');
export type StashedHarness = z.infer<typeof stashedHarnessSchema>;
const bindingSchema = z.object({
  version: z.literal(1), sessionId: z.string().min(1), harness: harnessChoice,
  cwd: z.string().min(1), locked: z.boolean(),
  /** Automated sessions cannot run until their owning plugin restores its live context and tools. */
  managedBy: z.string().min(1).optional(),
  model: harnessModelRefSchema.optional(), thinking: harnessThinkingOptionIdSchema.optional(), permission: harnessPermissionModeIdSchema.optional(),
  /** Permission mode `/plan` left; leaving plan mode returns to it. */
  beforePlan: harnessPermissionModeIdSchema.optional(),
  configs: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
  nativeRef: nativeSessionRefSchema.optional(),
  /** Last usage the Harness reported: the context reading a cold-resumed session still shows, and the cumulative baseline for per-turn deltas. */
  usage: usageSchema.optional(),
  pending: z.string().optional(),
  pendingNative: z.string().optional(),
  pendingCheckpoint: checkpointSchema.optional(),
  fileRewind: z.object({ token: z.string(), keep: z.number().int().nonnegative(), fromSeq: z.number().int().nonnegative(),
    target: nativeSessionRefSchema.nullable(), applied: z.boolean(),
    plan: z.object({ repo: z.string(), current: z.string(), merged: z.string(), paths: z.array(z.string()), conflicts: z.array(z.string()) }).strict(),
  }).strict().optional(),
  turns: z.array(turnEntrySchema).optional(),
  delegation: delegationSchema.optional(),
  /**
   * A branch or in-session switch to this Harness: the DSH history in `[fromSeq, throughSeq)` goes to the Harness as a
   * transcript in its session instructions, rebuilt from the session on every open, since no native session carries it.
   */
  carry: carrySchema.optional(),
  /** Sequence boundary established by `/clear` so a later Harness switch never revives cleared history. */
  clearedThroughSeq: z.number().int().nonnegative().optional(),
  /** Snapshot of the previous Harness before an in-session switch, restored if the user switches back before sending. */
  stashed: stashedHarnessSchema.optional(),
  /** Ids of other registered projects whose directories the Harness may use beside `cwd`; resolved on every open. */
  linked: z.array(z.string().min(1)).optional(),
  /** Absolute directories outside the registered projects, picked for this session alone. */
  linkedPaths: z.array(z.string().min(1)).optional(),
}).strict().refine(value => !value.nativeRef || value.nativeRef.harnessId === value.harness, 'Harness identity mismatch');
export type Binding = z.infer<typeof bindingSchema>;
export const DISCUSSION_PERMISSION: Record<BuiltinExternalHarness, string> = { antigravity: 'plan', pi: 'plan', opencode: 'plan', workbuddy: 'plan', devin: 'ask', codex: 'read-only', 'claude-code': 'plan' };
const nativeDelegationSchema = z.object({
  version: z.literal(1), sessionId: z.string().min(1), harness: z.literal('dsh'), cwd: z.string().min(1), locked: z.boolean(), delegation: delegationSchema,
}).strict();
/** An explicit native choice must survive a reopen without becoming an external Harness binding. */
const nativeSelectionSchema = z.object({
  version: z.literal(1), sessionId: z.string().min(1), harness: z.literal('dsh'), locked: z.literal(false), delegation: z.never().optional(),
  managedBy: z.string().min(1).optional(),
  stashed: stashedHarnessSchema.optional(),
  clearedThroughSeq: z.number().int().nonnegative().optional(),
  linked: z.array(z.string().min(1)).optional(),
  linkedPaths: z.array(z.string().min(1)).optional(),
}).strict();
export type NativeSelection = z.infer<typeof nativeSelectionSchema>;
const storedBindingSchema = z.union([bindingSchema, nativeDelegationSchema, nativeSelectionSchema]);
type StoredBinding = z.infer<typeof storedBindingSchema>;
export type DelegatedBinding = (Omit<Binding, 'delegation'> & { delegation: Delegation }) | z.infer<typeof nativeDelegationSchema>;

/** Last model / thinking picked per Harness; seeds the next session that binds to that Harness. */
const rememberedModelSchema = z.object({ model: harnessModelRefSchema.optional(), thinking: harnessThinkingOptionIdSchema.optional() }).strict();
export type RememberedHarnessDefaults = z.infer<typeof rememberedModelSchema>;
const defaultsSchema = z.object({
  /** Harness the user picked last; new sessions start bound to it ('dsh' = native, nothing to bind). */
  harness: z.string().regex(HARNESS_SELECTION_PATTERN).optional(),
}).catchall(rememberedModelSchema);
export type HarnessDefaults = { harness?: string } & Record<string, RememberedHarnessDefaults | string | undefined>;
export const rememberedDefaults = (defaults: HarnessDefaults, harness: string): RememberedHarnessDefaults | undefined =>
  harness === 'harness' ? undefined : defaults[harness] as RememberedHarnessDefaults | undefined;

const pushedQuotasSchema = z.record(z.string(), z.object({ account: z.string(), windows: z.array(quotaWindowSchema) }));

/** One atomically replaced sidecar per DSH session; no credentials or transcript copies. */
export class Bindings {
  private readonly locks = new Map<string, Promise<unknown>>();
  constructor(private readonly root: string) {}
  private path(id: string): string { return join(this.root, `${createHash('sha256').update(id).digest('hex')}.json`); }
  private async stored(id: string): Promise<StoredBinding | undefined> {
    let text: string;
    try { text = await readFile(this.path(id), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
    const binding = storedBindingSchema.parse(JSON.parse(text));
    if (binding.sessionId !== id) throw new Error('Stored DSH session identity mismatch');
    return binding;
  }
  async read(id: string): Promise<Binding | undefined> {
    const binding = await this.stored(id);
    return !binding || binding.harness === 'dsh' ? undefined : binding as Binding;
  }
  async readDelegated(id: string): Promise<DelegatedBinding | undefined> {
    const binding = await this.stored(id);
    return binding?.delegation ? binding as DelegatedBinding : undefined;
  }
  async isNative(id: string): Promise<boolean> {
    return (await this.stored(id))?.harness === 'dsh';
  }
  async readNativeSelection(id: string): Promise<NativeSelection | undefined> {
    const stored = await this.stored(id);
    return stored?.harness === 'dsh' && !stored.delegation ? stored as NativeSelection : undefined;
  }
  /** Callers hold serial(sessionId), just as for an external Harness choice. */
  async managedOwner(id: string): Promise<string | undefined> {
    const stored = await this.stored(id);
    return stored && 'managedBy' in stored ? stored.managedBy : undefined;
  }
  async writeNativeSelection(sessionId: string, managedBy?: string, extra?: Pick<NativeSelection, 'stashed' | 'clearedThroughSeq' | 'linked' | 'linkedPaths'>): Promise<void> {
    await this.save(this.path(sessionId), nativeSelectionSchema.parse({
      version: 1, sessionId, harness: 'dsh', locked: false, managedBy,
      ...(extra?.stashed ? { stashed: extra.stashed } : {}),
      ...(extra?.clearedThroughSeq !== undefined ? { clearedThroughSeq: extra.clearedThroughSeq } : {}),
      ...(extra?.linked?.length ? { linked: extra.linked } : {}),
      ...(extra?.linkedPaths?.length ? { linkedPaths: extra.linkedPaths } : {}),
    }));
  }
  /** Callers that can race with native delegation creation must hold serial(sessionId). */
  async write(binding: Binding): Promise<void> {
    const data = bindingSchema.parse(binding);
    // read() hides native records; only an ordinary native choice may be replaced by a manual Harness switch.
    const current = await this.stored(data.sessionId);
    if (current?.harness === 'dsh' && current.delegation) throw new Error('DSH 原生委派会话不能绑定外部 Harness');
    await this.save(this.path(data.sessionId), data);
  }
  async writeDelegated(binding: DelegatedBinding): Promise<void> {
    const data = storedBindingSchema.parse(binding);
    if (!data.delegation) throw new Error('Missing delegation metadata');
    await this.save(this.path(data.sessionId), data);
  }
  async readDefaults(): Promise<HarnessDefaults> {
    try { return defaultsSchema.parse(JSON.parse(await readFile(join(this.root, 'defaults.json'), 'utf8'))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
  }
  async writeDefaults(defaults: HarnessDefaults): Promise<void> {
    await this.save(join(this.root, 'defaults.json'), defaultsSchema.parse(defaults));
  }
  /** Subagent sessions the user removed: their turns are refused and their catalog rows stay hidden. */
  async readRemoved(): Promise<string[]> {
    try { return z.array(z.string()).parse(JSON.parse(await readFile(join(this.root, 'removed-subagents.json'), 'utf8'))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }
  async writeRemoved(ids: readonly string[]): Promise<void> {
    await this.save(join(this.root, 'removed-subagents.json'), [...ids]);
  }
  /** The windows a Harness's sessions last pushed for `account`; a damaged file reads as none, since the next push rewrites it. */
  async readPushedQuota(harness: string, account: string): Promise<QuotaWindow[] | undefined> {
    const saved = (await this.pushedQuotas())[harness];
    return saved?.account === account ? saved.windows : undefined;
  }
  async savePushedQuota(harness: string, account: string, windows: readonly QuotaWindow[]): Promise<void> {
    await this.serial('pushed-quotas', async () => {
      const all = await this.pushedQuotas(), known = all[harness]?.account === account ? all[harness].windows : [];
      all[harness] = { account, windows: [...known.filter(old => !windows.some(window => window.id === old.id)), ...windows] };
      await this.save(join(this.root, 'pushed-quotas.json'), all);
    });
  }
  private async pushedQuotas(): Promise<z.infer<typeof pushedQuotasSchema>> {
    try { return pushedQuotasSchema.parse(JSON.parse(await readFile(join(this.root, 'pushed-quotas.json'), 'utf8'))); }
    catch { return {}; }
  }
  async workflows() {
    try { return z.array(flowRow).parse(JSON.parse(await readFile(join(this.root, 'workflows.json'), 'utf8'))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }
  async saveWorkflows(rows: z.infer<typeof flowRow>[]) { await this.save(join(this.root, 'workflows.json'), rows); }

  async reports(id: string) {
    try { return z.array(reportSchema).parse(JSON.parse(await readFile(this.path(id) + '.reports', 'utf8'))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }

  async record(id: string, report: z.infer<typeof reportSchema>) {
    await this.serial('report:' + id, async () => {
      const history = await this.reports(id);
      history.push(reportSchema.parse(report));
      await this.save(this.path(id) + '.reports', history.slice(-200));
    });
  }

  private async save(path: string, data: unknown): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, `${JSON.stringify(data)}\n`, { mode: 0o600, flag: 'wx', flush: true });
      await rename(temp, path);
    } finally { await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  }
  async remove(id: string): Promise<void> {
    await unlink(this.path(id)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
  async serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(id);
    const current = (async () => { await previous?.catch(() => {}); return work(); })();
    this.locks.set(id, current);
    try { return await current; } finally { if (this.locks.get(id) === current) this.locks.delete(id); }
  }
}
