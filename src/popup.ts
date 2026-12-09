import * as vscode from 'vscode';
import * as actions from './actions';
import { Host } from './actions';
import { Favorites } from './favorites';
import { cfg, foldersAt, isHalfTyped, validate } from './names';
import { findPullRequest, stateWord } from './pr';
import { Branch, Repo } from './repo';


interface ItemButton extends vscode.QuickInputButton { id: 'newFrom' | 'more'; }

const buttonMore: ItemButton = { id: 'more', iconPath: new vscode.ThemeIcon('ellipsis'), tooltip: 'More actions' };
const buttonNewFrom: ItemButton = { id: 'newFrom', iconPath: new vscode.ThemeIcon('add'), tooltip: 'New branch from this one' };

interface Row extends vscode.QuickPickItem {
  repo?: Repo;
  branch?: Branch;
  /** A folder row: picking it opens this prefix. */
  folder?: string;
  run?: () => Promise<unknown> | void;
}

function markers(repo: Repo, b: Branch): string {
  const out: string[] = [];
  if (b.kind === 'local') {
    out.push('local');
    if (b.current) { out.push('current'); }
    if (b.ahead) { out.push(`↑${b.ahead}`); }
    if (b.behind) { out.push(`↓${b.behind}`); }
    if (b.gone) { out.push('(remote gone)'); }
    else if (!b.upstream) { out.push('(not on remote)'); }
  } else {
    out.push(repo.locals.some(l => l.name === b.name) ? `${b.remote} · checked out` : b.remote ?? 'remote');
  }
  return out.join('  ');
}

/** Hovering a branch: a plus for a new branch from it, then three dots for everything else. */
function itemButtons(): vscode.QuickInputButton[] {
  return [buttonNewFrom, buttonMore];
}

function branchRow(repo: Repo, b: Branch, _favs?: Favorites): Row {
  const icon = b.kind === 'remote' ? 'cloud' : b.current ? 'check' : 'git-branch';
  return {
    label: `$(${icon}) ${b.name}`,
    description: markers(repo, b),
    buttons: itemButtons(),
    repo, branch: b
  };
}

function separator(label: string): Row {
  return { label, kind: vscode.QuickPickItemKind.Separator };
}

/* ------------------------------------------------------- the branches popup */


const fetchButton = (repo: Repo): vscode.QuickInputButton => actions.isBusy(repo.root)
  ? { iconPath: new vscode.ThemeIcon('sync~spin'), tooltip: 'Fetching...' }
  : {
    iconPath: new vscode.ThemeIcon('repo-fetch'),
    tooltip: `Fetch: get the latest branches from ${repo.remotes.join(', ') || 'the remote'}`
  };

const repoButton = (repo: Repo): vscode.QuickInputButton => ({
  iconPath: new vscode.ThemeIcon('repo'),
  tooltip: `Switch repository (now ${repo.label})`
});

/**
 * The popup behind the status bar. One repository at a time, picked from the
 * button beside the search, with its branches split into Local and each remote.
 */
export async function branchesPopup(
  host: Host, favs: Favorites, active?: Repo, onChoose?: (repo: Repo) => void
): Promise<void> {
  const repos = host.repos();
  if (!repos.length) {
    void vscode.window.showWarningMessage('Branch Navigator: no git repository is open in this window.');
    return;
  }

  let repo = active ?? repos[0];

  let startAt = '';
  for (;;) {
    const result = await showPopupOnce(host, favs, repos, repo, startAt);
    startAt = '';

    if (result.kind === 'menu') {
      const after = await branchActions(host, favs, result.repo, result.branch, true);
      if (after === 'back') {
        repo = host.repos().find(r => r.root === result.repo.root) ?? result.repo;
        startAt = result.typed;
        continue;
      }
      return;
    }

    if (result.kind === 'pickRepo') {
      const next = await pickRepo(repos, repo);
      if (next) { repo = next; onChoose?.(repo); }
      continue;
    }
    if (result.kind === 'switch') { repo = result.repo; onChoose?.(repo); continue; }
    if (result.kind === 'dismissed') { return; }

    if (result.row.run) { await result.row.run(); return; }
    const { repo: owner, branch } = result.row;
    if (owner && branch) {
      // Enter or click checks out. The branch you are already on has nothing to
      // check out, so it opens its menu instead.
      if (branch.kind === 'local' && branch.current) { await branchActions(host, favs, owner, branch); }
      else { await actions.checkout(host, owner, branch); }
    }
    return;
  }
}

