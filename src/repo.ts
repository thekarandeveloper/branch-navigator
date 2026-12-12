import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { git, gitLines } from './git';

export interface Branch {
  kind: 'local' | 'remote';
  /** What git is given: "fix/login" or "origin/fix/login". */
  ref: string;
  /** What a person reads: "fix/login" for both. */
  name: string;
  remote?: string;
  current: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  gone: boolean;
  date: number;
  sha: string;
  subject: string;
  author: string;
}

export interface Repo {
  root: string;
  label: string;
  head?: string;
  detachedAt?: string;
  ahead: number;
  behind: number;
  dirty: number;
  staged: number;
  conflicts: number;
  upstream?: string;
  remotes: string[];
  defaultBase: string;
  locals: Branch[];
  remoteBranches: Branch[];
  /** Branch names most recently checked out, newest first, current one left out. */
  recent: string[];
  /** Newest modification time among uncommitted files, in ms. 0 when the tree is clean. */
  lastChange: number;
  operation?: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';
  error?: string;
}

const SEP = '\u001f';
const FMT = ['%(refname:short)', '%(upstream:short)', '%(upstream:track)', '%(committerdate:unix)',
  '%(HEAD)', '%(objectname:short)', '%(authorname)', '%(contents:subject)'].join(SEP);

function num(s?: string): number { return s ? parseInt(s, 10) || 0 : 0; }

function track(s: string): { ahead: number; behind: number; gone: boolean } {
  if (!s) { return { ahead: 0, behind: 0, gone: false }; }
  if (s.includes('gone')) { return { ahead: 0, behind: 0, gone: true }; }
  return { ahead: num(/ahead (\d+)/.exec(s)?.[1]), behind: num(/behind (\d+)/.exec(s)?.[1]), gone: false };
}

function parse(line: string, kind: 'local' | 'remote'): Branch | undefined {
  const [ref, upstream, trackStr, date, headMark, sha, author, subject] = line.split(SEP);
  if (!ref || /\/HEAD$/.test(ref)) { return undefined; }
  const t = track(trackStr || '');
  if (kind === 'local') {
    return {
      kind, ref, name: ref, current: headMark === '*', upstream: upstream || undefined,
      ahead: t.ahead, behind: t.behind, gone: t.gone, date: num(date), sha: sha || '',
      author: author || '', subject: subject || ''
    };
  }
  const slash = ref.indexOf('/');
  return {
    kind, ref, name: ref.slice(slash + 1), remote: ref.slice(0, slash), current: false,
    ahead: 0, behind: 0, gone: false, date: num(date), sha: sha || '',
    author: author || '', subject: subject || ''
  };
}

/** The branches checked out lately, read from HEAD's reflog the way the IDE does. */
async function readRecent(root: string, live: Set<string>, current: string | undefined, want: number): Promise<string[]> {
  const r = await git(root, ['reflog', 'show', '--format=%gs', '-n', '200', 'HEAD'], { allowFail: true });
  const seen: string[] = [];
  for (const line of r.stdout.split('\n')) {
    const m = /^checkout: moving from (.+?) to (.+)$/.exec(line.trim());
    if (!m) { continue; }
    for (const candidate of [m[2], m[1]]) {
      if (candidate === current || !live.has(candidate) || seen.includes(candidate)) { continue; }
      seen.push(candidate);
      if (seen.length >= want) { return seen; }
    }
  }
  return seen;
}

async function readOperation(root: string): Promise<Repo['operation']> {
  const dir = (await git(root, ['rev-parse', '--git-dir'], { allowFail: true })).stdout.trim();
  if (!dir) { return undefined; }
  const base = path.isAbsolute(dir) ? dir : path.join(root, dir);
  const probe = async (name: string) => {
    try { await vscode.workspace.fs.stat(vscode.Uri.file(path.join(base, name))); return true; }
    catch { return false; }
  };
  if (await probe('MERGE_HEAD')) { return 'merge'; }
  if ((await probe('rebase-merge')) || (await probe('rebase-apply'))) { return 'rebase'; }
  if (await probe('CHERRY_PICK_HEAD')) { return 'cherry-pick'; }
  if (await probe('REVERT_HEAD')) { return 'revert'; }
  if (await probe('BISECT_LOG')) { return 'bisect'; }
  return undefined;
}

