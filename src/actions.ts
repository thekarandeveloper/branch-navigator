import * as path from 'path';
import * as vscode from 'vscode';
import { ContentProvider } from './content';
import { git, log } from './git';
import { cfg, isProtected } from './names';
import { Branch, Repo } from './repo';

export interface Host {
  repos(): Repo[];
  refresh(root?: string): Promise<void>;
  content: ContentProvider;
}

/* ------------------------------------------------------------------- busy */

const busyRoots = new Map<string, number>();
const busyEmitter = new vscode.EventEmitter<void>();

/** Fires whenever a repository starts or stops talking to its remote. */
export const onDidChangeBusy = busyEmitter.event;

/** True while a fetch, pull, push, update or sync is running in this repository. */
export function isBusy(root: string): boolean {
  return (busyRoots.get(root) ?? 0) > 0;
}

async function whileBusy<T>(roots: string[], run: () => Promise<T>): Promise<T> {
  for (const r of roots) { busyRoots.set(r, (busyRoots.get(r) ?? 0) + 1); }
  busyEmitter.fire();
  try {
    return await run();
  } finally {
    for (const r of roots) {
      const left = (busyRoots.get(r) ?? 1) - 1;
      if (left > 0) { busyRoots.set(r, left); } else { busyRoots.delete(r); }
    }
    busyEmitter.fire();
  }
}

const progress = <T>(title: string, run: () => Promise<T>) =>
  vscode.window.withProgress({ location: vscode.ProgressLocation.SourceControl, title }, run);

function hasChanges(repo: Repo): boolean {
  return repo.dirty + repo.staged + repo.conflicts > 0;
}

function fail(what: string, e: unknown): void {
  const message = e instanceof Error ? e.message : String(e);
  log.appendLine(`  ${what} failed: ${message}`);
  void vscode.window.showErrorMessage(`${what} failed. ${message.split('\n')[0]}`);
}

async function blockedByOperation(repo: Repo): Promise<boolean> {
  if (!repo.operation) { return false; }
  void vscode.window.showWarningMessage(
    `${repo.label} is in the middle of a ${repo.operation}. Finish or abort it first.`
  );
  return true;
}

/* ------------------------------------------------------------------ checkout */

/**
 * Checkout the way the IDE does it: try it plainly, and only when local changes
 * are in the way offer to park them (smart checkout) or throw them away (force).
 */
async function checkoutNow(host: Host, repo: Repo, branch: Branch): Promise<void> {
  if (branch.kind === 'local' && branch.current) { return; }
  if (await blockedByOperation(repo)) { return; }

  const name = branch.name;
  const local = repo.locals.find(b => b.name === name);
  const args = branch.kind === 'local' || local
    ? ['switch', name]
    : ['switch', '--track', '-c', name, branch.ref];

  const first = await progress(`Checking out ${name}`, () => git(repo.root, args, { allowFail: true }));

  if (first.code !== 0 && /would be overwritten|local changes|Please commit|cannot be resolved/i.test(first.stderr)) {
    const smart = 'Smart Checkout';
    const force = 'Force Checkout';
    const answer = await vscode.window.showWarningMessage(
      `Your local changes would be overwritten by checking out ${name}.`,
      {
        modal: true,
        detail: 'Smart Checkout stashes your changes, switches, then restores them. Force Checkout throws them away and cannot be undone.'
      },
      smart, force
    );
    if (!answer) { return; }

    if (answer === force) {
      const forced = await progress(`Forcing checkout of ${name}`,
        () => git(repo.root, [...args, '--force'], { allowFail: true }));
      if (forced.code !== 0) { fail('Force checkout', new Error(forced.stderr)); }
    } else {
      await smartCheckout(repo, name, args);
    }
  } else if (first.code !== 0) {
    fail('Checkout', new Error(first.stderr));
  }

  await host.refresh(repo.root);
}

