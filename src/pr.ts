import { execFile } from 'child_process';
import { existsSync } from 'fs';
import * as os from 'os';
import { git, log } from './git';
import { isProtected } from './names';

/**
 * How the local branch relates to the pull request, proven by commits, never by name alone.
 * same:   the branch points at the PR's head commit.
 * older:  the branch's commit is one of the PR's commits; the PR has moved on since.
 * ahead:  the branch has the PR's head and commits of its own on top.
 * branch: GitHub matched the PR by this branch's own name.
 */
export type Relation = 'same' | 'older' | 'ahead' | 'branch';

export interface PullRequest {
  number: number;
  url: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  title: string;
  headRefName: string;
  baseRefName: string;
  relation: Relation;
  /** For "older": commits on GitHub after this branch's. For "ahead": commits only here. */
  distance: number;
}

const FIELDS = 'number,url,state,isDraft,title,headRefName,baseRefName,headRefOid';
const TTL = 5 * 60 * 1000;

const cache = new Map<string, { at: number; pr?: PullRequest }>();
const inflight = new Map<string, Promise<PullRequest | undefined>>();

/**
 * Where gh is. A window started from the Dock has none of a shell's PATH, so plain
 * `gh` is not found however well it works in a terminal; the places Homebrew and the
 * installers put it are tried before giving up. Not finding it is never final either:
 * it is tried again ten minutes later, so installing gh does not need a restart.
 */
const ghPlaces = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh', `${os.homedir()}/.local/bin/gh`];
let ghAt: string | undefined;
let ghMissingSince = 0;
const ghRetry = 10 * 60 * 1000;

function run(cmd: string, cwd: string, args: string[]): Promise<{ out?: string; missing: boolean }> {
  return new Promise(resolve => {
    execFile(cmd, args, {
      cwd, timeout: 15_000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' }
    }, (err, stdout) => {
      const missing = !!err && (err as any).code === 'ENOENT';
      resolve({ out: err ? undefined : stdout.toString(), missing });
    });
  });
}

async function gh(cwd: string, args: string[]): Promise<string | undefined> {
  if (!ghAt && ghMissingSince && Date.now() - ghMissingSince < ghRetry) { return undefined; }

  const first = await run(ghAt ?? 'gh', cwd, args);
  if (!first.missing) { ghMissingSince = 0; return first.out; }

  for (const place of ghPlaces) {
    if (!existsSync(place)) { continue; }
    const again = await run(place, cwd, args);
    if (again.missing) { continue; }
    ghAt = place;
    ghMissingSince = 0;
    log.appendLine(`  gh found at ${place}`);
    return again.out;
  }

  ghAt = undefined;
  if (!ghMissingSince) { log.appendLine('  gh is not on PATH; pull requests cannot be read'); }
  ghMissingSince = Date.now();
  return undefined;
}

interface Raw {
  number: number; url: string; state: PullRequest['state']; isDraft: boolean; title: string;
  headRefName: string; baseRefName: string; headRefOid: string;
}

function parse(json: string | undefined): Raw | undefined {
  if (!json) { return undefined; }
  try {
    const value = JSON.parse(json);
    const pr = Array.isArray(value) ? value[0] : value;
    return pr && typeof pr.number === 'number' ? pr as Raw : undefined;
  } catch { return undefined; }
}

function make(raw: Raw, relation: Relation, distance = 0): PullRequest {
  const { headRefOid: _ignored, ...rest } = raw;
  return { ...rest, relation, distance };
}

/** The PR number a local branch name carries: pr-2468, pr2484, pr-2206-review. */
export function numberFromName(branch: string): number | undefined {
  const m = /(?:^|\/)pr-?(\d+)(?:\b|-|$)/i.exec(branch);
  return m ? parseInt(m[1], 10) : undefined;
}

/**
 * Work out from commits how a branch tip relates to a pull request, or say it does not.
 * `prCommits` is the PR's commit list, oldest first.
 */
export function relate(tip: string, headOid: string, prCommits: string[], headIsAncestor: boolean, extra: number):
  { relation: Relation; distance: number } | undefined {
  if (tip === headOid) { return { relation: 'same', distance: 0 }; }
  const at = prCommits.indexOf(tip);
  if (at >= 0) { return { relation: 'older', distance: prCommits.length - 1 - at }; }
  if (headIsAncestor) { return { relation: 'ahead', distance: extra }; }
  return undefined;
}