export async function readRepo(root: string, label: string): Promise<Repo> {
  const repo: Repo = {
    root, label, ahead: 0, behind: 0, dirty: 0, staged: 0, conflicts: 0,
    remotes: [], defaultBase: 'main', locals: [], remoteBranches: [], recent: [], lastChange: 0
  };

  try {
    const [headRaw, remotes, localRaw, remoteRaw, status] = await Promise.all([
      git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true }),
      gitLines(root, ['remote']),
      gitLines(root, ['for-each-ref', `--format=${FMT}`, '--sort=-committerdate', 'refs/heads']),
      gitLines(root, ['for-each-ref', `--format=${FMT}`, '--sort=-committerdate', 'refs/remotes']),
      git(root, ['status', '--porcelain=v1'], { allowFail: true })
    ]);

    const head = headRaw.stdout.trim();
    if (head && head !== 'HEAD') { repo.head = head; }
    else { repo.detachedAt = (await git(root, ['rev-parse', '--short', 'HEAD'], { allowFail: true })).stdout.trim(); }

    repo.remotes = remotes;

    for (const line of localRaw) {
      const b = parse(line, 'local');
      if (!b) { continue; }
      repo.locals.push(b);
      if (b.current) { repo.ahead = b.ahead; repo.behind = b.behind; repo.upstream = b.gone ? undefined : b.upstream; }
    }
    for (const line of remoteRaw) {
      const b = parse(line, 'remote');
      if (b) { repo.remoteBranches.push(b); }
    }

    const changedFiles: string[] = [];
    for (const line of status.stdout.split('\n')) {
      if (!line.trim()) { continue; }
      const x = line[0], y = line[1];
      const file = line.slice(3).split(' -> ').pop()!.replace(/^"|"$/g, '');
      if (changedFiles.length < 200) { changedFiles.push(file); }
      if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) { repo.conflicts++; continue; }
      if (x !== ' ' && x !== '?') { repo.staged++; }
      if (y !== ' ') { repo.dirty++; }
    }

    repo.lastChange = await newestChange(root, changedFiles);
    repo.defaultBase = await defaultBase(root, repo);

    const want = 5;
    repo.recent = await readRecent(root, new Set(repo.locals.map(b => b.name)), repo.head, want);
    repo.operation = await readOperation(root);
  } catch (e: any) {
    repo.error = e?.message ?? String(e);
  }
  return repo;
}

/** The latest time any of these files was written, so the window can open on the repository you last touched. */
async function newestChange(root: string, files: string[]): Promise<number> {
  const times = await Promise.all(files.map(async f => {
    try { return (await fs.stat(path.join(root, f))).mtimeMs; } catch { return 0; }
  }));
  return times.reduce((a, b) => Math.max(a, b), 0);
}

async function defaultBase(root: string, repo: Repo): Promise<string> {
  const sym = await git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { allowFail: true });
  const found = sym.stdout.trim();
  if (found) { return found.replace(/^origin\//, ''); }
  const init = (await git(root, ['config', '--get', 'init.defaultBranch'], { allowFail: true })).stdout.trim();
  const names = new Set([...repo.locals.map(b => b.name), ...repo.remoteBranches.map(b => b.name)]);
  for (const candidate of [init, 'main', 'master', 'develop']) {
    if (candidate && names.has(candidate)) { return candidate; }
  }
  return repo.head ?? 'main';
}

export async function discover(): Promise<{ root: string; label: string }[]> {
  const roots = new Set<string>();
  try {
    const ext = vscode.extensions.getExtension<any>('vscode.git');
    if (ext) {
      const api = (ext.isActive ? ext.exports : await ext.activate()).getAPI(1);
      for (const r of api.repositories ?? []) { roots.add(r.rootUri.fsPath); }
    }
  } catch { /* the scan below covers us */ }

  if (roots.size === 0) {
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const top = (await git(folder.uri.fsPath, ['rev-parse', '--show-toplevel'], { allowFail: true })).stdout.trim();
      if (top) { roots.add(top); }
    }
  }

  return [...roots].sort().map(root => ({ root, label: labelFor(root) }));
}

/**
 * What a repository is called in the status bar, the popup and the pane.
 * A repository nested inside a workspace folder carries that folder's name first,
 * so "02-Platforms/01-iOS" in two products reads as "02-Sakhi/02-Platforms/01-iOS"
 * and "03-Plate/02-Platforms/01-App", never as the same two words twice.
 */
export function labelFor(root: string): string {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const owner = folders.find(f => root === f.uri.fsPath || root.startsWith(f.uri.fsPath + path.sep));
  if (!owner) { return path.basename(root); }
  if (root === owner.uri.fsPath) { return owner.name; }
  const inside = path.relative(owner.uri.fsPath, root).split(path.sep).join('/');
  return `${owner.name}/${inside}`;
}
