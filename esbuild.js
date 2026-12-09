const esbuild = require('esbuild');
const watch = process.argv.includes('--watch');
const options = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'out/extension.js',
  external: ['vscode'],
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  sourcemap: watch,
  minify: !watch,
  logLevel: 'info'
};
const board = {
  entryPoints: ['src/webview/main.ts'],
  bundle: true,
  outfile: 'out/board.js',
  format: 'iife',
  platform: 'browser',
  target: 'chrome110',
  sourcemap: watch,
  minify: !watch,
  logLevel: 'info'
};
const fs = require('fs');
const copyCss = () => { fs.mkdirSync('out', { recursive: true }); fs.copyFileSync('src/webview/board.css', 'out/board.css'); };
(async () => {
  copyCss();
  if (watch) {
    for (const o of [options, board]) { const ctx = await esbuild.context(o); await ctx.watch(); }
    fs.watchFile('src/webview/board.css', { interval: 300 }, copyCss);
  } else { await Promise.all([esbuild.build(options), esbuild.build(board)]); }
})();