async function smartCheckout(repo: Repo, name: string, args: string[]): Promise<void> {
  const label = `Branch Navigator: smart checkout to ${name}`;
  await progress(`Smart checkout to ${name}`, async () => {
    const stashed = await git(repo.root, ['stash', 'push', '--include-untracked', '-m', label], { allowFail: true });
    if (stashed.code !== 0) { fail('Stashing your changes', new Error(stashed.stderr)); return; }

    const switched = await git(repo.root, args, { allowFail: true });
    if (switched.code !== 0) {
      await git(repo.root, ['stash', 'pop'], { allowFail: true });
      fail('Checkout', new Error(switched.stderr));
      return;
    }

    const restored = await git(repo.root, ['stash', 'pop'], { allowFail: true });
    if (restored.code !== 0) {
      void vscode.window.showWarningMessage(
        `You are on ${name}, but your changes did not restore cleanly. They are safe in the stash named "${label}".`
      );
    }
  });
}

/* ------------------------------------------------------------------ create */

/**
 * The exact git command a new branch is made with. Always --no-track: a branch that
 * inherits the base as its upstream is how a plain push from it reaches main.
 */
export function createArgs(name: string, from: string, checkoutAfter: boolean): string[] {
  return checkoutAfter
    ? ['switch', '-c', name, '--no-track', from]
    : ['branch', '--no-track', name, from];
}

export function legacyCreateArgs(name: string, from: string, checkoutAfter: boolean): string[] {
  return checkoutAfter
    ? ['checkout', '-b', name, '--no-track', from]
    : ['branch', '--no-track', name, from];
}

export interface CreateOptions {
  name: string;
  /** What the branch starts from, e.g. "main" or "origin/main". */
  base: string;
  checkoutAfter: boolean;
}

