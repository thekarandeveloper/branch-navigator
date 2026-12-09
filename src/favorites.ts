import * as vscode from 'vscode';

const KEY = 'branchNavigator.favorites';

/** Starred branches, kept per repository for this workspace. */
export class Favorites {
  private map: Record<string, string[]>;
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  constructor(private memento: vscode.Memento) {
    this.map = memento.get<Record<string, string[]>>(KEY) ?? {};
  }

  has(root: string, name: string): boolean {
    return (this.map[root] ?? []).includes(name);
  }

  list(root: string): string[] {
    return this.map[root] ?? [];
  }

  async toggle(root: string, name: string): Promise<boolean> {
    const current = this.map[root] ?? [];
    const next = current.includes(name) ? current.filter(n => n !== name) : [...current, name];
    this.map[root] = next;
    await this.memento.update(KEY, this.map);
    this.emitter.fire();
    return next.includes(name);
  }

  /** Forget stars for branches that no longer exist. */
  async prune(root: string, live: Set<string>): Promise<void> {
    const current = this.map[root];
    if (!current?.length) { return; }
    const next = current.filter(n => live.has(n));
    if (next.length === current.length) { return; }
    this.map[root] = next;
    await this.memento.update(KEY, this.map);
  }
}
