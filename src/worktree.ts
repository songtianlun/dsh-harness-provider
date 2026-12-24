import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
// Snapshot commits are plumbing objects; they must not depend on the user's git identity.
const identity = { GIT_AUTHOR_NAME: 'DSH', GIT_AUTHOR_EMAIL: 'dsh@localhost', GIT_COMMITTER_NAME: 'DSH', GIT_COMMITTER_EMAIL: 'dsh@localhost' };
async function git(cwd: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, ...args], { env: { ...process.env, ...identity, ...env }, maxBuffer: 256 * 1024 * 1024 });
  return stdout.trim();
}
/** The raw output: a patch can hold text in any encoding, which a UTF-8 round trip would rewrite. */
async function bytes(cwd: string, args: string[]): Promise<Buffer> {
  return (await run('git', ['-C', cwd, ...args], { env: { ...process.env, ...identity }, maxBuffer: 256 * 1024 * 1024, encoding: 'buffer' })).stdout;
}

/** Where a delegated session works: `path` is checked out at `base`, a snapshot of `repo`'s working tree. */
export type Worktree = { repo: string; path: string; base: string };

/** Commits the working tree (tracked changes and non-ignored new files) without touching the real index. */
async function snapshot(dir: string): Promise<string> {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-worktree-'));
  const env = { GIT_INDEX_FILE: join(temp, 'index') };
  try {
    const head = await git(dir, ['rev-parse', '--verify', '-q', 'HEAD']).catch(() => '');
    // Starting from the real index keeps its stat cache, so unchanged files are not rehashed.
    await copyFile(resolve(dir, await git(dir, ['rev-parse', '--git-path', 'index'])), env.GIT_INDEX_FILE).catch(() => {});
    await git(dir, ['add', '-A', '--', '.'], env);
    const tree = await git(dir, ['write-tree'], env);
    return await git(dir, ['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', 'DSH delegation snapshot']);
  } finally { await rm(temp, { recursive: true, force: true }); }
}

/** Only registered checkout roots qualify. A .git file alone could also be a submodule. */
export async function mainWorktreePath(cwd: string): Promise<string | undefined> {
  try {
    if (!(await stat(join(cwd, '.git'))).isFile()) return;
    const list = await git(cwd, ['worktree', 'list', '--porcelain', '-z']);
    const [main, ...linked] = list.split('\0\0').map(record => record.split('\0', 1)[0]);
    if (main.startsWith('worktree ') && linked.includes(`worktree ${cwd}`)) return await realpath(main.slice(9));
  } catch { /* Keep unavailable or stale workspaces selectable without guessing their parent. */ }
}

/** Whether `cwd` is inside a git repository, so an isolated worktree can be created. */
export async function isGitRepo(cwd: string): Promise<boolean> {
  try { await git(await realpath(cwd), ['rev-parse', '--show-toplevel']); return true; } catch { return false; }
}

/** Checks out a snapshot of `cwd`'s repository at `path`; returns the worktree and the matching subdirectory to work in. */
export async function createWorktree(cwd: string, path: string): Promise<Worktree & { cwd: string }> {
  const real = await realpath(cwd);
  const repo = await git(real, ['rev-parse', '--show-toplevel']).catch(() => { throw new Error('工作目录不是 git 仓库，无法使用独立 worktree'); });
  const base = await snapshot(repo);
  // A retry after a crash finds the previous attempt at the same path.
  await removeWorktree({ repo, path, base });
  // The ref keeps the base reachable even if the delegated session rewrites its own history.
  await git(repo, ['update-ref', `refs/dsh-worktrees/${basename(path)}`, base]);
  await git(repo, ['worktree', 'add', '--detach', path, base]);
  return { repo, path, base, cwd: join(path, relative(repo, real)) };
}

/** The worktree's content now, as a tree id: equal ids mean nothing in the checkout changed in between. */
export async function worktreeContent(worktree: Worktree): Promise<string> {
  return git(worktree.path, ['rev-parse', `${await snapshot(worktree.path)}^{tree}`]);
}

