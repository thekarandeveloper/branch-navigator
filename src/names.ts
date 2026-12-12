import * as vscode from 'vscode';
import { git } from './git';
import { Repo } from './repo';

export function cfg(root?: string) {
  return vscode.workspace.getConfiguration('branchNavigator', root ? vscode.Uri.file(root) : undefined);
}

export function globToRegExp(glob: string): RegExp {
  return new RegExp('^' + glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
}

export function isProtected(name: string, root?: string): boolean {
  return (cfg(root).get<string[]>('protectedBranches') ?? []).some(p => globToRegExp(p).test(name));
}

export interface Folder { prefix: string; count: number; /** Newest commit date of any branch inside, unix seconds. */ latest: number; }

/**
 * The folders that sit one level below what has been typed so far.
 * Typing nothing gives the top level; typing "alex/" gives what is inside it;
 * typing "kar" gives the top level folders that start with those letters.
 */
export function foldersAt(branches: { name: string; date?: number }[], typed: string): Folder[] {
  const cut = typed.lastIndexOf('/') + 1;
  const base = typed.slice(0, cut);
  const partial = typed.slice(cut).toLowerCase();

  const counts = new Map<string, number>();
  const latest = new Map<string, number>();
  for (const b of branches) {
    if (!b.name.startsWith(base)) { continue; }
    const rest = b.name.slice(base.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) { continue; }
    const head = rest.slice(0, slash);
    if (partial && !head.toLowerCase().startsWith(partial)) { continue; }
    const prefix = base + head + '/';
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    latest.set(prefix, Math.max(latest.get(prefix) ?? 0, b.date ?? 0));
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([prefix, count]) => ({ prefix, count, latest: latest.get(prefix) ?? 0 }));
}

/**
 * True while a name is only half typed, so nothing should be said about it yet.
 * "design/" is on its way to "design/home", not a mistake worth a red line.
 */
export function isHalfTyped(name: string): boolean {
  return name.endsWith('/') || name.endsWith('-') || name.endsWith('_') || name.includes('//');
}

/**
 * Every reason a name must be refused that can be seen without asking git.
 * Kept separate, and synchronous, so a dialog can judge each keystroke as it is
 * typed: a process spawned per letter is what makes a list flicker.
 * The ref path clash is the one git only reports after it has already failed.
 */
export function validateLocal(name: string, repo: Repo): string | undefined {
  const c = cfg(repo.root);
  if (!name) { return undefined; }

  if (/\s/.test(name)) { return 'A branch name cannot contain spaces.'; }
  if (name.endsWith('/')) { return 'A branch name cannot end with a slash.'; }
  if (name.includes('//')) { return 'Two slashes together leave an empty folder.'; }

  if (c.get<boolean>('lowercase') && name !== name.toLowerCase()) {
    return 'This project keeps branch names in lower case.';
  }

  const max = c.get<number>('maxLength') ?? 100;
  if (name.length > max) { return `Too long: ${name.length} characters, the limit is ${max}.`; }

  const pattern = c.get<string>('validationPattern');
  if (pattern) {
    try { if (!new RegExp(pattern).test(name)) { return `Branch names here must match ${pattern}.`; } }
    catch { /* a broken pattern is the setting's fault, not the name's */ }
  }

  if (isProtected(name, repo.root)) { return `"${name}" is a protected branch.`; }

  if (repo.locals.some(b => b.name === name)) { return `Branch "${name}" already exists.`; }

  const onRemote = repo.remoteBranches.find(b => b.name === name);
  if (onRemote) { return `"${name}" already exists on ${onRemote.remote}. Check it out instead.`; }

  // Refs are files on disk, so "fix" and "fix/login" cannot both be branches.
  for (const other of [...repo.locals, ...repo.remoteBranches].map(b => b.name)) {
    if (other === name) { continue; }
    if (name.startsWith(other + '/')) { return `"${other}" is a branch, so nothing can live inside "${other}/".`; }
    if (other.startsWith(name + '/')) { return `"${other}" exists, so "${name}" cannot be a branch as well.`; }
  }

  return undefined;
}

/** The last word on a name: every local check, then git's own. */
export async function validate(name: string, repo: Repo): Promise<string | undefined> {
  const local = validateLocal(name, repo);
  if (local || !name) { return local; }
  return gitRefusal(name, repo);
}

/** Git's own verdict on a name, the one check that needs a process. */
export async function gitRefusal(name: string, repo: Repo): Promise<string | undefined> {
  const ok = await git(repo.root, ['check-ref-format', '--branch', name], { allowFail: true });
  return ok.code === 0 ? undefined : 'Git will not accept this name.';
}
