import * as path from 'path';
import * as vscode from 'vscode';
import * as actions from './actions';
import { ContentProvider, SCHEME } from './content';
import { Favorites } from './favorites';
import { git, log } from './git';
import { PullRequest, cachedPullRequest, findPullRequest, relationSentence, stateWord } from './pr';
import { validate } from './names';
import { branchActions, branchesPopup, newBranchDialog } from './popup';
import { Repo, discover, readRepo, labelFor } from './repo';
import { BranchNavigator } from './board';
import type { Branch } from './repo';

/** What a command receives when it is run on a branch or a repository. */
type BranchNode = { t: 'branch'; repo: Repo; branch: Branch };
type Node = BranchNode | { t: 'repo'; repo: Repo };

let repos: Repo[] = [];
let board: BranchNavigator | undefined;
let favs: Favorites;
let branchItem: vscode.StatusBarItem;
let syncItem: vscode.StatusBarItem;
let prItem: vscode.StatusBarItem;
/** The pull request the status bar is showing, so a click opens the right one. */
let shownPr: PullRequest | undefined;
let timer: NodeJS.Timeout | undefined;
/** The repository a file last changed in: typed, saved, opened, or written to disk by anything. */
let lastTouched: string | undefined;
/** A repository picked by hand in the popup or sidebar; it holds until the active editor changes. */
let picked: string | undefined;
const watchers: vscode.FileSystemWatcher[] = [];

const config = () => vscode.workspace.getConfiguration('branchNavigator');

async function reload(root?: string): Promise<void> {
  if (root) {
    const at = repos.findIndex(r => r.root === root);
    if (at >= 0) {
      repos[at] = await readRepo(root, repos[at].label);
      await favs.prune(root, new Set(repos[at].locals.map(b => b.name)));
      updateStatus();
      return;
    }
  }
  const found = await discover();
  for (const root of adopted) {
    if (!found.some(f => f.root === root)) { found.push({ root, label: labelFor(root) }); }
  }
  repos = await Promise.all(found.map(f => readRepo(f.root, f.label)));
  for (const repo of repos) { await favs.prune(repo.root, new Set(repo.locals.map(b => b.name))); }
  updateStatus();
  rewatch();
}

/**
 * Coalesce bursts of changes. Each repository that changed is remembered, so a
 * change in one is never dropped because another changed a moment later.
 */
const pending = new Set<string>();
let fullReload = false;
function schedule(root?: string) {
  if (root) { pending.add(root); } else { fullReload = true; }
  flush();
}

/** Run whatever is waiting, a moment from now. */
function flush() {
  if (timer) { clearTimeout(timer); }
  timer = setTimeout(async () => {
    // A repository in the middle of a checkout or create is left alone: git moves through
    // half-done states (new HEAD, upstream still set), and drawing each one makes the status
    // bar jump. The operation refreshes once when it is done.
    const roots = [...pending].filter(r => !actions.isBusy(r));
    for (const r of roots) { pending.delete(r); }
    const all = fullReload && !repos.some(r => actions.isBusy(r.root));
    if (all) { fullReload = false; pending.clear(); await reload(); return; }
    for (const r of roots) { await reload(r); }
  }, 350);
}

function rewatch() {
  while (watchers.length) { watchers.pop()?.dispose(); }
  for (const repo of repos) {
    const w = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(path.join(repo.root, '.git')),
        '{HEAD,ORIG_HEAD,packed-refs,MERGE_HEAD,REBASE_HEAD,CHERRY_PICK_HEAD,index,refs/**}')
    );
    const hit = () => schedule(repo.root);
    w.onDidChange(hit); w.onDidCreate(hit); w.onDidDelete(hit);
    watchers.push(w);
  }
}

function repoContaining(file: string): Repo | undefined {
  const inside = repos.filter(r => file === r.root || file.startsWith(r.root + path.sep));
  return inside.sort((a, b) => b.root.length - a.root.length)[0];
}

/** Each folder's git top level, asked once: "" when the folder is in no repository. */
const topLevels = new Map<string, string>();
/** Repositories found this way, kept across a full rescan. */
const adopted = new Set<string>();

/**
 * Make sure the repository of an opened file is known, even when VS Code's git panel never
 * picked it up: a file from outside the workspace, or a repository nested inside another.
 */
