import { level } from '../boardModel';
import type { BoardBranch, BoardRepo, BoardState } from '../boardModel';

declare function acquireVsCodeApi(): { postMessage(m: unknown): void; getState(): any; setState(s: unknown): void };
const vscode = acquireVsCodeApi();

interface View { scope: 'local' | 'remote'; q: string; paths: Record<string, string[]>; closed: Record<string, boolean> }
const saved = vscode.getState() as Partial<View> | undefined;
const view: View = {
  scope: saved?.scope === 'remote' ? 'remote' : 'local',
  q: typeof saved?.q === 'string' ? saved.q : '',
  paths: saved?.paths ?? {},
  closed: saved?.closed ?? {}
};
let state: BoardState | undefined;

/* ---------- icons: 16px, drawn here so the board needs nothing from outside ---------- */
const svg = (body: string, cls = '') => `<svg class="i ${cls}" viewBox="0 0 16 16" aria-hidden="true">${body}</svg>`;
const S = 'fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"';
const I = {
  folder: svg('<path fill="currentColor" d="M1.5 3.5A1.5 1.5 0 0 1 3 2h3.1c.4 0 .78.16 1.06.44L8.62 3.9H13A1.5 1.5 0 0 1 14.5 5.4v7.1A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5z"/>'),
  branch: svg(`<g ${S}><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5" r="1.5"/><path d="M4.5 5v6M11.5 6.5c0 2.5-2 3-5.6 4.4"/></g>`),
  plus: svg(`<path ${S} d="M8 3v10M3 8h10"/>`),
  more: svg('<g fill="currentColor"><circle cx="3.5" cy="8" r="1.25"/><circle cx="8" cy="8" r="1.25"/><circle cx="12.5" cy="8" r="1.25"/></g>'),
  fetch: svg(`<g ${S}><path d="M8 2.5v7M5 6.8 8 9.8l3-3"/><path d="M3 11.5v1a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-1"/></g>`),
  sync: svg(`<g ${S}><path d="M13 7.5A5 5 0 0 0 3.8 5M3 8.5A5 5 0 0 0 12.2 11"/><path d="M3.5 2.5V5H6M12.5 13.5V11H10"/></g>`),
  search: svg(`<g ${S}><circle cx="7" cy="7" r="4.25"/><path d="M10.2 10.2 13.5 13.5"/></g>`),
  close: svg(`<path ${S} d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>`),
  chev: svg(`<path ${S} d="M6 4l4 4-4 4"/>`),
  down: svg(`<path ${S} d="M4.5 6.5 8 10l3.5-3.5"/>`),
  up: svg(`<path ${S} d="M10 4 6 8l4 4"/>`),
  repo: svg('<path fill="currentColor" d="M4 1.5h8.5a.5.5 0 0 1 .5.5v10a.5.5 0 0 1-.5.5H4.5a1 1 0 0 0 0 2h8a.5.5 0 0 1 0 1h-8A2 2 0 0 1 2.5 13.5v-10A2 2 0 0 1 4 1.5z"/>'),
  star: svg('<path fill="currentColor" d="M8 1.6l1.95 3.95 4.36.63-3.15 3.08.74 4.34L8 11.55 4.1 13.6l.74-4.34-3.15-3.08 4.36-.63z"/>'),
};

/* ---------- helpers ---------- */
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
function ago(unix: number): string {
  const s = Math.max(0, Date.now() / 1000 - unix);
  if (s < 3600) { return `${Math.max(1, Math.round(s / 60))}m`; }
  if (s < 86400) { return `${Math.round(s / 3600)}h`; }
  if (s < 86400 * 14) { return `${Math.round(s / 86400)}d`; }
  if (s < 86400 * 60) { return `${Math.round(s / 86400 / 7)}w`; }
  if (s < 86400 * 365) { return `${Math.round(s / 86400 / 30)}mo`; }
  return `${Math.round(s / 86400 / 365)}y`;
}
function highlight(text: string, q: string): string {
  if (!q) { return esc(text); }
  const at = text.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) { return esc(text); }
  return esc(text.slice(0, at)) + `<mark>${esc(text.slice(at, at + q.length))}</mark>` + esc(text.slice(at + q.length));
}
const save = () => vscode.setState(view);
const post = (m: Record<string, unknown>) => vscode.postMessage(m);
const many = () => (state?.repos.length ?? 0) > 1;
const pathOf = (root: string) => view.paths[root] ?? [];

/** The branches a repository shows in the chosen tab. With several remotes, the remote name is the first folder. */
function scopeBranches(r: BoardRepo): BoardBranch[] {
  if (view.scope === 'local') { return r.locals; }
  if (r.remotes.length === 1) { return r.remotes[0].branches; }
  return r.remotes.flatMap(x => x.branches.map(b => ({ ...b, n: `${x.name}/${b.n}` })));
}

