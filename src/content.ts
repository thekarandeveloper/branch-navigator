import * as vscode from 'vscode';
import { git } from './git';

export const SCHEME = 'branch-navigator';

/**
 * Read-only documents: a file as a branch has it, and the compare report.
 * branch-navigator:/<label>?root=<root>&rev=<rev>&path=<path>
 */
export class ContentProvider implements vscode.TextDocumentContentProvider {
  private reports = new Map<string, string>();
  private emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const params = new URLSearchParams(uri.query);
    const report = this.reports.get(uri.toString());
    if (report !== undefined) { return report; }

    const root = params.get('root');
    const rev = params.get('rev');
    const file = params.get('path');
    if (!root || !rev || !file) { return ''; }

    const r = await git(root, ['show', `${rev}:${file}`], { allowFail: true });
    return r.code === 0 ? r.stdout : '';
  }

  fileUri(root: string, rev: string, file: string): vscode.Uri {
    const name = file.split('/').pop() ?? file;
    return vscode.Uri.from({
      scheme: SCHEME,
      path: `/${rev}/${name}`,
      query: new URLSearchParams({ root, rev, path: file }).toString()
    });
  }

  reportUri(title: string, body: string): vscode.Uri {
    const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${title}`, query: `report=${Date.now()}` });
    this.reports.set(uri.toString(), body);
    this.emitter.fire(uri);
    return uri;
  }
}