async function adoptRepoOf(file: string): Promise<void> {
  const dir = path.dirname(file);
  let top = topLevels.get(dir);
  if (top === undefined) {
    top = (await git(dir, ['rev-parse', '--show-toplevel'], { allowFail: true })).stdout.trim();
    topLevels.set(dir, top);
  }
  if (!top || repos.some(r => r.root === top)) { return; }
  adopted.add(top);
  repos.push(await readRepo(top, path.basename(top)));
  rewatch();
  updateStatus();
}

/** Folders whose churn says nothing about where you are working. */
const NOISE = /[\\/](\.git|node_modules|\.gradle|build|DerivedData|out|dist|\.next|\.build|Pods|\.idea|\.vscode)([\\/]|$)/;

function touch(file: string) {
  if (NOISE.test(file)) { return; }
  const repo = repoContaining(file);
  if (!repo) { return; }
  const moved = lastTouched !== repo.root;
  lastTouched = repo.root;
  if (moved) { updateStatus(); }
}

/** The file in the active editor, when it is a file on disk (or a git view of one). */
function activeFile(): string | undefined {
  const uri = vscode.window.activeTextEditor?.document.uri;
  return uri && (uri.scheme === 'file' || uri.scheme === 'git') ? uri.fsPath : undefined;
}

/**
 * The repository the status bar and popup follow, in this order:
 * 1. one picked by hand, until the active editor changes
 * 2. the repository of the file open in the active editor
 * 3. the repository a file last changed in (typed, saved, or written by anything)
 * 4. the one whose uncommitted files were written most recently
 * 5. the first
 */
function activeRepo(): Repo | undefined {
  const manual = repos.find(r => r.root === picked);
  if (manual) { return manual; }

  const file = activeFile();
  const open = file ? repoContaining(file) : undefined;
  if (open) { return open; }

  const touched = repos.find(r => r.root === lastTouched);
  if (touched) { return touched; }

  const newest = [...repos].sort((a, b) => b.lastChange - a.lastChange)[0];
  return newest?.lastChange ? newest : repos[0];
}

/** The same two items VS Code's own git extension shows, reading the same way. */
function updateStatus() {
  const on = config().get<boolean>('statusBar');
  const repo = activeRepo();
  board?.refresh();
  if (!on || !repo) { branchItem.hide(); syncItem.hide(); prItem.hide(); return; }
  updatePrItem(repo);

  const prefix = repos.length > 1 ? `${repo.label}: ` : '';
  const changed = repo.dirty + repo.staged + repo.conflicts > 0;
  const operation = repo.operation ? ` (${repo.operation.replace(/^./, c => c.toUpperCase())})` : '';

  branchItem.text = repo.head
    ? `$(git-branch) ${prefix}${repo.head}${changed ? '*' : ''}${operation}`
    : `$(git-commit) ${prefix}${repo.detachedAt ?? 'detached'}${changed ? '*' : ''}${operation}`;

  const branchTip = new vscode.MarkdownString(undefined, true);
  branchTip.appendMarkdown(`**${repo.label}** on \`${repo.head ?? 'a detached HEAD'}\`\n\n`);
  if (changed) { branchTip.appendMarkdown(`${repo.dirty + repo.staged} uncommitted, ${repo.conflicts} conflicted\n\n`); }
  if (repos.length > 1) {
    for (const r of repos) {
      branchTip.appendMarkdown(`${r === repo ? '$(circle-filled)' : '$(circle-outline)'} \`${r.label}\` on \`${r.head ?? 'a detached HEAD'}\`\n\n`);
    }
  }
  branchItem.tooltip = branchTip;
  branchItem.show();

  const current = repo.locals.find(b => b.current);
  if (!repo.head || !repo.remotes.length) { syncItem.hide(); return; }

  if (actions.isBusy(repo.root)) {
    // The same spinning arrows VS Code shows while it syncs; no second click meanwhile.
    const counts = current?.upstream && (current.ahead || current.behind)
      ? ` ${current.behind}$(arrow-down) ${current.ahead}$(arrow-up)`
      : '';
    syncItem.text = `$(sync~spin)${counts}`;
    syncItem.tooltip = 'Working...';
    syncItem.command = undefined;
  } else if (!current?.upstream || current.gone) {
    syncItem.text = '$(cloud-upload)';
    syncItem.tooltip = current?.gone
      ? `${repo.head} tracked a branch that is gone from the remote. Publish it again.`
      : 'Publish Branch';
    syncItem.command = 'branchNavigator.publishCurrent';
  } else {
    const counts = current.ahead || current.behind
      ? ` ${current.behind}$(arrow-down) ${current.ahead}$(arrow-up)`
      : '';
    syncItem.text = `$(sync)${counts}`;
    syncItem.tooltip = `${repo.head} tracks ${current.upstream}. Pull then push.`;
    syncItem.command = 'branchNavigator.sync';
  }
  syncItem.show();
}

