import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorktree, mergeWorktree, removeWorktree, worktreeChanged } from '../dist/worktree.js';

const run = promisify(execFile);
const git = async (cwd, ...args) => (await run('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args])).stdout.trim();
async function repository(root) {
  const repo = join(root, 'repo');
  await mkdir(join(repo, 'sub'), { recursive: true });
  await git(repo, 'init', '-q');
  await writeFile(join(repo, 'a.txt'), 'one\ntwo\nthree\nfour\nfive\n');
  await writeFile(join(repo, 'sub', 'keep.txt'), 'keep\n');
  await writeFile(join(repo, '.gitignore'), 'ignored.txt\n');
  await git(repo, 'add', '-A'); await git(repo, 'commit', '-q', '-m', 'init');
  return realpath(repo);
}

test('a worktree starts from uncommitted work and merges back three-way as uncommitted edits; conflicts apply nothing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-worktree-test-'));
  try {
    const repo = await repository(root);
    await writeFile(join(repo, 'a.txt'), 'one-user\ntwo\nthree\nfour\nfive\n');
    await writeFile(join(repo, 'new.txt'), 'untracked\n');
    await writeFile(join(repo, 'ignored.txt'), 'secret\n');
    await git(repo, 'add', 'new.txt');
    const head = await git(repo, 'rev-parse', 'HEAD'), staged = await git(repo, 'diff', '--cached', '--name-only');
    const worktree = await createWorktree(join(repo, 'sub'), join(root, 'worktrees', 'session-a'));
    assert.equal(worktree.cwd, join(root, 'worktrees', 'session-a', 'sub'), 'the Harness works in the matching subdirectory');
    assert.equal(await readFile(join(worktree.path, 'a.txt'), 'utf8'), 'one-user\ntwo\nthree\nfour\nfive\n');
    assert.ok(existsSync(join(worktree.path, 'new.txt')));
    assert.ok(!existsSync(join(worktree.path, 'ignored.txt')), 'ignored files stay out of the snapshot');
    assert.equal(await worktreeChanged(worktree), false);
    // The delegated session commits one edit and leaves others uncommitted; the user keeps working meanwhile.
    await writeFile(join(worktree.path, 'a.txt'), 'one-user\ntwo\nthree\nfour\nfive-child\n');
    await git(worktree.path, 'commit', '-q', '-am', 'child');
    await writeFile(join(worktree.path, 'child.txt'), 'from child\n');
    // Text Git diffs as text but that is not UTF-8 (Latin-1 "café") must arrive byte for byte.
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    await writeFile(join(worktree.path, 'latin1.txt'), latin1);
    await rm(join(worktree.path, 'new.txt'));
    assert.equal(await worktreeChanged(worktree), true);
    await writeFile(join(repo, 'a.txt'), 'one-user\ntwo\nthree-user\nfour\nfive\n');
    assert.deepEqual(await mergeWorktree(worktree), []);
    assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'one-user\ntwo\nthree-user\nfour\nfive-child\n');
    assert.equal(await readFile(join(repo, 'child.txt'), 'utf8'), 'from child\n');
    assert.deepEqual(await readFile(join(repo, 'latin1.txt')), latin1);
    assert.ok(!existsSync(join(repo, 'new.txt')));
    assert.equal(await git(repo, 'rev-parse', 'HEAD'), head, 'merging creates no commit');
    assert.equal(await git(repo, 'diff', '--cached', '--name-only'), staged, 'the user index is untouched');
    await removeWorktree(worktree);
    assert.ok(!existsSync(worktree.path));
    assert.equal((await git(repo, 'worktree', 'list')).split('\n').length, 1);
    assert.equal(await git(repo, 'for-each-ref', 'refs/dsh-worktrees'), '');

    const conflicting = await createWorktree(repo, join(root, 'worktrees', 'session-b'));
    await writeFile(join(conflicting.path, 'a.txt'), 'one-child\ntwo\nthree-user\nfour\nfive-child\n');
    await writeFile(join(conflicting.path, 'other.txt'), 'other\n');
    await writeFile(join(repo, 'a.txt'), 'one-again\ntwo\nthree-user\nfour\nfive-child\n');
    assert.deepEqual(await mergeWorktree(conflicting), ['a.txt']);
    assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'one-again\ntwo\nthree-user\nfour\nfive-child\n');
    assert.ok(!existsSync(join(repo, 'other.txt')), 'a conflict applies none of the changes');
    assert.ok(existsSync(conflicting.path), 'the worktree is kept for the user to resolve');

    const plain = join(root, 'plain');
    await mkdir(plain);
    await assert.rejects(createWorktree(plain, join(root, 'worktrees', 'session-c')), /不是 git 仓库/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('审阅只展示相对派发时的改动，含提交和新文件，不改暂存区', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = await repository(root);
  await writeFile(join(repo, 'original.txt'), 'mine');
  const wt = await createWorktree(repo, join(root, 'child'));
  await writeFile(join(wt.path, 'a.txt'), 'changed\n');
  await git(wt.path, 'commit', '-qam', 'change');
  await writeFile(join(wt.path, 'new.txt'), 'new\n');
  const { reviewWorktree, worktreeContent } = await import('../dist/worktree.js');
  const review = await reviewWorktree(wt, await worktreeContent(wt));
  assert.match(review.diff, /\+changed/);
  assert.match(review.diff, /\+new/);
  assert.doesNotMatch(review.diff, /original.txt/);
  assert.match(review.stat, /2 files changed/);
  assert.equal(await git(repo, 'diff', '--cached'), '');
});

test('审阅预测冲突；预览后主目录的无关改动照常三方合并，冲突时不应用', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-preflight-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = await repository(root);
  const wt = await createWorktree(repo, join(root, 'child'));
  await writeFile(join(wt.path, 'a.txt'), 'child\n');
  const { reviewWorktree, worktreeContent } = await import('../dist/worktree.js');
  const tree = await worktreeContent(wt);
  const original = await reviewWorktree(wt, tree);
  assert.deepEqual(original.conflicts, []);
  await writeFile(join(repo, 'a.txt'), 'parent\n');
  const preview = await reviewWorktree(wt, tree);
  assert.deepEqual(preview.conflicts, ['a.txt']);
  assert.deepEqual(await mergeWorktree(wt, tree), ['a.txt']);
  assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'parent\n');
  // The user's unrelated edit after review does not block the merge.
  await writeFile(join(repo, 'a.txt'), 'one\ntwo\nthree\nfour\nfive\n');
  await writeFile(join(repo, 'other.txt'), 'local');
  assert.deepEqual(await mergeWorktree(wt, tree), []);
  assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'child\n');
  assert.equal(await readFile(join(repo, 'other.txt'), 'utf8'), 'local');
  // A teammate change after review is refused.
  await writeFile(join(wt.path, 'a.txt'), 'later\n');
  await assert.rejects(mergeWorktree(wt, tree), /队友目录已变化/);
});