async function createBranchNow(host: Host, repo: Repo, options: CreateOptions): Promise<boolean> {
  const { name, base, checkoutAfter } = options;
  if (isProtected(name, repo.root)) {
    void vscode.window.showErrorMessage(`"${name}" is a protected branch and was not created.`);
    return false;
  }
  if (await blockedByOperation(repo)) { return false; }

  const c = cfg(repo.root);

  const made = await progress(`Creating ${name}`, async () => {
    let from = base;

    if (c.get<boolean>('fetchBaseBeforeBranching')) {
      const remoteBase = base.includes('/') && repo.remotes.includes(base.split('/')[0])
        ? { remote: base.split('/')[0], short: base.slice(base.indexOf('/') + 1) }
        : repo.remoteBranches.find(b => b.name === base)
          ? { remote: repo.remoteBranches.find(b => b.name === base)!.remote!, short: base }
          : undefined;

      if (remoteBase) {
        const fetched = await git(repo.root, ['fetch', remoteBase.remote, remoteBase.short], { allowFail: true });
        if (fetched.code === 0) { from = `${remoteBase.remote}/${remoteBase.short}`; }
        else { log.appendLine(`  could not fetch ${remoteBase.remote}/${remoteBase.short}, branching from the local copy`); }
      }
    }

    const r = await git(repo.root, createArgs(name, from, checkoutAfter), { allowFail: true });
    if (r.code !== 0) {
      // git older than 2.23 has no switch
      const retry = await git(repo.root, legacyCreateArgs(name, from, checkoutAfter), { allowFail: true });
      if (retry.code !== 0) { fail('Creating the branch', new Error(retry.stderr || r.stderr)); return false; }
    }

    // Read it back: if git set an upstream anyway, take it off before anyone can push.
    const upstream = await git(repo.root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${name}@{upstream}`], { allowFail: true });
    const tracked = upstream.stdout.trim();
    if (tracked) {
      await git(repo.root, ['branch', '--unset-upstream', name], { allowFail: true });
      log.appendLine(`  removed inherited upstream ${tracked} from ${name}`);
    }
    return true;
  });

  // One refresh at the end: the status bar moves from the old branch to the new one in a single step.
  await host.refresh(repo.root);
  return !!made;
}

/* ------------------------------------------------------------- integrating */

export async function checkoutAndRebase(host: Host, repo: Repo, branch: Branch): Promise<void> {
  const onto = repo.head;
  if (!onto) { return; }
  if (await blockedByOperation(repo)) { return; }

  await checkout(host, repo, branch);
  const fresh = host.repos().find(r => r.root === repo.root);
  if (fresh?.head !== branch.name) { return; }

  await runRebase(host, repo, branch.name, onto);
}

export async function rebaseCurrentOnto(host: Host, repo: Repo, branch: Branch): Promise<void> {
  if (!repo.head) { return; }
  if (await blockedByOperation(repo)) { return; }
  await runRebase(host, repo, repo.head, branch.ref);
}

async function runRebase(host: Host, repo: Repo, what: string, onto: string): Promise<void> {
  let stashed = false;
  const live = host.repos().find(r => r.root === repo.root) ?? repo;

  if (hasChanges(live)) {
    const park = 'Stash and Rebase';
    const answer = await vscode.window.showWarningMessage(
      `Rebase ${what} onto ${onto}?`,
      { modal: true, detail: 'You have uncommitted changes. They will be stashed first and restored when the rebase finishes.' },
      park
    );
    if (answer !== park) { return; }
    const r = await git(repo.root, ['stash', 'push', '--include-untracked', '-m', `Branch Navigator: before rebase onto ${onto}`], { allowFail: true });
    if (r.code !== 0) { fail('Stashing your changes', new Error(r.stderr)); return; }
    stashed = true;
  }

  const result = await progress(`Rebasing ${what} onto ${onto}`,
    () => git(repo.root, ['rebase', onto], { allowFail: true }));

  if (result.code !== 0) {
    void vscode.window.showWarningMessage(
      `The rebase stopped on a conflict. Resolve it, then continue or abort.${stashed ? ' Your changes are still in the stash.' : ''}`,
      'Abort Rebase'
    ).then(async answer => {
      if (answer === 'Abort Rebase') {
        await git(repo.root, ['rebase', '--abort'], { allowFail: true });
        await host.refresh(repo.root);
      }
    });
  } else if (stashed) {
    const restored = await git(repo.root, ['stash', 'pop'], { allowFail: true });
    if (restored.code !== 0) {
      void vscode.window.showWarningMessage('The rebase finished, but your changes did not restore cleanly. They are safe in the stash.');
    }
  }

  await host.refresh(repo.root);
}

export async function mergeIntoCurrent(host: Host, repo: Repo, branch: Branch): Promise<void> {
  if (!repo.head) { return; }
  if (await blockedByOperation(repo)) { return; }

  const plain = 'Merge';
  const noFf = 'Merge, Always a Commit';
  const squash = 'Squash and Merge';
  const answer = await vscode.window.showInformationMessage(
    `Merge ${branch.name} into ${repo.head}?`,
    { modal: true, detail: 'Always a Commit is --no-ff. Squash brings the changes in as one uncommitted change set.' },
    plain, noFf, squash
  );
  if (!answer) { return; }

  const args = answer === noFf ? ['merge', '--no-ff', branch.ref]
    : answer === squash ? ['merge', '--squash', branch.ref]
      : ['merge', branch.ref];

  const r = await progress(`Merging ${branch.name}`, () => git(repo.root, args, { allowFail: true }));
  if (r.code !== 0) {
    void vscode.window.showWarningMessage(`The merge stopped on a conflict. Resolve the files, then commit.`, 'Abort Merge')
      .then(async pick => {
        if (pick === 'Abort Merge') {
          await git(repo.root, ['merge', '--abort'], { allowFail: true });
          await host.refresh(repo.root);
        }
      });
  }
  await host.refresh(repo.root);
}

/** Fast-forward a branch from its upstream. The current one is pulled, others are updated in place. */
async function updateNow(host: Host, repo: Repo, branch: Branch): Promise<void> {
  const local = repo.locals.find(b => b.name === branch.name);
  if (!local?.upstream || local.gone) {
    void vscode.window.showWarningMessage(`${branch.name} has no upstream to update from.`);
    return;
  }
  if (await blockedByOperation(repo)) { return; }

  const remote = local.upstream.slice(0, local.upstream.indexOf('/'));
  const remoteBranch = local.upstream.slice(local.upstream.indexOf('/') + 1);

  const r = await progress(`Updating ${branch.name}`, async () => {
    if (local.current) {
      return git(repo.root, ['pull', '--ff-only', remote, remoteBranch], { allowFail: true });
    }
    await git(repo.root, ['fetch', remote, remoteBranch], { allowFail: true });
    return git(repo.root, ['fetch', '.', `${local.upstream}:${local.name}`], { allowFail: true });
  });

  if (r.code !== 0) {
    void vscode.window.showWarningMessage(
      `${branch.name} cannot be fast-forwarded from ${local.upstream}. It has commits of its own, so rebase or merge instead.`
    );
  }
  await host.refresh(repo.root);
}

async function pushNow(host: Host, repo: Repo, branch?: Branch): Promise<void> {
  const local = branch?.kind === 'local' ? branch : repo.locals.find(b => b.current);
  if (!local) { return; }
  if (!repo.remotes.length) {
    void vscode.window.showWarningMessage(`${repo.label} has no remote to push to.`);
    return;
  }

  const remote = local.upstream ? local.upstream.slice(0, local.upstream.indexOf('/')) : repo.remotes[0];
  const fresh = repo.locals.find(b => b.name === local.name) ?? local;

  if (!fresh.upstream) {
    const go = 'Push and Set Upstream';
    const answer = await vscode.window.showInformationMessage(
      `${local.name} is not on ${remote} yet.`,
      { modal: true, detail: `It will be pushed to ${remote}/${local.name} and will track that branch and no other.` },
      go
    );
    if (answer !== go) { return; }
  } else if (fresh.behind > 0) {
    void vscode.window.showWarningMessage(
      `${local.name} is ${fresh.behind} commit${fresh.behind === 1 ? '' : 's'} behind ${fresh.upstream}. Update it first, then push.`
    );
    return;
  }

  const r = await progress(`Pushing ${local.name} to ${remote}`, () =>
    git(repo.root, ['push', '--set-upstream', remote, `refs/heads/${local.name}:refs/heads/${local.name}`], { allowFail: true }));

  if (r.code !== 0) { fail('Push', new Error(r.stderr)); }
  await host.refresh(repo.root);
}

/** Pull then push, the way the status bar arrows read. */
async function syncNow(host: Host, repo: Repo): Promise<void> {
  const current = repo.locals.find(b => b.current);
  if (!current) { return; }
  if (!current.upstream || current.gone) { await push(host, repo, current); return; }
  if (await blockedByOperation(repo)) { return; }

  const remote = current.upstream.slice(0, current.upstream.indexOf('/'));
  const remoteBranch = current.upstream.slice(current.upstream.indexOf('/') + 1);

  await progress(`Syncing ${current.name}`, async () => {
    if (current.behind) {
      let pulled = await git(repo.root, ['pull', '--ff-only', remote, remoteBranch], { allowFail: true });

      if (pulled.code !== 0) {
        const rebase = 'Pull with Rebase';
        const merge = 'Pull with Merge';
        const answer = await vscode.window.showWarningMessage(
          `${current.name} and ${current.upstream} have both moved on.`,
          {
            modal: true,
            detail: `${current.ahead} commit${current.ahead === 1 ? '' : 's'} here, ${current.behind} there. Rebase replays yours on top. Merge keeps both sides and makes a merge commit.`
          },
          rebase, merge
        );
        if (!answer) { return; }
        pulled = await git(repo.root,
          ['pull', answer === rebase ? '--rebase' : '--no-rebase', remote, remoteBranch], { allowFail: true });
        if (pulled.code !== 0) {
          void vscode.window.showWarningMessage('The pull stopped on a conflict. Resolve the files, then continue.');
          return;
        }
      }
    }

    const pushed = await git(repo.root, ['push', remote, `refs/heads/${current.name}:refs/heads/${remoteBranch}`], { allowFail: true });
    if (pushed.code !== 0) { fail('Push', new Error(pushed.stderr)); }
  });

  await host.refresh(repo.root);
}

/* ------------------------------------------------------------------ editing */

export async function rename(host: Host, repo: Repo, branch: Branch, validate: (name: string) => Promise<string | undefined>): Promise<void> {
  if (isProtected(branch.name, repo.root)) {
    void vscode.window.showErrorMessage(`"${branch.name}" is protected and will not be renamed.`);
    return;
  }
  const next = await vscode.window.showInputBox({
    title: `Rename Branch "${branch.name}"`,
    prompt: branch.upstream
      ? `It tracks ${branch.upstream}. Renaming here leaves the remote branch as it is.`
      : 'This branch exists only on this machine.',
    value: branch.name,
    valueSelection: [branch.name.lastIndexOf('/') + 1, branch.name.length],
    validateInput: async value => (value.trim() === branch.name ? 'That is the name it already has.' : validate(value.trim()))
  });
  if (!next) { return; }

  const r = await git(repo.root, ['branch', '-m', branch.name, next.trim()], { allowFail: true });
  if (r.code !== 0) { fail('Rename', new Error(r.stderr)); }
  await host.refresh(repo.root);
}

export async function remove(host: Host, repo: Repo, branch: Branch): Promise<void> {
  if (isProtected(branch.name, repo.root)) {
    void vscode.window.showErrorMessage(`"${branch.name}" is protected and will not be deleted.`);
    return;
  }

  if (branch.kind === 'remote') {
    const go = 'Delete on Remote';
    const answer = await vscode.window.showWarningMessage(
      `Delete ${branch.ref}?`,
      { modal: true, detail: 'This removes the branch for everyone who uses this remote. It cannot be undone from here.' },
      go
    );
    if (answer !== go) { return; }
    const r = await git(repo.root, ['push', branch.remote!, '--delete', branch.name], { allowFail: true });
    if (r.code !== 0) { fail('Remote delete', new Error(r.stderr)); }
    await host.refresh(repo.root);
    return;
  }

  if (branch.current) {
    void vscode.window.showWarningMessage('You cannot delete the branch you are on. Check out another one first.');
    return;
  }

  const mergedOut = await git(repo.root, ['branch', '--merged', repo.defaultBase], { allowFail: true });
  const merged = mergedOut.stdout.split('\n').some(l => l.replace('*', '').trim() === branch.name);

  const detail = [
    merged ? `Merged into ${repo.defaultBase}.` : `Not merged into ${repo.defaultBase}.`,
    branch.upstream ? `Tracks ${branch.upstream}, which stays where it is.` : 'It exists only on this machine.',
    branch.ahead ? `${branch.ahead} commit${branch.ahead === 1 ? '' : 's'} on it are on no remote.` : ''
  ].filter(Boolean).join(' ');

  const answer = await vscode.window.showWarningMessage(
    `Delete branch "${branch.name}"?`, { modal: true, detail }, merged ? 'Delete' : 'Delete Anyway'
  );
  if (!answer) { return; }

  const r = await git(repo.root, ['branch', merged ? '-d' : '-D', branch.name], { allowFail: true });
  if (r.code !== 0) { fail('Delete', new Error(r.stderr)); }
  await host.refresh(repo.root);
}

/* ---------------------------------------------------------------- comparing */

export async function compareWithCurrent(host: Host, repo: Repo, branch: Branch): Promise<void> {
  const head = repo.head ?? 'HEAD';
  const [behind, ahead, stat] = await Promise.all([
    git(repo.root, ['log', '--oneline', '--no-decorate', `${head}..${branch.ref}`], { allowFail: true }),
    git(repo.root, ['log', '--oneline', '--no-decorate', `${branch.ref}..${head}`], { allowFail: true }),
    git(repo.root, ['diff', '--stat', `${head}...${branch.ref}`], { allowFail: true })
  ]);

  const onlyThere = behind.stdout.trim().split('\n').filter(Boolean);
  const onlyHere = ahead.stdout.trim().split('\n').filter(Boolean);

  const body = [
    `${branch.ref}  compared with  ${head}`,
    '',
    `On ${branch.ref} and not on ${head}  (${onlyThere.length})`,
    ...(onlyThere.length ? onlyThere.map(l => '    ' + l) : ['    nothing']),
    '',
    `On ${head} and not on ${branch.ref}  (${onlyHere.length})`,
    ...(onlyHere.length ? onlyHere.map(l => '    ' + l) : ['    nothing']),
    '',
    'Files that differ',
    ...(stat.stdout.trim() ? stat.stdout.trim().split('\n').map(l => '    ' + l) : ['    none']),
    ''
  ].join('\n');

  const uri = host.content.reportUri(`${branch.name} vs ${head}`, body);
  const doc = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(doc, { preview: true });
}

export async function diffWithWorkingTree(host: Host, repo: Repo, branch: Branch): Promise<void> {
  const r = await git(repo.root, ['diff', '--name-status', branch.ref], { allowFail: true });
  const rows = r.stdout.trim().split('\n').filter(Boolean).map(line => {
    const [statusCode, ...rest] = line.split('\t');
    return { statusCode, file: rest[rest.length - 1] };
  });

  if (!rows.length) {
    void vscode.window.showInformationMessage(`Your working tree is the same as ${branch.name}.`);
    return;
  }

  const words: Record<string, string> = { A: 'added here', D: 'deleted here', M: 'changed' };
  const picked = await vscode.window.showQuickPick(
    rows.map(row => ({
      label: `$(file) ${path.basename(row.file)}`,
      description: path.dirname(row.file) === '.' ? '' : path.dirname(row.file),
      detail: words[row.statusCode[0]] ?? row.statusCode,
      file: row.file
    })),
    { title: `${rows.length} files differ from ${branch.name}`, placeHolder: 'Pick a file to open the diff', matchOnDescription: true }
  );
  if (!picked) { return; }

  await vscode.commands.executeCommand(
    'vscode.diff',
    host.content.fileUri(repo.root, branch.ref, picked.file),
    vscode.Uri.file(path.join(repo.root, picked.file)),
    `${path.basename(picked.file)}  (${branch.name} ↔ working tree)`
  );
}

/* ------------------------------------------------------------------ fetching */

async function fetchNow(host: Host, repo: Repo): Promise<void> {
  await progress(`Fetching ${repo.label}`, () => git(repo.root, ['fetch', '--all', '--prune'], { allowFail: true }));
  await host.refresh(repo.root);
}

async function fetchAllNow(host: Host): Promise<void> {
  const repos = host.repos();
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Fetching' },
    async p => {
      for (const repo of repos) {
        p.report({ message: repo.label, increment: 100 / Math.max(repos.length, 1) });
        await git(repo.root, ['fetch', '--all', '--prune'], { allowFail: true });
      }
    });
  await host.refresh();
}

/** Branches whose upstream points at a differently named remote branch. */
export async function doctor(host: Host): Promise<void> {
  const wrong: { repo: Repo; branch: Branch; expected: string }[] = [];
  for (const repo of host.repos()) {
    for (const b of repo.locals) {
      if (!b.upstream || b.gone) { continue; }
      const remoteName = b.upstream.slice(b.upstream.indexOf('/') + 1);
      if (remoteName !== b.name) { wrong.push({ repo, branch: b, expected: remoteName }); }
    }
  }

  if (!wrong.length) {
    void vscode.window.showInformationMessage('Every branch tracks its own remote branch. Nothing to fix.');
    return;
  }

  const go = 'Unset Them';
  const answer = await vscode.window.showWarningMessage(
    `${wrong.length} branch${wrong.length === 1 ? '' : 'es'} track a remote branch of another name.`,
    {
      modal: true,
      detail: wrong.map(w => `${w.repo.label}: ${w.branch.name} tracks ${w.branch.upstream}, so a plain push writes to ${w.expected}.`).join('\n')
    },
    go
  );
  if (answer !== go) { return; }

  for (const w of wrong) {
    await git(w.repo.root, ['branch', '--unset-upstream', w.branch.name], { allowFail: true });
  }
  await host.refresh();
}

/* ------------------------------------------------- the busy-tracked versions */

export const createBranch = (host: Host, repo: Repo, options: CreateOptions) => whileBusy([repo.root], () => createBranchNow(host, repo, options));
export const checkout = (host: Host, repo: Repo, branch: Branch) => whileBusy([repo.root], () => checkoutNow(host, repo, branch));
export const update = (host: Host, repo: Repo, branch: Branch) => whileBusy([repo.root], () => updateNow(host, repo, branch));
export const push = (host: Host, repo: Repo, branch?: Branch) => whileBusy([repo.root], () => pushNow(host, repo, branch));
export const sync = (host: Host, repo: Repo) => whileBusy([repo.root], () => syncNow(host, repo));
export const fetch = (host: Host, repo: Repo) => whileBusy([repo.root], () => fetchNow(host, repo));
export const fetchAll = (host: Host) => whileBusy(host.repos().map(r => r.root), () => fetchAllNow(host));