type PopupResult =
  | { kind: 'dismissed' }
  | { kind: 'switch'; repo: Repo }
  | { kind: 'pickRepo' }
  | { kind: 'picked'; row: Row }
  | { kind: 'menu'; repo: Repo; branch: Branch; typed: string };

/**
 * Split what has been typed into the folder already entered and the letters after it.
 * "alex/fix/rem" is inside "alex/fix/", looking for things starting "rem".
 */
export function splitTyped(typed: string): { base: string; partial: string } {
  const cut = typed.lastIndexOf('/') + 1;
  return { base: typed.slice(0, cut), partial: typed.slice(cut) };
}

/**
 * The rows for one section at the level being typed: its folders, then its branches.
 * When nothing at this level matches, fall back to every branch whose name contains
 * the text, so a search for "remove" still finds alex/fix/remove-banner.
 */
/**
 * Local and remote branches as one list. A name that exists locally appears once, as the
 * local branch, dated by whichever side changed last. A remote-only branch keeps its remote.
 */
export function mergeBranches(locals: Branch[], remotes: Branch[]): Branch[] {
  const byName = new Map<string, Branch>();
  for (const b of locals) { byName.set(b.name, b); }
  for (const b of remotes) {
    if (b.name === 'HEAD') { continue; }
    const have = byName.get(b.name);
    if (!have) { byName.set(b.name, b); }
    else if (have.kind === 'local' && b.date > have.date) { byName.set(b.name, { ...have, date: b.date }); }
  }
  return [...byName.values()];
}

export function levelOf<T extends { name: string; date?: number }>(branches: T[], typed: string): { folders: { prefix: string; count: number; latest: number }[]; leaves: T[]; deep: T[] } {
  const { base, partial } = splitTyped(typed);
  const lower = partial.toLowerCase();

  const folders = foldersAt(branches, typed);
  const leaves = branches.filter(b => {
    if (!b.name.startsWith(base)) { return false; }
    const rest = b.name.slice(base.length);
    return !rest.includes('/') && rest.toLowerCase().startsWith(lower);
  });

  let deep: T[] = [];
  if (!folders.length && !leaves.length && typed && !typed.endsWith('/')) {
    const needle = typed.toLowerCase();
    deep = branches.filter(b => b.name.toLowerCase().includes(needle));
  }

  // Searching: whatever was worked on most recently comes first.
  if (partial) {
    const newest = (a: { date?: number }, b: { date?: number }) => (b.date ?? 0) - (a.date ?? 0);
    folders.sort((a, b) => b.latest - a.latest);
    leaves.sort(newest);
    deep.sort(newest);
  }
  return { folders, leaves, deep };
}

