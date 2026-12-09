import type { Branch, Repo } from './repo';

/** One branch as the sidebar board draws it. Short keys: hundreds of these cross to the webview. */
export interface BoardBranch {
  /** Name a person reads: "fix/login". */
  n: string;
  /** What git is given: "fix/login" or "origin/fix/login". */
  r: string;
  k: 'l' | 'r';
  /** Current branch. */
  c?: 1;
  /** Ahead / behind its upstream. */
  a?: number;
  b?: number;
  /** Local only: 1 tracked, 0 never pushed, 2 its remote branch was deleted. */
  u?: 0 | 1 | 2;
  /** Remote only: a local branch of the same name exists. */
  h?: 1;
  /** Commit date, unix seconds. */
  d: number;
  /** Last commit subject and author, for the tooltip. */
  s: string;
  w: string;
}

export interface BoardRepo {
  root: string;
  label: string;
  head?: string;
  detached?: string;
  changes: number;
  conflicts: number;
  ahead: number;
  behind: number;
  tracked: boolean;
  hasRemote: boolean;
  busy: boolean;
  operation?: string;
  pr?: { number: number; state: string; older: boolean };
  locals: BoardBranch[];
  remotes: { name: string; branches: BoardBranch[] }[];
  favs: string[];
  recent: string[];
}

export interface BoardState {
  /** The workspace's name, the board's only heading. */
  workspace?: string;
  active?: string;
  repos: BoardRepo[];
}

function row(repo: Repo, b: Branch): BoardBranch {
  const out: BoardBranch = { n: b.name, r: b.ref, k: b.kind === 'local' ? 'l' : 'r', d: b.date, s: b.subject, w: b.author };
  if (b.current) { out.c = 1; }
  if (b.ahead) { out.a = b.ahead; }
  if (b.behind) { out.b = b.behind; }
  if (b.kind === 'local') { out.u = b.gone ? 2 : b.upstream ? 1 : 0; }
  else if (repo.locals.some(l => l.name === b.name)) { out.h = 1; }
  return out;
}

export function boardRepo(repo: Repo, extra: { busy: boolean; favs: string[]; pr?: BoardRepo['pr'] }): BoardRepo {
  const remotes = repo.remotes.map(name => ({
    name,
    branches: repo.remoteBranches.filter(b => b.remote === name && b.name !== 'HEAD').map(b => row(repo, b))
  }));
  const current = repo.locals.find(b => b.current);
  return {
    root: repo.root,
    label: repo.label,
    head: repo.head,
    detached: repo.detachedAt,
    changes: repo.dirty + repo.staged,
    conflicts: repo.conflicts,
    ahead: repo.ahead,
    behind: repo.behind,
    tracked: !!current?.upstream && !current.gone,
    hasRemote: repo.remotes.length > 0,
    busy: extra.busy,
    operation: repo.operation,
    pr: extra.pr,
    locals: repo.locals.map(b => row(repo, b)),
    remotes,
    favs: extra.favs.filter(f => repo.locals.some(l => l.name === f)),
    recent: repo.recent.filter(r => repo.locals.some(l => l.name === r))
  };
}

/** What one folder level holds: sub-folders with their size and newest date, and the branches sitting right here. */
export function level<T extends { n: string; d: number }>(branches: T[], path: string[]):
  { folders: { name: string; count: number; latest: number }[]; leaves: T[] } {
  const prefix = path.length ? path.join('/') + '/' : '';
  const folders = new Map<string, { count: number; latest: number }>();
  const leaves: T[] = [];
  for (const b of branches) {
    if (!b.n.startsWith(prefix)) { continue; }
    const rest = b.n.slice(prefix.length);
    const cut = rest.indexOf('/');
    if (cut < 0) { leaves.push(b); continue; }
    const name = rest.slice(0, cut);
    const f = folders.get(name) ?? { count: 0, latest: 0 };
    f.count++;
    f.latest = Math.max(f.latest, b.d);
    folders.set(name, f);
  }
  return {
    folders: [...folders.entries()].map(([name, f]) => ({ name, ...f })).sort((a, b) => a.name.localeCompare(b.name)),
    leaves: leaves.sort((a, b) => b.d - a.d)
  };
}
