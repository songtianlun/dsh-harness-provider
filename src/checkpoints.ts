import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const identity = { GIT_AUTHOR_NAME: 'DSH', GIT_AUTHOR_EMAIL: 'dsh@localhost', GIT_COMMITTER_NAME: 'DSH', GIT_COMMITTER_EMAIL: 'dsh@localhost' };
async function git(cwd: string, args: string[], env: Record<string, string> = {}, raw = false): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, ...args], { env: { ...process.env, ...identity, ...env }, maxBuffer: 256 * 1024 * 1024 });
  return raw ? stdout : stdout.trim();
}
export type Checkpoint = { repo: string; commit: string };
export type RestoreFileStat = { path: string; added: number; removed: number; binary: boolean; status: 'M' | 'A' | 'D' };
export type RestorePlan = { repo: string; current: string; merged: string; paths: string[]; conflicts: string[]; stats?: RestoreFileStat[] };
export const repository = (cwd: string): Promise<string> => git(cwd, ['rev-parse', '--show-toplevel']);

const stores = new Map<string, Promise<string>>();
async function snapshotStore(repo: string): Promise<string> {
  const store = join(await git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'dsh-checkpoints.git');
  const existing = stores.get(store);
  if (existing) return existing;
  const opening = (async () => {
    await git(repo, ['init', '--bare', '--quiet', `--object-format=${await git(repo, ['rev-parse', '--show-object-format'])}`, store]);
    const refs = (await git(repo, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/dsh/checkpoints/'])).split('\n').filter(Boolean).map(line => line.split(' ') as [string, string]);
    if (refs.length) {
      // Keep legacy hashes readable, without copying the project's entire commit history.
      await git(store, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--depth=1', repo, ...refs.map(([, ref]) => `${ref}:${ref}`)]);
      for (const [commit, ref] of refs) {
        await git(store, ['cat-file', '-e', `${commit}^{tree}`]);
        await git(repo, ['update-ref', '-d', ref, commit]);
      }
    }
    return store;
  })();
  stores.set(store, opening);
  try { return await opening; }
  catch (cause) { stores.delete(store); throw cause; }
}

async function snapshotCommit(store: string, tree: string, retain?: string): Promise<string> {
  // Parentless commits with fixed metadata deduplicate snapshots by file content.
  const commit = await git(store, ['commit-tree', tree, '-m', 'DSH checkpoint'], { GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z' });
  if (retain !== undefined) await git(store, ['update-ref', `refs/dsh/checkpoints/${tree}`, commit]);
  return commit;
}

/** Snapshots tracked and non-ignored files without changing the user's index. */
export async function checkpoint(cwd: string, retain?: string): Promise<Checkpoint> {
  const repo = await repository(cwd);
  const store = await snapshotStore(repo);
  const temp = await mkdtemp(join(tmpdir(), 'dsh-checkpoint-'));
  const env = { GIT_INDEX_FILE: join(temp, 'index'), GIT_OBJECT_DIRECTORY: join(store, 'objects') };
  try {
    const srcIndex = resolve(repo, await git(repo, ['rev-parse', '--git-path', 'index']));
    const copied = await copyFile(srcIndex, env.GIT_INDEX_FILE).then(() => true, cause => {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
      return false;
    });
    if (copied) {
      // Backdate the copied index slightly so edits within the same timestamp window trigger Git's racy-git content check without re-hashing the whole repo.
      const srcStat = await stat(srcIndex).catch(() => undefined);
      const backdated = Math.min(Date.now() / 1000 - 2, srcStat ? srcStat.mtimeMs / 1000 - 1 : Date.now() / 1000 - 2);
      await utimes(env.GIT_INDEX_FILE, backdated, backdated).catch(() => {});
    }
    await git(repo, ['add', '-A', '--', '.'], env);
    const tree = await git(repo, ['write-tree'], env);
    const commit = await snapshotCommit(store, tree, retain);
    return { repo, commit };
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export async function checkpointChanges(before: Checkpoint, after: Checkpoint) {
  if (before.repo !== after.repo) return null;
  return computeStats(await snapshotStore(before.repo), before.commit, after.commit);
}

async function computeStats(store: string, from: string, to: string): Promise<RestoreFileStat[]> {
  const [statusRaw, numstatRaw] = await Promise.all([
    git(store, ['diff', '--no-renames', '--name-status', '-z', from, to], {}, true),
    git(store, ['diff', '--no-renames', '--numstat', '-z', from, to], {}, true),
  ]);
  const statuses = new Map<string, 'M' | 'A' | 'D'>();
  const statusTokens = statusRaw.split('\0');
  for (let i = 0; i + 1 < statusTokens.length; i += 2) {
    const code = statusTokens[i]!, path = statusTokens[i + 1]!;
    if (!path) continue;
    statuses.set(path, code.startsWith('A') ? 'A' : code.startsWith('D') ? 'D' : 'M');
  }
  const stats: RestoreFileStat[] = [];
  for (const entry of numstatRaw.split('\0')) {
    if (!entry) continue;
    const [a, r, ...rest] = entry.split('\t');
    const path = rest.join('\t');
    if (!path) continue;
    const binary = a === '-' || r === '-';
    stats.push({ path, added: binary ? 0 : Number(a) || 0, removed: binary ? 0 : Number(r) || 0, binary, status: statuses.get(path) ?? 'M' });
  }
  return stats;
}

/** Undo each completed turn in reverse order, preserving changes that do not conflict. */
export async function previewRestore(cwd: string, turns: Array<{ before: Checkpoint; after: Checkpoint }>, retain?: string): Promise<RestorePlan> {
  const current = await checkpoint(cwd, retain === undefined ? undefined : `${retain}:current`);
  const store = await snapshotStore(current.repo);
  let merged = current.commit;
  for (const { before, after } of [...turns].reverse()) {
    if (before.repo !== current.repo || after.repo !== current.repo) throw new Error('检查点所属仓库与当前工作区不同');
    try {
      const tree = (await git(store, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', `--merge-base=${after.commit}`, merged, before.commit], {}, true)).split('\0')[0]!;
      merged = await snapshotCommit(store, tree, retain);
    } catch (cause) {
      const failure = cause as { code?: number; stdout?: string };
      if (failure.code !== 1 || failure.stdout === undefined) throw cause;
      return { repo: current.repo, current: current.commit, merged, paths: [], conflicts: failure.stdout.split('\0').slice(1).filter(Boolean), stats: [] };
    }
  }
  const stats = await computeStats(store, current.commit, merged);
  return { repo: current.repo, current: current.commit, merged, paths: stats.map(item => item.path), conflicts: [], stats };
}

export async function restorePosition(cwd: string, plan: RestorePlan): Promise<'before' | 'after' | 'changed'> {
  const current = await checkpoint(cwd);
  if (current.repo !== plan.repo) return 'changed';
  const store = await snapshotStore(current.repo);
  const [tree, beforeTree, afterTree] = await Promise.all([
    git(store, ['rev-parse', `${current.commit}^{tree}`]),
    git(store, ['rev-parse', `${plan.current}^{tree}`]),
    git(store, ['rev-parse', `${plan.merged}^{tree}`]),
  ]);
  if (tree === beforeTree) return 'before';
  return tree === afterTree ? 'after' : 'changed';
}

export async function restoreDiff(plan: RestorePlan): Promise<{ diff: string; truncated: boolean }> {
  const diff = await git(await snapshotStore(plan.repo), ['diff', '--no-ext-diff', '--no-textconv', plan.current, plan.merged], {}, true);
  return { diff: diff.slice(0, 100_000), truncated: diff.length > 100_000 };
}

/** Apply only the reviewed diff, and fail if the workspace changed since the preview unless already verified. */
export async function applyRestore(cwd: string, plan: RestorePlan, options?: { verified?: boolean }): Promise<void> {
  if (plan.conflicts.length) throw new Error(`存在冲突：${plan.conflicts.join('、')}`);
  const store = await snapshotStore(plan.repo);
  if (!options?.verified) {
    const current = await checkpoint(cwd);
    const [currentTree, planTree] = await Promise.all([
      git(store, ['rev-parse', `${current.commit}^{tree}`]),
      git(store, ['rev-parse', `${plan.current}^{tree}`]),
    ]);
    if (current.repo !== plan.repo || currentTree !== planTree) throw new Error('工作区已变化，请重新预览');
  }
  const temp = await mkdtemp(join(tmpdir(), 'dsh-restore-'));
  try {
    const patch = join(temp, 'changes.patch');
    const diff = await git(store, ['diff', '--no-ext-diff', '--no-textconv', '--binary', plan.current, plan.merged], {}, true);
    if (diff) { await writeFile(patch, diff); await git(plan.repo, ['apply', '--binary', patch]); }
  } finally { await rm(temp, { recursive: true, force: true }); }
}