function showPopupOnce(host: Host, favs: Favorites, repos: Repo[], repo: Repo, startAt = ''): Promise<PopupResult> {
  let current: Branch | undefined;
  /** Local and remote merged into one list: one row per branch name, the local branch when there is one. */
  let merged: Branch[] = [];

  // Read once now, and again after a fetch, so the list updates without closing.
  const load = (r: Repo) => {
    repo = r;
    current = r.locals.find(b => b.current);
    merged = mergeBranches(r.locals, (cfg(r.root).get<boolean>('showRemoteBranches') ?? true) ? r.remoteBranches : []);
  };
  load(repo);

  const sortLeaves = (list: Branch[]) =>
    [...list].sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name));

  const leafRow = (b: Branch, base: string): Row => {
    const row = branchRow(repo, b, favs);
    const shown = b.name.slice(base.length);
    const icon = b.kind === 'remote' ? 'cloud' : b.current ? 'check' : 'git-branch';
    return { ...row, label: `$(${icon}) ${shown}`, alwaysShow: true };
  };

  const build = (typed: string): Row[] => {
    const rows: Row[] = [];
    const { base } = splitTyped(typed);

    if (!typed) {
      rows.push({
        label: '$(add) New Branch...',
        description: `from ${repo.defaultBase}`,
        alwaysShow: true, repo,
        run: () => newBranchDialog(host, repo)
      });
      const head = current;
      if (head?.upstream && !head.gone && head.behind) {
        rows.push({
          label: '$(sync) Update', description: `${head.behind} behind ${head.upstream}`,
          alwaysShow: true, repo, run: () => actions.update(host, repo, head)
        });
      }
      if (head && (!head.upstream || head.ahead)) {
        rows.push({
          label: '$(cloud-upload) Push...',
          description: head.upstream ? `${head.ahead} to push` : 'never pushed',
          alwaysShow: true, repo, run: () => actions.push(host, repo, head)
        });
      }

      const favNames = favs.list(repo.root);
      const favourites = repo.locals.filter(b => favNames.includes(b.name));
      if (favourites.length) {
        rows.push({ ...separator('Favourites'), alwaysShow: true });
        for (const b of favourites) { rows.push({ ...branchRow(repo, b, favs), alwaysShow: true }); }
      }
    } else if (base) {
      // Inside a folder: one row to climb back out.
      const parent = base.slice(0, base.slice(0, -1).lastIndexOf('/') + 1);
      const parentName = parent ? parent.slice(0, -1).split('/').pop() : '';
      rows.push({
        label: `$(arrow-left) Back to ${parentName || 'all branches'}`,
        alwaysShow: true, folder: parent
      });
    }

    const { folders, leaves, deep } = levelOf(merged, typed);
    const found = folders.length + leaves.length + deep.length > 0;
    if (found) {
      if (rows.length && !rows[rows.length - 1].folder) { rows.push({ ...separator(''), alwaysShow: true }); }

      for (const f of folders) {
        rows.push({
          label: `$(folder) ${f.prefix.slice(base.length)}`,
          description: `${f.count}`,
          alwaysShow: true, folder: f.prefix
        });
      }
      const searching = splitTyped(typed).partial !== '';
      for (const b of searching ? leaves : sortLeaves(leaves)) { rows.push(leafRow(b, base)); }
      for (const b of deep) { rows.push(leafRow(b, '')); }
    }

    if (typed && !found) {
      rows.push({ label: '$(search) No branch matches', description: 'try fewer letters', alwaysShow: true });
    }
    return rows;
  };

  const qp = vscode.window.createQuickPick<Row>();
  qp.placeholder = 'Search, or type a folder like feature/ to open it';
  qp.matchOnDescription = false;
  qp.matchOnDetail = false;
  // VS Code would re-rank the rows by how well they match and drop the section
  // headings while searching. The order here is already the one wanted.
  (qp as vscode.QuickPick<Row> & { sortByLabel?: boolean }).sortByLabel = false;
  let fetchBtn = fetchButton(repo);
  const setButtons = () => {
    fetchBtn = fetchButton(repo);
    qp.buttons = [fetchBtn, ...(repos.length > 1 ? [repoButton(repo)] : [])];
  };
  setButtons();

  const render = () => {
    const typed = qp.value;
    const { base } = splitTyped(typed);
    qp.title = base
      ? [repo.label, ...base.slice(0, -1).split('/')].join('  \u203a  ')
      : `Branches \u00b7 ${repo.label}`;
    qp.items = build(typed);
  };

  return new Promise<PopupResult>(resolve => {
    let outcome: PopupResult = { kind: 'dismissed' };

    qp.onDidChangeValue(() => render());

    let fetching = false;
    qp.onDidTriggerButton(async button => {
      if (button === fetchBtn) {
        if (fetching || actions.isBusy(repo.root)) { return; }
        fetching = true;
        qp.busy = true;
        const running = actions.fetch(host, repo);
        setButtons();
        await running;
        load(host.repos().find(r => r.root === repo.root) ?? repo);
        fetching = false;
        qp.busy = false;
        setButtons();
        render();
        return;
      }
      outcome = { kind: 'pickRepo' };
      qp.hide();
    });

    qp.onDidTriggerItemButton(async e => {
      const button = e.button as ItemButton;
      if (!e.item.repo || !e.item.branch) { return; }
      const target = e.item.branch;
      const owner = e.item.repo;
      outcome = button.id === 'newFrom'
        ? { kind: 'picked', row: { ...e.item, run: () => newBranchDialog(host, owner, target.kind === 'remote' ? target.ref : target.name) } }
        : { kind: 'menu', repo: owner, branch: target, typed: qp.value };
      qp.hide();
    });

    qp.onDidAccept(() => {
      const picked = qp.selectedItems[0];
      if (!picked) { return; }
      if (picked.folder !== undefined) {
        // Opening a folder keeps the popup open, one level deeper.
        qp.value = picked.folder;
        render();
        return;
      }
      if (!picked.run && !picked.branch) { return; }
      outcome = { kind: 'picked', row: picked };
      qp.hide();
    });

    // A fetch started anywhere else spins this icon too.
    const busyWatch = actions.onDidChangeBusy(() => setButtons());

    qp.onDidHide(() => {
      busyWatch.dispose();
      qp.dispose();
      resolve(outcome);
    });

    qp.value = startAt;
    render();
    qp.show();
  });
}