/* ---------- pieces ---------- */
function rowHtml(b: BoardBranch, label: string, q = ''): string {
  const tags: string[] = [];
  if (b.c) { tags.push('<span class="pill">current</span>'); }
  if (b.b) { tags.push(`<span class="num">${b.b}↓</span>`); }
  if (b.a) { tags.push(`<span class="num">${b.a}↑</span>`); }
  const meta: string[] = [];
  if (b.d) { meta.push(`Updated ${ago(b.d)} ago`); }
  if (b.u === 0) { meta.push('(not on remote)'); }
  if (b.u === 2) { meta.push('<span class="warn">(remote gone)</span>'); }
  if (b.h) { meta.push('(checked out)'); }
  const when = b.d ? new Date(b.d * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const tip = `${b.r}\n${b.s}\n${b.w}${when ? ' · ' + when : ''}`;
  return `<div class="row${b.c ? ' current' : ''}" tabindex="0" data-k="${b.k}" data-r="${esc(b.r)}" title="${esc(tip)}">
    <span class="bi">${I.branch}</span>
    <span class="ttext"><span class="tname">${highlight(label, q)}</span><span class="tmeta">${meta.join(' · ')}</span></span>
    <span class="tags">${tags.join('')}</span>
    <span class="acts">
      <button class="ib" data-act="newFrom" title="New branch from ${esc(b.r)}">${I.plus}</button>
      <button class="ib" data-act="menu" title="More actions">${I.more}</button>
    </span>
  </div>`;
}

function section(title: string, icon: string, body: string, count?: number): string {
  return `<div class="sec"><div class="sec-title">${icon}<span>${title}</span>${count !== undefined ? `<span class="count">${count}</span>` : ''}</div>${body}</div>`;
}

function tabsHtml(): string {
  const repos = state?.repos ?? [];
  const local = repos.reduce((n, r) => n + r.locals.length, 0);
  const remote = repos.reduce((n, r) => n + r.remotes.reduce((m, x) => m + x.branches.length, 0), 0);
  const names = [...new Set(repos.flatMap(r => r.remotes.map(x => x.name)))];
  const remoteLabel = names.length === 1 ? names[0] : 'Remote';
  return [{ id: 'local', label: 'Local', count: local }, { id: 'remote', label: remoteLabel, count: remote }]
    .map(t => `<button class="tab${t.id === view.scope ? ' on' : ''}" data-scope="${t.id}">${esc(t.label)}<span class="count">${t.count}</span></button>`).join('');
}

/** A repository's heading: its name and the branch it is on, with new branch and fetch on hover. */
function repoHead(r: BoardRepo, open: boolean, collapsible: boolean, extra = ''): string {
  const on = r.head ?? (r.detached ? `detached at ${r.detached}` : '');
  const dirty = r.changes + r.conflicts > 0 ? '*' : '';
  return `<div class="repo-head${collapsible ? '' : ' fixed'}"${collapsible ? ' data-toggle="1" tabindex="0"' : ''} title="${esc(r.root)}">
    ${collapsible ? `<span class="chev${open ? ' open' : ''}">${I.chev}</span>` : ''}
    <span class="rname">${esc(r.label)}</span>
    <span class="ron">${esc(on)}${dirty}</span>
    ${extra}
    <span class="grow"></span>
    <span class="racts">
      <button class="ib" data-top="new" title="New branch in ${esc(r.label)}">${I.plus}</button>
      <button class="ib${r.busy ? ' spin' : ''}" data-top="fetch" title="Fetch ${esc(r.label)}">${r.busy ? I.sync : I.fetch}</button>
    </span>
  </div>`;
}

function repoBody(r: BoardRepo): string {
  const all = scopeBranches(r);
  const path = pathOf(r.root);
  const atRoot = path.length === 0;
  let out = '';

  if (atRoot && view.scope === 'local') {
    const byName = new Map(r.locals.map(b => [b.n, b]));
    const pinned = r.favs.map(n => byName.get(n)).filter((b): b is BoardBranch => !!b);
    if (pinned.length) { out += section('Pinned', I.star, pinned.map(b => rowHtml(b, b.n)).join('')); }
  }

  if (!atRoot) {
    const parts = [view.scope === 'local' ? 'Local' : 'Remote', ...path];
    out += `<nav class="crumbs"><button class="ib" data-up="1" title="Back">${I.up}</button>${parts.map((p, i) =>
      i === parts.length - 1 ? `<span class="crumb last">${esc(p)}</span>`
        : `<button class="crumb" data-depth="${i}">${esc(p)}</button><span class="sep">${I.chev}</span>`).join('')}</nav>`;
  }

  const { folders, leaves } = level(all, path);
  if (folders.length || leaves.length) {
    const total = folders.reduce((n, f) => n + f.count, 0) + leaves.length;
    const folderCards = folders.map(f =>
      `<button class="tile" data-folder="${esc(f.name)}" title="${esc([...path, f.name].join('/'))}/ · ${f.count} branch${f.count === 1 ? '' : 'es'}">
        <span class="fi">${I.folder}</span>
        <span class="ttext"><span class="tname">${esc(f.name)}</span><span class="tmeta">${f.latest ? `Updated ${ago(f.latest)} ago` : ''}</span></span>
        <span class="tcount">${f.count}</span>
        <span class="go">${I.chev}</span>
      </button>`).join('');
    // One list: folders first, then the branches sitting at this level.
    out += section('Branches', I.branch, `<div class="grid">${folderCards}${leaves.map(b => rowHtml(b, b.n.split('/').pop()!)).join('')}</div>`, total);
  } else { out += `<div class="empty small">No ${view.scope === 'local' ? 'local' : 'remote'} branches.</div>`; }
  return out;
}

function searchHtml(): string {
  const q = view.q.trim();
  const terms = q.toLowerCase().split(/\s+/);
  const first = terms[0];
  let total = 0;
  const blocks: string[] = [];
  for (const r of state?.repos ?? []) {
    const hits = scopeBranches(r).filter(b => terms.every(t => b.n.toLowerCase().includes(t))).sort((a, b) => b.d - a.d);
    if (!hits.length) { continue; }
    total += hits.length;
    const groups = new Map<string, BoardBranch[]>();
    for (const b of hits.slice(0, 200)) {
      const cut = b.n.lastIndexOf('/');
      const folder = cut < 0 ? '' : b.n.slice(0, cut);
      groups.set(folder, [...(groups.get(folder) ?? []), b]);
    }
    const body = [...groups.entries()].map(([folder, list]) =>
      `<div class="group"><button class="group-title" data-path="${esc(folder)}" title="Open ${esc(folder || 'top level')}">
        <span class="fi">${I.folder}</span>
        <span>${highlight(folder || 'top level', first)}</span><span class="count">${list.length}</span></button>
        ${list.map(b => rowHtml(b, b.n.slice(folder ? folder.length + 1 : 0), first)).join('')}</div>`).join('');
    blocks.push(`<section class="repo-group" data-root="${esc(r.root)}">${many() ? repoHead(r, true, false, `<span class="count">${hits.length}</span>`) : ''}<div class="repo-body">${body}</div></section>`);
  }
  if (!blocks.length) { return `<div class="empty">No branch matches “${esc(q)}”.</div>`; }
  return `<div class="sec-title plain"><span>${total} match${total === 1 ? '' : 'es'}${many() ? ` in ${blocks.length} repositor${blocks.length === 1 ? 'y' : 'ies'}` : ''}</span><span class="soft">newest first</span></div>` + blocks.join('');
}

function contentHtml(): string {
  const repos = state?.repos ?? [];
  if (!repos.length) { return '<div class="empty">No git repository is open in this window.</div>'; }
  if (view.q.trim()) { return searchHtml(); }
  return repos.map(r => {
    const open = !view.closed[r.root];
    return `<section class="repo-group" data-root="${esc(r.root)}">${repoHead(r, open, true)}${open ? `<div class="repo-body">${repoBody(r)}</div>` : ''}</section>`;
  }).join('');
}

/* ---------- shell: built once so the search box keeps focus across redraws ---------- */
const app = document.getElementById('app')!;
app.innerHTML = `
  <header id="top"></header>
  <div class="search">${I.search}<input id="q" type="text" placeholder="Search branches in every repository" spellcheck="false" autocomplete="off">
    <button class="ib" id="clear" title="Clear">${I.close}</button></div>
  <div id="tabs" class="tabs"></div>
  <main id="content"></main>`;
const $ = (id: string) => document.getElementById(id)!;
const input = $('q') as HTMLInputElement;
input.value = view.q;

function render(): void {
  const repos = state?.repos ?? [];
  for (const r of repos) {
    const p = pathOf(r.root);
    if (p.length && !scopeBranches(r).some(b => b.n.startsWith(p.join('/') + '/'))) { delete view.paths[r.root]; }
  }
  input.placeholder = many() ? 'Search branches in every repository' : 'Search branches';
  $('clear').style.visibility = view.q ? 'visible' : 'hidden';
  $('top').innerHTML = `<span class="ws" title="${esc(state?.workspace ?? '')}">${esc(state?.workspace ?? 'Branches')}</span>`;
  $('tabs').innerHTML = repos.length ? tabsHtml() : '';
  const scroll = document.scrollingElement?.scrollTop ?? 0;
  $('content').innerHTML = contentHtml();
  if (document.scrollingElement) { document.scrollingElement.scrollTop = scroll; }
  save();
}

function go(root: string, path: string[]): void {
  if (path.length) { view.paths[root] = path; } else { delete view.paths[root]; }
  view.closed[root] = false;
  render();
  const group = document.querySelector<HTMLElement>(`.repo-group[data-root="${CSS.escape(root)}"]`);
  group?.scrollIntoView({ block: 'nearest' });
  group?.querySelector<HTMLElement>('.tile, .row')?.focus({ preventScroll: true });
}

/* ---------- events ---------- */
window.addEventListener('message', e => {
  if (e.data?.t !== 'state') { return; }
  state = e.data.state as BoardState;
  render();
});

const clearSearch = () => { input.value = ''; view.q = ''; render(); };
input.addEventListener('input', () => { view.q = input.value; render(); });
input.addEventListener('keydown', e => {
  if (e.key === 'Escape' && input.value) { clearSearch(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); document.querySelector<HTMLElement>('#content [tabindex], #content .tile')?.focus(); }
});
$('clear').addEventListener('click', () => { clearSearch(); input.focus(); });

const rootOf = (el: HTMLElement) => el.closest<HTMLElement>('[data-root]')?.dataset.root;

function branchMessage(row: HTMLElement, t: string) {
  const root = rootOf(row);
  if (root) { post({ t, root, k: row.dataset.k, r: row.dataset.r }); }
}

document.addEventListener('click', e => {
  const el = e.target as HTMLElement;
  const act = el.closest<HTMLElement>('[data-act]');
  const row = el.closest<HTMLElement>('.row');
  if (act && row) { e.stopPropagation(); branchMessage(row, act.dataset.act!); return; }
  if (row) { branchMessage(row, 'checkout'); return; }

  const tab = el.closest<HTMLElement>('[data-scope]');
  if (tab) { view.scope = tab.dataset.scope as View['scope']; view.paths = {}; render(); return; }

  const root = rootOf(el);
  if (!root) { return; }
  const top = el.closest<HTMLElement>('[data-top]');
  if (top) { e.stopPropagation(); post({ t: top.dataset.top, root }); return; }
  if (el.closest('[data-toggle]')) { view.closed[root] = !view.closed[root]; render(); return; }
  const tile = el.closest<HTMLElement>('[data-folder]');
  if (tile) { go(root, [...pathOf(root), tile.dataset.folder!]); return; }
  const crumb = el.closest<HTMLElement>('[data-depth]');
  if (crumb) { go(root, pathOf(root).slice(0, Number(crumb.dataset.depth))); return; }
  if (el.closest('[data-up]')) { go(root, pathOf(root).slice(0, -1)); return; }
  const group = el.closest<HTMLElement>('[data-path]');
  if (group) {
    input.value = ''; view.q = '';
    go(root, group.dataset.path ? group.dataset.path.split('/') : []);
  }
});

document.addEventListener('contextmenu', e => {
  const row = (e.target as HTMLElement).closest<HTMLElement>('.row');
  if (row) { e.preventDefault(); branchMessage(row, 'menu'); }
});

/* Arrow keys walk headings, folders and rows; Enter opens; Backspace goes up a folder. */
document.addEventListener('keydown', e => {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el === input) { return; }
  const items = [...document.querySelectorAll<HTMLElement>('#content .repo-head[tabindex], #content .tile, #content .row')];
  const at = items.indexOf(el);
  const root = rootOf(el);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (at < 0) { return; }
    e.preventDefault();
    const next = items[at + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) { next.focus(); } else if (e.key === 'ArrowUp') { input.focus(); }
  } else if (e.key === 'Enter' && el.classList.contains('row')) {
    branchMessage(el, e.shiftKey ? 'menu' : 'checkout');
  } else if ((e.key === 'Enter' || e.key === ' ') && el.classList.contains('repo-head') && root) {
    e.preventDefault(); view.closed[root] = !view.closed[root]; render();
    document.querySelector<HTMLElement>(`.repo-group[data-root="${CSS.escape(root)}"] .repo-head`)?.focus();
  } else if (e.key === 'Backspace' && root && pathOf(root).length) {
    go(root, pathOf(root).slice(0, -1));
  } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && e.key !== ' ') {
    input.focus();
  }
});

render();
post({ t: 'ready' });
