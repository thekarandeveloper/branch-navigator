import * as vscode from 'vscode';
import * as actions from './actions';
import { BoardState, boardRepo } from './boardModel';
import { Favorites } from './favorites';
import { cachedPullRequest } from './pr';
import { Branch, Repo } from './repo';

export interface BoardHooks {
  host: actions.Host;
  favs: Favorites;
  active: () => Repo | undefined;
  /** The person picked a repository on the board: make it the active one everywhere. */
  choose: (root: string) => void;
  menu: (repo: Repo, branch: Branch) => unknown;
  newBranch: (repo: Repo, from?: string) => unknown;
}

type Message =
  | { t: 'ready' }
  | { t: 'checkout' | 'menu' | 'newFrom' | 'fav' | 'copy'; root: string; k: 'l' | 'r'; r: string }
  | { t: 'new' | 'fetch' | 'sync' | 'push' | 'choose' | 'pr'; root: string };

/** The Branches section of the Source Control sidebar: folders as a grid, branches as a list. */
export class BranchNavigator implements vscode.WebviewViewProvider {
  static readonly id = 'branchNavigator.branches';
  private view?: vscode.WebviewView;
  private queued = false;

  constructor(private readonly extensionUri: vscode.Uri, private readonly hooks: BoardHooks) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.extensionUri, 'out');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage((m: Message) => this.receive(m));
    view.onDidChangeVisibility(() => { if (view.visible) { this.refresh(); } });
  }

  /** Redraw soon. Bursts of git changes become one message. */
  refresh(): void {
    if (!this.view || this.queued) { return; }
    this.queued = true;
    setTimeout(() => {
      this.queued = false;
      if (this.view?.visible) { void this.view.webview.postMessage({ t: 'state', state: this.state() }); }
    }, 60);
  }

  private state(): BoardState {
    const { host, favs, active } = this.hooks;
    return {
      workspace: vscode.workspace.name,
      active: active()?.root,
      repos: host.repos().map(repo => {
        const pr = repo.head ? cachedPullRequest(repo.root, repo.head) : undefined;
        return boardRepo(repo, {
          busy: actions.isBusy(repo.root),
          favs: favs.list(repo.root),
          pr: pr ? { number: pr.number, state: pr.state, older: pr.relation === 'older' } : undefined
        });
      })
    };
  }

  private async receive(m: Message): Promise<void> {
    if (m.t === 'ready') { this.refresh(); return; }
    const { host, favs } = this.hooks;
    const repo = host.repos().find(r => r.root === m.root);
    if (!repo) { return; }

    switch (m.t) {
      case 'choose': this.hooks.choose(repo.root); return;
      case 'new': await this.hooks.newBranch(repo); return;
      case 'fetch': await actions.fetch(host, repo); return;
      case 'sync': await actions.sync(host, repo); return;
      case 'push': await actions.push(host, repo); return;
      case 'pr': await vscode.commands.executeCommand('branchNavigator.openPullRequest'); return;
    }

    const branch = (m.k === 'l' ? repo.locals : repo.remoteBranches).find(b => b.ref === m.r);
    if (!branch) { return; }
    switch (m.t) {
      case 'checkout':
        if (branch.current) { await this.hooks.menu(repo, branch); }
        else { await actions.checkout(host, repo, branch); }
        return;
      case 'menu': await this.hooks.menu(repo, branch); return;
      case 'newFrom': await this.hooks.newBranch(repo, branch.kind === 'remote' ? branch.ref : branch.name); return;
      case 'fav': await favs.toggle(repo.root, branch.name); return;
      case 'copy':
        await vscode.env.clipboard.writeText(branch.ref);
        void vscode.window.setStatusBarMessage(`$(check) Copied ${branch.ref}`, 2500);
        return;
    }
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = [...Array(24)].map(() => Math.floor(Math.random() * 36).toString(36)).join('');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'board.js'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(media, 'board.css'));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}