/* ------------------------------------------------------- the branch submenu */

/** What the IDE offers once a branch in the popup is picked. */
/** Where a branch lives, read as a path: web-app › origin › alex › fix › deeplinks. */
export function branchCrumb(repoLabel: string, branch: Pick<Branch, 'kind' | 'name' | 'remote'>): string {
  const parts = [repoLabel, ...(branch.kind === 'remote' && branch.remote ? [branch.remote] : []), ...branch.name.split('/')];
  return parts.join('  \u203a  ');
}

export async function branchActions(
  host: Host, favs: Favorites, repo: Repo, branch: Branch, canGoBack = false
): Promise<'back' | 'done'> {
  const live = host.repos().find(r => r.root === repo.root) ?? repo;
  const head = live.head ?? 'HEAD';
  const local = live.locals.find(b => b.name === branch.name);
  const isCurrent = branch.kind === 'local' && branch.current;
  const fav = favs.has(repo.root, branch.name);
  const divider = (): Row => ({ label: '', kind: vscode.QuickPickItemKind.Separator });

  const rows: Row[] = [];

  if (!isCurrent) {
    rows.push({ label: '$(check) Checkout', run: () => actions.checkout(host, live, branch) });
  }
  rows.push({
    label: '$(add) New Branch from Here...',
    run: () => newBranchDialog(host, live, branch.kind === 'remote' ? branch.ref : branch.name)
  });
  if (!isCurrent) {
    rows.push({ label: '$(git-merge) Checkout and Rebase onto Current', run: () => actions.checkoutAndRebase(host, live, branch) });
    rows.push(divider());
    rows.push({ label: '$(diff) Compare with Current', run: () => actions.compareWithCurrent(host, live, branch) });
    rows.push({ label: '$(file-code) Show Diff with Working Tree', run: () => actions.diffWithWorkingTree(host, live, branch) });
    rows.push(divider());
    rows.push({ label: '$(git-merge) Merge into Current', run: () => actions.mergeIntoCurrent(host, live, branch) });
    rows.push({ label: '$(arrow-up) Rebase Current onto This', run: () => actions.rebaseCurrentOnto(host, live, branch) });
  }

  const remoteRows: Row[] = [];
  if (local?.upstream && !local.gone) {
    remoteRows.push({ label: '$(sync) Update', run: () => actions.update(host, live, branch) });
  }
  if (branch.kind === 'local') {
    remoteRows.push({ label: local?.upstream ? '$(cloud-upload) Push...' : '$(cloud-upload) Publish...', run: () => actions.push(host, live, branch) });
  }
  const pr = await findPullRequest(repo.root, branch.name);
  if (pr) {
    remoteRows.push({
      label: `$(github) Open Pull Request #${pr.number}`,
      description: [stateWord(pr), pr.relation === 'older' ? 'older copy' : pr.relation === 'ahead' ? 'plus local commits' : '', pr.headRefName !== branch.name ? `from ${pr.headRefName}` : '']
        .filter(Boolean).join(' \u00b7 '),
      run: async () => { await vscode.env.openExternal(vscode.Uri.parse(pr.url)); }
    });
  }
  if (remoteRows.length) { rows.push(divider(), ...remoteRows); }

  rows.push(divider());
  rows.push({
    label: fav ? '$(star-full) Remove from Favourites' : '$(star-empty) Add to Favourites',
    run: () => favs.toggle(repo.root, branch.name)
  });
  rows.push({ label: '$(copy) Copy Branch Name', run: async () => {
    await vscode.env.clipboard.writeText(branch.kind === 'remote' ? branch.ref : branch.name);
    void vscode.window.setStatusBarMessage(`$(check) Copied ${branch.name}`, 2500);
  } });
  if (branch.kind === 'local') {
    rows.push({ label: '$(edit) Rename...', run: () => actions.rename(host, live, branch, name => validate(name, live)) });
  }
  if (!isCurrent) {
    rows.push({ label: '$(trash) Delete', run: () => actions.remove(host, live, branch) });
  }

  const qp = vscode.window.createQuickPick<Row>();
  qp.title = branchCrumb(live.label, branch);
  qp.placeholder = isCurrent ? 'This is the branch you are on' : `You are on ${head}`;
  qp.items = rows;
  if (canGoBack) { qp.buttons = [vscode.QuickInputButtons.Back]; }

  const choice = await new Promise<Row | 'back' | undefined>(resolve => {
    let result: Row | 'back' | undefined;
    qp.onDidTriggerButton(b => { if (b === vscode.QuickInputButtons.Back) { result = 'back'; qp.hide(); } });
    qp.onDidAccept(() => { result = qp.selectedItems[0]; qp.hide(); });
    qp.onDidHide(() => { qp.dispose(); resolve(result); });
    qp.show();
  });

  if (choice === 'back') { return 'back'; }
  await choice?.run?.();
  return 'done';
}