/**
 * A pull request is raised on github.com, where nothing on this machine changes, so
 * nothing here would ever think to ask again. GitHub is asked afresh when the window
 * comes back into focus, and every few minutes while it is in front: open the browser,
 * raise the pull request, come back, and the number is there.
 */
let lastPrLook = 0;
function recheckPullRequest(force = false): void {
  const repo = activeRepo();
  if (!repo?.head) { return; }
  if (!force && Date.now() - lastPrLook < 30_000) { return; }
  lastPrLook = Date.now();
  const head = repo.head;
  const root = repo.root;
  // The icon on screen stays until GitHub answers, so a look that changes nothing shows nothing.
  void findPullRequest(root, head, true).then(found => {
    const still = activeRepo();
    if (still?.root !== root || still.head !== head) { return; }
    if (found?.number !== shownPr?.number || found?.state !== shownPr?.state || found?.relation !== shownPr?.relation) {
      updatePrItem(still);
      board?.refresh();
    }
  });
}

/** The GitHub icon beside the sync arrows, shown only when the branch has a pull request. */
function updatePrItem(repo: Repo) {
  const head = repo.head;
  if (!head) { prItem.hide(); shownPr = undefined; return; }

  const pr = cachedPullRequest(repo.root, head);
  if (pr) {
    shownPr = pr;
    prItem.text = pr.relation === 'older' ? `$(github) #${pr.number} (older)` : `$(github) #${pr.number}`;
    const tip = new vscode.MarkdownString(undefined, true);
    const esc = (t: string) => t.replace(/[\\`*_[\]]/g, '\\$&');
    tip.appendMarkdown(`**#${pr.number}** \u00b7 ${stateWord(pr)} \u00b7 from \`${pr.headRefName}\` into \`${pr.baseRefName}\`\n\n${esc(pr.title)}\n\n${esc(relationSentence(pr, head))}\n\n*Click to open on GitHub*`);
    prItem.tooltip = tip;
    prItem.show();
  } else {
    prItem.hide();
    shownPr = undefined;
  }

  // Ask GitHub in the background; redraw only if the answer changes what is shown.
  void findPullRequest(repo.root, head).then(found => {
    const still = activeRepo();
    if (still?.root !== repo.root || still.head !== head) { return; }
    if (found?.number !== shownPr?.number || found?.state !== shownPr?.state || found?.relation !== shownPr?.relation) { updatePrItem(still); board?.refresh(); }
  });
}

function nodeOf(arg: unknown): Node | undefined {
  return arg && typeof arg === 'object' && 't' in (arg as any) ? arg as Node : undefined;
}

function repoOf(arg: unknown): Repo | undefined {
  return nodeOf(arg)?.repo ?? activeRepo();
}

function branchOf(arg: unknown): BranchNode | undefined {
  const node = nodeOf(arg);
  return node?.t === 'branch' ? node : undefined;
}

/** Files written to disk by anything, a terminal, a build or another tool, count as touching that repository. */
function workspaceWatcher(): vscode.Disposable {
  const w = vscode.workspace.createFileSystemWatcher('**/*');
  const hit = (uri: vscode.Uri) => {
    if (NOISE.test(uri.fsPath)) { return; }
    touch(uri.fsPath);
    const repo = repoContaining(uri.fsPath);
    if (repo) { schedule(repo.root); }
  };
  w.onDidChange(hit); w.onDidCreate(hit); w.onDidDelete(hit);
  return w;
}

export async function activate(context: vscode.ExtensionContext) {
  favs = new Favorites(context.workspaceState);
  const content = new ContentProvider();
  context.subscriptions.push(log, vscode.workspace.registerTextDocumentContentProvider(SCHEME, content));

  branchItem = vscode.window.createStatusBarItem('branchNavigator.branch', vscode.StatusBarAlignment.Left, 1000);
  branchItem.name = 'Branch Navigator: Branch';
  branchItem.command = 'branchNavigator.branchesPopup';
  // Priorities a hair apart, so no other extension's item can land between the three.
  syncItem = vscode.window.createStatusBarItem('branchNavigator.sync', vscode.StatusBarAlignment.Left, 999.99);
  syncItem.name = 'Branch Navigator: Sync';
  prItem = vscode.window.createStatusBarItem('branchNavigator.pr', vscode.StatusBarAlignment.Left, 999.98);
  prItem.name = 'Branch Navigator: Pull Request';
  prItem.command = 'branchNavigator.openPullRequest';
  context.subscriptions.push(branchItem, syncItem, prItem);

  const host: actions.Host = { repos: () => repos, refresh: reload, content };

  board = new BranchNavigator(context.extensionUri, {
    host, favs,
    active: activeRepo,
    choose: root => { picked = root; updateStatus(); },
    menu: (repo, branch) => branchActions(host, favs, repo, branch),
    newBranch: (repo, from) => newBranchDialog(host, repo, from)
  });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(BranchNavigator.id, board, { webviewOptions: { retainContextWhenHidden: true } }),
    favs.onDidChange(() => board?.refresh())
  );

  const onBranch = (arg: unknown, run: (repo: Repo, node: BranchNode) => unknown) => {
    const node = branchOf(arg);
    if (!node) { return; }
    const live = repos.find(r => r.root === node.repo.root) ?? node.repo;
    return run(live, node);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('branchNavigator.branchesPopup', () =>
      branchesPopup(host, favs, activeRepo(), chosen => { picked = chosen.root; updateStatus(); })),
    vscode.commands.registerCommand('branchNavigator.branchMenu', (arg: unknown) =>
      onBranch(arg, (repo, node) => branchActions(host, favs, repo, node.branch))),

    vscode.commands.registerCommand('branchNavigator.newBranch', (arg: unknown) => {
      const repo = repoOf(arg);
      return repo ? newBranchDialog(host, repo) : undefined;
    }),
    vscode.commands.registerCommand('branchNavigator.newBranchFrom', (arg: unknown) =>
      onBranch(arg, (repo, node) => newBranchDialog(host, repo, node.branch.kind === 'remote' ? node.branch.ref : node.branch.name))),

    vscode.commands.registerCommand('branchNavigator.checkout', (arg: unknown) =>
      onBranch(arg, (repo, node) => actions.checkout(host, repo, node.branch))),
    vscode.commands.registerCommand('branchNavigator.checkoutAndRebase', (arg: unknown) =>
      onBranch(arg, (repo, node) => actions.checkoutAndRebase(host, repo, node.branch))),
    vscode.commands.registerCommand('branchNavigator.compareWithCurrent', (arg: unknown) =>
      onBranch(arg, (repo, node) => actions.compareWithCurrent(host, repo, node.branch))),
    vscode.commands.registerCommand('branchNavigator.diffWithWorkingTree', (arg: unknown) =>
      onBranch(arg, (repo, node) => actions.diffWithWorkingTree(host, repo, node.branch))),
    vscode.commands.registerCommand('branchNavigator.mergeIntoCurrent', (arg: unknown) =>
      onBranch(arg, (repo, node) => actions.mergeIntoCurrent(host, repo, node.branch))),
    vscode.commands.registerCommand('branchNavigator.rebaseCurrentOnto', (arg: unknown) =>
      onBranch(arg, (repo, node) => actions.rebaseCurrentOnto(host, repo, node.branch))),
    vscode.commands.registerCommand('branchNavigator.update', (arg: unknown) =>
      onBranch(arg, (repo, node) => actions.update(host, repo, node.branch))),
    vscode.commands.registerCommand('branchNavigator.push', (arg: unknown) => {
      const node = branchOf(arg);
      const repo = repoOf(arg);
      return repo ? actions.push(host, repo, node?.branch) : undefined;
    }),
    vscode.commands.registerCommand('branchNavigator.rename', (arg: unknown) =>
      onBranch(arg, (repo, node) => actions.rename(host, repo, node.branch, name => validate(name, repo)))),
    vscode.commands.registerCommand('branchNavigator.delete', (arg: unknown) =>
      onBranch(arg, (repo, node) => actions.remove(host, repo, node.branch))),

    vscode.commands.registerCommand('branchNavigator.toggleFavorite', (arg: unknown) =>
      onBranch(arg, (repo, node) => favs.toggle(repo.root, node.branch.name))),
    vscode.commands.registerCommand('branchNavigator.unfavorite', (arg: unknown) =>
      onBranch(arg, (repo, node) => favs.toggle(repo.root, node.branch.name))),
    vscode.commands.registerCommand('branchNavigator.copyName', async (arg: unknown) => {
      const node = branchOf(arg);
      if (!node) { return; }
      const name = node.branch.kind === 'remote' ? node.branch.ref : node.branch.name;
      await vscode.env.clipboard.writeText(name);
      void vscode.window.setStatusBarMessage(`$(check) Copied ${name}`, 2500);
    }),

    vscode.commands.registerCommand('branchNavigator.fetch', (arg: unknown) => {
      const repo = repoOf(arg);
      return repo ? actions.fetch(host, repo) : undefined;
    }),
    vscode.commands.registerCommand('branchNavigator.fetchAll', () => actions.fetchAll(host)),
    vscode.commands.registerCommand('branchNavigator.sync', () => {
      const repo = activeRepo();
      return repo ? actions.sync(host, repo) : undefined;
    }),
    vscode.commands.registerCommand('branchNavigator.openPullRequest', async () => {
      if (shownPr) { await vscode.env.openExternal(vscode.Uri.parse(shownPr.url)); }
    }),
    vscode.commands.registerCommand('branchNavigator.publishCurrent', () => {
      const repo = activeRepo();
      return repo ? actions.push(host, repo) : undefined;
    }),
    vscode.commands.registerCommand('branchNavigator.refresh', () => reload()),
    vscode.commands.registerCommand('branchNavigator.doctor', () => actions.doctor(host)),
    vscode.commands.registerCommand('branchNavigator.revealRepo', (arg: unknown) => {
      const repo = repoOf(arg);
      return repo ? vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(repo.root)) : undefined;
    })
  );

  const prTimer = setInterval(() => { if (vscode.window.state.focused) { recheckPullRequest(true); } }, 4 * 60 * 1000);
  context.subscriptions.push(
    { dispose: () => clearInterval(prTimer) },
    vscode.window.onDidChangeWindowState(state => { if (state.focused) { recheckPullRequest(); } }),
    actions.onDidChangeBusy(() => {
      updateStatus();
      if (pending.size || fullReload) { flush(); }
    }),
    // Switching editors decides the repository first; a hand pick gives way to it.
    vscode.window.onDidChangeActiveTextEditor(() => {
      picked = undefined;
      updateStatus();
      const file = activeFile();
      if (file) { void adoptRepoOf(file).catch(() => undefined); }
    }),
    vscode.workspace.onDidChangeTextDocument(e => {
      if (e.document.uri.scheme === 'file' && e.contentChanges.length) { touch(e.document.uri.fsPath); }
    }),
    vscode.workspace.onDidSaveTextDocument(d => { if (d.uri.scheme === 'file') { touch(d.uri.fsPath); } }),
    workspaceWatcher(),
    vscode.workspace.onDidChangeWorkspaceFolders(() => schedule()),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('branchNavigator')) { updateStatus(); }
    })
  );

  try {
    const ext = vscode.extensions.getExtension<any>('vscode.git');
    if (ext) {
      const api = (ext.isActive ? ext.exports : await ext.activate()).getAPI(1);
      api.onDidOpenRepository?.(() => schedule());
      api.onDidCloseRepository?.(() => schedule());
    }
  } catch { /* the scan covers us */ }

  await reload();
  const opened = activeFile();
  if (opened) { void adoptRepoOf(opened).catch(() => undefined); }
}

export function deactivate() {
  while (watchers.length) { watchers.pop()?.dispose(); }
}
