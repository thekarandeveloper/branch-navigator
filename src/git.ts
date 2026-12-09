import { execFile } from 'child_process';
import * as vscode from 'vscode';

export interface GitResult { stdout: string; stderr: string; code: number; }

export class GitError extends Error {
  constructor(message: string, readonly result: GitResult) { super(message); }
}

export const log = vscode.window.createOutputChannel('Branch Navigator', { log: true });

/** Write to the output channel, quietly doing nothing once it is closed (the extension is restarting). */
function note(line: string) {
  try { log.appendLine(line); } catch { /* channel closed */ }
}

/** Run git in a repository. No shell, so a branch name is never re-parsed. */
export function git(cwd: string, args: string[], opts: { allowFail?: boolean } = {}): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    note(`$ git ${args.join(' ')}   (${cwd})`);
    execFile('git', args, {
      cwd, maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }
    }, (err, stdout, stderr) => {
      const code = err && typeof (err as any).code === 'number' ? (err as any).code : err ? 1 : 0;
      const result: GitResult = { stdout: stdout.toString(), stderr: stderr.toString(), code };
      if (code !== 0) {
        note(`  exit ${code}: ${result.stderr.trim()}`);
        if (!opts.allowFail) { return reject(new GitError(result.stderr.trim() || `git ${args[0]} failed`, result)); }
      }
      resolve(result);
    });
  });
}

export async function gitLines(cwd: string, args: string[]): Promise<string[]> {
  return (await git(cwd, args)).stdout.split('\n').map(l => l.trim()).filter(Boolean);
}