/* -------------------------------------------------- create new branch dialog */

interface CreateRow extends vscode.QuickPickItem {
  action: 'create' | 'toggleCheckout' | 'pickBase' | 'pickRepo' | 'folder' | 'none';
  value?: string;
}

/**
 * The Create New Branch dialog. While a name is being typed it offers the folders
 * this project already uses, one level at a time, and says nothing about a name that
 * is only half written. The tick, the base and the repository sit underneath.
 */
export async function newBranchDialog(host: Host, startRepo: Repo, startBase?: string): Promise<void> {
  const repos = host.repos();
  let repo = startRepo;
  let base = startBase ?? defaultBaseRef(repo);
  let checkoutAfter = cfg(repo.root).get<boolean>('checkoutOnCreate') ?? true;
  let reason: string | undefined;
  let name = '';

  const qp = vscode.window.createQuickPick<CreateRow>();
  qp.placeholder = 'New branch name';
  qp.matchOnDescription = false;
  qp.matchOnDetail = false;
  qp.title = startBase ? `Create New Branch From "${startBase}"` : 'Create New Branch';

  const folderRows = (branches: { name: string }[], heading: string, rows: CreateRow[]) => {
    const folders = foldersAt(branches, name);
    if (!folders.length) { return; }
    rows.push({ label: heading, kind: vscode.QuickPickItemKind.Separator, alwaysShow: true, action: 'none' });
    for (const folder of folders.slice(0, 12)) {
      rows.push({
        label: `$(folder) ${folder.prefix}`,
        description: `${folder.count}`,
        alwaysShow: true, action: 'folder', value: folder.prefix
      });
    }
  };

  const render = (resetActive = true) => {
    const rows: CreateRow[] = [];
    const halfTyped = isHalfTyped(name);

    if (!name) {
      rows.push({
        label: '$(add) Create branch',
        description: 'a slash makes a folder',
        alwaysShow: true, action: 'none'
      });
    } else if (halfTyped) {
      rows.push({
        label: `$(add) ${name}`,
        description: 'keep typing',
        alwaysShow: true, action: 'none'
      });
    } else {
      rows.push({
        label: reason ? `$(circle-slash) ${name}` : `$(add) Create "${name}"`,
        description: reason ?? `from ${base}`,
        alwaysShow: true, action: reason ? 'none' : 'create'
      });
    }

    folderRows(repo.locals, 'Local', rows);
    for (const remote of repo.remotes) {
      folderRows(repo.remoteBranches.filter(b => b.remote === remote), remote, rows);
    }

    rows.push({ label: 'Options', kind: vscode.QuickPickItemKind.Separator, alwaysShow: true, action: 'none' });
    rows.push({
      label: `${checkoutAfter ? '$(check)' : '$(blank)'} Checkout branch`,
      alwaysShow: true, action: 'toggleCheckout'
    });
    rows.push({ label: `$(git-branch) Create from: ${base}`, alwaysShow: true, action: 'pickBase' });
    if (repos.length > 1) {
      rows.push({ label: `$(repo) Repository: ${repo.label}`, alwaysShow: true, action: 'pickRepo' });
    }

    const keep = resetActive ? 0 : Math.max(0, qp.items.indexOf(qp.activeItems[0]));
    qp.items = rows;
    qp.activeItems = [rows[Math.min(keep, rows.length - 1)]];
  };

  let token = 0;
  const revalidate = async (resetActive = true) => {
    const mine = ++token;
    name = qp.value.trim();
    const message = name && !isHalfTyped(name) ? await validate(name, repo) : undefined;
    if (mine !== token) { return; }
    reason = message;
    render(resetActive);
  };

  qp.onDidChangeValue(() => void revalidate());

  let suspended = false;
  qp.onDidAccept(async () => {
    const picked = qp.selectedItems[0];
    if (!picked) { return; }

    switch (picked.action) {
      case 'none':
        return;
      case 'create':
        qp.hide();
        await actions.createBranch(host, repo, { name, base, checkoutAfter });
        return;
      case 'toggleCheckout':
        checkoutAfter = !checkoutAfter;
        render(false);
        return;
      case 'folder':
        qp.value = picked.value!;
        await revalidate();
        return;
      case 'pickBase': {
        suspended = true;
        qp.hide();
        const next = await pickBase(repo, base);
        if (next) { base = next; }
        suspended = false;
        qp.show();
        render(false);
        return;
      }
      case 'pickRepo': {
        suspended = true;
        qp.hide();
        const next = await pickRepo(repos, repo);
        if (next) { repo = next; base = defaultBaseRef(repo); }
        suspended = false;
        qp.show();
        await revalidate();
        return;
      }
    }
  });

  render();
  await new Promise<void>(resolve => {
    qp.onDidHide(() => {
      // A nested picker hides this one on purpose; only a real dismissal ends it.
      if (suspended) { return; }
      qp.dispose();
      resolve();
    });
    qp.show();
  });
}