export function cachedPullRequest(root: string, branch: string): PullRequest | undefined {
  return cache.get(`${root}\u0000${branch}`)?.pr;
}

async function checkByCommits(root: string, branch: string, tip: string, n: number): Promise<PullRequest | undefined> {
  const raw = parse(await gh(root, ['pr', 'view', String(n), '--json', FIELDS]));
  if (!raw) { return undefined; }
  if (tip === raw.headRefOid) { return make(raw, 'same'); }

  const oids = (await gh(root, ['pr', 'view', String(n), '--json', 'commits', '--jq', '.commits[].oid']) ?? '')
    .split('\n').map(l => l.trim()).filter(Boolean);

  const ancestor = (await git(root, ['merge-base', '--is-ancestor', raw.headRefOid, branch], { allowFail: true })).code === 0;
  const extra = ancestor
    ? parseInt((await git(root, ['rev-list', '--count', `${raw.headRefOid}..${branch}`], { allowFail: true })).stdout.trim(), 10) || 0
    : 0;

  const found = relate(tip, raw.headRefOid, oids, ancestor, extra);
  return found ? make(raw, found.relation, found.distance) : undefined;
}

/**
 * The pull request behind a branch, asked of GitHub through the gh CLI.
 * 1. GitHub's own match by the branch's name.
 * 2. A number in a local name like pr-2468, accepted only when the commits prove it.
 * 3. A PR whose head is exactly this branch's commit, never tried for protected
 *    branches, whose tip is often another PR's merge commit.
 */
export function findPullRequest(root: string, branch: string, force = false): Promise<PullRequest | undefined> {
  const key = `${root}\u0000${branch}`;
  const hit = cache.get(key);
  if (!force && hit && Date.now() - hit.at < TTL) { return Promise.resolve(hit.pr); }
  const running = inflight.get(key);
  if (running) { return running; }

  const work = (async (): Promise<PullRequest | undefined> => {
    const tip = (await git(root, ['rev-parse', branch], { allowFail: true })).stdout.trim();
    let pr: PullRequest | undefined;

    const byName = parse(await gh(root, ['pr', 'view', branch, '--json', FIELDS]));
    if (byName && byName.headRefName === branch) {
      pr = make(byName, byName.headRefOid === tip ? 'same' : 'branch');
    }

    const n = pr ? undefined : numberFromName(branch);
    if (n && tip) { pr = await checkByCommits(root, branch, tip, n); }

    if (!pr && tip && !isProtected(branch, root)) {
      const list = await gh(root, ['pr', 'list', '--state', 'all', '--search', tip, '--limit', '5', '--json', FIELDS]);
      try {
        const exact = (JSON.parse(list ?? '[]') as Raw[]).find(p => p.headRefOid === tip);
        if (exact) { pr = make(exact, 'same'); }
      } catch { /* nothing usable */ }
    }

    cache.set(key, { at: Date.now(), pr });
    log.appendLine(pr ? `  ${branch} -> PR #${pr.number} (${pr.relation}${pr.distance ? ' ' + pr.distance : ''})` : `  ${branch} -> no PR`);
    return pr;
  })();

  inflight.set(key, work);
  void work.finally(() => inflight.delete(key));
  return work;
}

export function stateWord(pr: PullRequest): string {
  if (pr.isDraft && pr.state === 'OPEN') { return 'Draft'; }
  return pr.state === 'OPEN' ? 'Open' : pr.state === 'MERGED' ? 'Merged' : 'Closed';
}

/** One plain sentence on how this branch relates to the pull request. */
export function relationSentence(pr: PullRequest, branch: string): string {
  const s = (n: number) => (n === 1 ? '' : 's');
  switch (pr.relation) {
    case 'same': return `${branch} is the same code as this pull request.`;
    case 'older': return `${branch} is an older copy. The pull request has ${pr.distance} newer commit${s(pr.distance)} on GitHub.`;
    case 'ahead': return `${branch} has this pull request plus ${pr.distance} commit${s(pr.distance)} that are only here.`;
    default: return `GitHub links ${branch} to this pull request by its name.`;
  }
}
