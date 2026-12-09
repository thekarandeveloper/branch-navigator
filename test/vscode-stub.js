const values = {
  grouped: true, collapseSingleFolders: true, showRemoteBranches: true, recentCount: 5,
  protectedBranches: ['main', 'master', 'develop', 'release/*'], lowercase: false, maxLength: 100,
  validationPattern: '', checkoutOnCreate: true, noTrack: true
};
class Emitter { constructor(){ this.event = () => ({ dispose(){} }); } fire(){} }
module.exports = {
  __values: values,
  workspace: {
    getConfiguration: () => ({ get: k => values[k] }),
    fs: { stat: async () => { throw new Error('no'); } }
  },
  Uri: { file: p => ({ fsPath: p }), from: o => ({ ...o, toString: () => JSON.stringify(o) }) },
  ThemeIcon: class { constructor(id, color) { this.id = id; this.color = color; } },
  ThemeColor: class { constructor(id) { this.id = id; } },
  MarkdownString: class { constructor(){ this.value = ''; } appendMarkdown(s){ this.value += s; return this; } },
  TreeItem: class { constructor(label, state){ this.label = label; this.collapsibleState = state; } },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  EventEmitter: Emitter,
  window: { createOutputChannel: () => ({ appendLine(){} }) },
  QuickPickItemKind: { Separator: -1, Default: 0 },
  extensions: { getExtension: () => undefined }
};