function defaultBaseRef(repo: Repo): string {
  const onRemote = repo.remoteBranches.find(b => b.name === repo.defaultBase);
  return onRemote ? onRemote.ref : repo.defaultBase;
}

async function pickBase(repo: Repo, current: string): Promise<string | undefined> {
  const rows: (vscode.QuickPickItem & { ref?: string })[] = [];
  const preferred = defaultBaseRef(repo);

  rows.push({ label: `$(star-full) ${preferred}`, description: 'the branch this project starts from', ref: preferred });
  if (repo.head && repo.head !== preferred) {
    rows.push({ label: `$(check) ${repo.head}`, description: 'the branch you are on', ref: repo.head });
  }
  rows.push({ label: 'Local', kind: vscode.QuickPickItemKind.Separator });
  for (const b of [...repo.locals].sort((a, b) => a.name.localeCompare(b.name))) {
    if (b.ref === preferred || b.name === repo.head) { continue; }
    rows.push({ label: `$(git-branch) ${b.name}`, ref: b.name });
  }
  rows.push({ label: 'Remote', kind: vscode.QuickPickItemKind.Separator });
  for (const b of [...repo.remoteBranches].sort((a, b) => a.ref.localeCompare(b.ref))) {
    if (b.ref === preferred) { continue; }
    rows.push({ label: `$(cloud) ${b.ref}`, ref: b.ref });
  }

  const picked = await vscode.window.showQuickPick(rows.filter(r => r.ref || r.kind === vscode.QuickPickItemKind.Separator), {
    title: 'Create From',
    placeHolder: `Currently ${current}`
  });
  return picked?.ref;
}

async function pickRepo(repos: Repo[], current: Repo, title = 'Repository'): Promise<Repo | undefined> {
  const picked = await vscode.window.showQuickPick(
    repos.map(r => ({
      label: `${r === current ? '$(check)' : '$(repo)'} ${r.label}`,
      description: headText(r),
      repo: r
    })),
    { title, placeHolder: 'Pick a repository', matchOnDescription: true }
  );
  return picked?.repo;
}

/** A repository's branch the way VS Code writes it: an asterisk for uncommitted work. */
export function headText(r: Repo): string {
  const changed = r.dirty + r.staged + r.conflicts > 0;
  return `${r.head ?? r.detachedAt ?? 'detached'}${changed ? '*' : ''}`;
}

/** For tests only. */
export const branchRowForTest = branchRow;