/** Compare the exact reviewed tree against dispatch, even if the child committed its changes. */
export async function reviewWorktree(worktree: Worktree, tree: string) {
  const args = ['diff', '--no-ext-diff', '--no-textconv', '--no-color'];
  const [stat, patch] = await Promise.all([
    git(worktree.repo, [...args, '--stat', '--stat-count=30', worktree.base, tree, '--']),
    bytes(worktree.repo, [...args, worktree.base, tree, '--']),
  ]);
  const ours = await snapshot(worktree.repo);
  const theirs = await git(worktree.repo, ['commit-tree', tree, '-p', worktree.base, '-m', 'DSH review']);
  // Keep review and feedback available even on older Git versions without --merge-base.
  const plan = await mergePlan(worktree, ours, theirs).catch(() => undefined);
  return { conflicts: plan?.conflicts, stat, diff: patch.subarray(0, 200000).toString(), truncated: patch.length > 200000 };
}

/** Whether the worktree's content differs from its base, including commits the session made. */
export async function worktreeChanged(worktree: Worktree): Promise<boolean> {
  const [now, base] = await Promise.all([snapshot(worktree.path), git(worktree.repo, ['rev-parse', `${worktree.base}^{tree}`])]);
  return await git(worktree.path, ['rev-parse', `${now}^{tree}`]) !== base;
}

async function mergePlan(worktree: Worktree, ours: string, theirs: string) {
  let output: string;
  try { output = await git(worktree.repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', `--merge-base=${worktree.base}`, ours, theirs]); }
  catch (error) {
    const failure = error as { code?: number; stdout?: string };
    if (failure.code !== 1 || failure.stdout === undefined) throw error;
    return { conflicts: failure.stdout.trim().split('\n').slice(1).filter(Boolean), merged: '' };
  }
  return { merged: output.split('\n')[0]!, conflicts: [] };
}

/**
 * Applies the worktree's changes to the repository's working tree as uncommitted edits, merged three-way against
 * the user's own changes since the worktree was made. Returns the conflicting paths; on conflict nothing is applied.
 */
export async function mergeWorktree(worktree: Worktree, expectedTree?: string): Promise<string[]> {
  const [theirs, ours] = [await snapshot(worktree.path), await snapshot(worktree.repo)];
  // Only the reviewed side must be unchanged; the user's own edits since are merged three-way like any others.
  if (expectedTree && await git(worktree.repo, ['rev-parse', theirs + '^{tree}']) !== expectedTree) throw new Error('队友目录已变化，请重新审阅');
  const { conflicts, merged } = await mergePlan(worktree, ours, theirs);
  if (conflicts.length) return conflicts;
  const temp = await mkdtemp(join(tmpdir(), 'dsh-worktree-'));
  try {
    const patch = join(temp, 'changes.patch'), diff = await bytes(worktree.repo, ['diff', '--binary', ours, merged]);
    await writeFile(patch, diff);
    // All-or-nothing: a file the user edits after the snapshot fails the whole apply.
    if (diff.length) await git(worktree.repo, ['apply', '--binary', patch]);
  } finally { await rm(temp, { recursive: true, force: true }); }
  return [];
}

/** New files the ignore rules keep out of the checkout's snapshot, which removing it deletes; a fresh checkout has none of its own. */
export async function ignoredFiles(worktree: Worktree): Promise<string[]> {
  return (await git(worktree.path, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory'])).split('\n').filter(Boolean);
}

export async function removeWorktree(worktree: Worktree): Promise<void> {
  await git(worktree.repo, ['worktree', 'remove', '--force', worktree.path]).catch(() => {});
  await rm(worktree.path, { recursive: true, force: true });
  await git(worktree.repo, ['worktree', 'prune']);
  await git(worktree.repo, ['update-ref', '-d', `refs/dsh-worktrees/${basename(worktree.path)}`]).catch(() => {});
}
