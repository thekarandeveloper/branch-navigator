import * as assert from 'assert';
import { createArgs, isBusy, legacyCreateArgs, sync } from '../src/actions';
import { Favorites } from '../src/favorites';
import { numberFromName, relate } from '../src/pr';
import { boardRepo, level } from '../src/boardModel';
import { branchCrumb, branchRowForTest, headText, levelOf, mergeBranches, splitTyped } from '../src/popup';
import { foldersAt, globToRegExp, isHalfTyped, isProtected } from '../src/names';
import { Branch, Repo } from '../src/repo';

let failures = 0;
function check(name: string, fn: () => void) {
  try { fn(); console.log(`  ok   ${name}`); }
  catch (e: any) { failures++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}

function local(name: string, extra: Partial<Branch> = {}): Branch {
  return {
    kind: 'local', ref: name, name, current: false, ahead: 0, behind: 0, gone: false,
    date: 0, sha: 'abc1234', subject: '', author: 'k', ...extra
  };
}
function remote(ref: string): Branch {
  const slash = ref.indexOf('/');
  return {
    kind: 'remote', ref, name: ref.slice(slash + 1), remote: ref.slice(0, slash), current: false,
    ahead: 0, behind: 0, gone: false, date: 0, sha: 'abc1234', subject: '', author: 'k'
  };
}

const repo: Repo = {
  root: '/r', label: 'web-app', head: 'main', ahead: 0, behind: 0, dirty: 0, staged: 0, conflicts: 0,
  remotes: ['origin'], defaultBase: 'main', recent: ['fix/login'],
  locals: [
    local('main', { current: true, upstream: 'origin/main' }),
    local('fix/login'),
    local('fix/deeplink-routing'),
    local('enhancement/tablet-layout'),
    local('alex/design/home/variation')
  ],
  remoteBranches: [remote('origin/main'), remote('origin/fix/login')]
};

const memento = (() => {
  let store: any = {};
  return { get: (k: string, d?: any) => store[k] ?? d, update: async (k: string, v: any) => { store[k] = v; }, keys: () => Object.keys(store) };
})();

console.log('protected branches');
check('exact name', () => assert.strictEqual(isProtected('main'), true));
check('glob', () => assert.strictEqual(isProtected('release/2026-01'), true));
check('ordinary branch', () => assert.strictEqual(isProtected('fix/login'), false));
check('glob does not leak', () => assert.strictEqual(globToRegExp('release/*').test('prerelease/x'), false));

console.log('folder suggestions');
const top = foldersAt(repo.locals, '');
check('top level only, busiest first', () =>
  assert.deepStrictEqual(top.map(f => f.prefix), ['fix/', 'alex/', 'enhancement/']));
check('counts what is inside', () =>
  assert.strictEqual(top.find(f => f.prefix === 'fix/')!.count, 2));
check('a branch with no slash is not a folder', () =>
  assert.ok(!top.some(f => f.prefix === 'main/')));
check('typing letters narrows the top level', () =>
  assert.deepStrictEqual(foldersAt(repo.locals, 'al').map(f => f.prefix), ['alex/']));
check('a finished folder opens the next level', () =>
  assert.deepStrictEqual(foldersAt(repo.locals, 'alex/').map(f => f.prefix), ['alex/design/']));
check('and the level after that', () =>
  assert.deepStrictEqual(foldersAt(repo.locals, 'alex/design/').map(f => f.prefix), ['alex/design/home/']));
check('nothing matching gives nothing', () =>
  assert.deepStrictEqual(foldersAt(repo.locals, 'zzz'), []));
check('local and remote are asked separately', () =>
  assert.deepStrictEqual(foldersAt(repo.remoteBranches, '').map(f => f.prefix), ['fix/']));

console.log('half typed names');
check('a trailing slash says nothing yet', () => assert.strictEqual(isHalfTyped('design/'), true));
check('a trailing dash says nothing yet', () => assert.strictEqual(isHalfTyped('fix/login-'), true));
check('a double slash is still mid typing', () => assert.strictEqual(isHalfTyped('a//b'), true));
check('a finished name is judged', () => assert.strictEqual(isHalfTyped('design/home'), false));

console.log('creating a branch');
for (const [what, build] of [['switch', createArgs], ['checkout', legacyCreateArgs]] as const) {
  check(`${what} never lets the branch track its base`, () => {
    for (const checkoutAfter of [true, false]) {
      const args = build('fix/login', 'origin/main', checkoutAfter);
      assert.ok(args.includes('--no-track'), args.join(' '));
      assert.ok(!args.includes('--track'), args.join(' '));
      assert.ok(!args.includes('-t'), args.join(' '));
    }
  });
}
check('without the tick it makes the branch and stays put', () =>
  assert.deepStrictEqual(createArgs('fix/login', 'origin/main', false),
    ['branch', '--no-track', 'fix/login', 'origin/main']));
check('with the tick it switches', () =>
  assert.deepStrictEqual(createArgs('fix/login', 'origin/main', true),
    ['switch', '-c', 'fix/login', '--no-track', 'origin/main']));

console.log('popup levels, as typed');
const ios = ['main', 'alex/feature/logger', 'alex/feature/compact-mode', 'alex/feature/onboarding',
  'alex/fix/remove-banner', 'design/home'].map(name => ({ name }));
const names = (xs: { name: string }[]) => xs.map(x => x.name);

check('splitting what is typed', () => {
  assert.deepStrictEqual(splitTyped('alex/fix/rem'), { base: 'alex/fix/', partial: 'rem' });
  assert.deepStrictEqual(splitTyped('alex'), { base: '', partial: 'alex' });
});
check('nothing typed: top folders and top branches only', () => {
  const l = levelOf(ios, '');
  assert.deepStrictEqual(l.folders.map(f => f.prefix), ['alex/', 'design/']);
  assert.deepStrictEqual(names(l.leaves), ['main']);
  assert.deepStrictEqual(l.deep, []);
});
check('"alex" shows the alex folder, not every alex branch', () => {
  const l = levelOf(ios, 'alex');
  assert.deepStrictEqual(l.folders.map(f => f.prefix), ['alex/']);
  assert.deepStrictEqual(l.leaves, []);
  assert.deepStrictEqual(l.deep, []);
});
check('"alex/" opens it', () => {
  const l = levelOf(ios, 'alex/');
  assert.deepStrictEqual(l.folders.map(f => f.prefix), ['alex/feature/', 'alex/fix/']);
  assert.deepStrictEqual(l.leaves, []);
});
check('"alex/feature/" lists its branches', () =>
  assert.deepStrictEqual(names(levelOf(ios, 'alex/feature/').leaves),
    ['alex/feature/logger', 'alex/feature/compact-mode', 'alex/feature/onboarding']));
check('letters inside a folder narrow it', () =>
  assert.deepStrictEqual(names(levelOf(ios, 'alex/feature/c').leaves), ['alex/feature/compact-mode']));
check('a word buried in a folder is still found', () => {
  const l = levelOf(ios, 'remove');
  assert.deepStrictEqual(names(l.deep), ['alex/fix/remove-banner']);
});
check('a folder match does not also dump the deep list', () =>
  assert.deepStrictEqual(levelOf(ios, 'kar').deep, []));
check('nothing anywhere gives nothing', () => {
  const l = levelOf(ios, 'zzz');
  assert.deepStrictEqual([l.folders, l.leaves, l.deep], [[], [], []]);
});

console.log('popup rows');
const favsForRows = new Favorites(memento as any);
check('a branch row is one line: no commit message under it', () => {
  const row = branchRowForTest(repo, local('master', { subject: 'Add tablet layout support (#1234)' }), favsForRows);
  assert.strictEqual(row.detail, undefined);
  assert.ok(!String(row.description ?? '').includes('#1234'));
});
check('a starred branch does not repeat the star in its text', () => {
  void favsForRows.toggle('/r', 'master');
  const row = branchRowForTest(repo, local('master'), favsForRows);
  assert.ok(!String(row.description ?? '').includes('\u2605'));
});

console.log('pull request numbers in branch names');
check('pr-2468', () => assert.strictEqual(numberFromName('pr-2468'), 2468));
check('pr2484', () => assert.strictEqual(numberFromName('pr2484'), 2484));
check('pr-2206-review', () => assert.strictEqual(numberFromName('pr-2206-review'), 2206));
check('inside a folder', () => assert.strictEqual(numberFromName('alex/pr-12'), 12));
check('"prefix" is not a PR', () => assert.strictEqual(numberFromName('prefix-123'), undefined));
check('"sprint-5" is not a PR', () => assert.strictEqual(numberFromName('sprint-5'), undefined));
check('an ordinary branch has no number', () => assert.strictEqual(numberFromName('alex/fix/remove-banner'), undefined));

console.log('not on remote');
check('a branch never pushed says so, in brackets', () => {
  const row = branchRowForTest(repo, local('pr-2468'), favsForRows);
  assert.ok(String(row.description ?? '').includes('(not on remote)'));
});
check('a tracked branch does not', () => {
  const row = branchRowForTest(repo, local('main', { upstream: 'origin/main' }), favsForRows);
  assert.ok(!String(row.description ?? '').includes('not on remote'));
});
check('a branch whose remote was deleted says that instead', () => {
  const row = branchRowForTest(repo, local('old', { upstream: 'origin/old', gone: true }), favsForRows);
  const d = String(row.description ?? '');
  assert.ok(d.includes('(remote gone)') && !d.includes('not on remote'));
});

console.log('sidebar board: folders as a grid, branches as a list');
{
  const bs = [{ n: 'alex/fix/a', d: 5 }, { n: 'alex/fix/b', d: 9 }, { n: 'alex/feature/c', d: 7 }, { n: 'master', d: 1 }, { n: 'pr2484', d: 3 }];
  const top = level(bs, []);
  check('top level: one alex folder holding three branches', () => assert.deepStrictEqual(top.folders, [{ name: 'alex', count: 3, latest: 9 }]));
  check('top level: loose branches newest first', () => assert.deepStrictEqual(top.leaves.map(b => b.n), ['pr2484', 'master']));
  const inside = level(bs, ['alex']);
  check('inside alex: fix and feature, alphabetical, with counts', () => assert.deepStrictEqual(inside.folders.map(f => `${f.name}:${f.count}`), ['feature:1', 'fix:2']));
  check('inside alex/fix: two branches, no folders', () => {
    const l = level(bs, ['alex', 'fix']);
    assert.deepStrictEqual([l.folders.length, l.leaves.map(b => b.n)], [0, ['alex/fix/b', 'alex/fix/a']]);
  });
  check('a folder prefix never matches a longer name ("alex" vs "alexx/")', () =>
    assert.strictEqual(level([{ n: 'alexx/a', d: 1 }], ['alex']).leaves.length + level([{ n: 'alexx/a', d: 1 }], ['alex']).folders.length, 0));
  const br = boardRepo({ ...repo, locals: [local('pr-2468'), local('main', { current: true, upstream: 'origin/main' }), local('old', { upstream: 'origin/old', gone: true })],
    remoteBranches: [remote('origin/main'), remote('origin/HEAD')], remotes: ['origin'] } as Repo, { busy: false, favs: ['main', 'deleted'] });
  check('board marks never pushed, tracked and gone', () => assert.deepStrictEqual(br.locals.map(b => b.u), [0, 1, 2]));
  check('board drops origin/HEAD and marks remote branches checked out here', () =>
    assert.deepStrictEqual(br.remotes[0].branches.map(b => [b.n, b.h]), [['main', 1]]));
  check('board pins only branches that still exist', () => assert.deepStrictEqual(br.favs, ['main']));
}

console.log('popup: Local and remote as one list');
{
  const locals = [local('main', { current: true, upstream: 'origin/main', date: 10 }), local('alex/fix/login', { date: 5 }), local('alex/wip', { date: 3 })];
  const remotes = [remote('origin/main'), remote('origin/alex/fix/login'), remote('origin/alex/fix/crash'), remote('origin/HEAD')];
  remotes[1].date = 9; remotes[2].date = 7;
  const m = mergeBranches(locals, remotes);
  check('one row per name, local wins', () =>
    assert.deepStrictEqual(m.map(b => `${b.name}:${b.kind}`).sort(), ['alex/fix/crash:remote', 'alex/fix/login:local', 'alex/wip:local', 'main:local']));
  check('origin/HEAD is dropped', () => assert.ok(!m.some(b => b.name === 'HEAD')));
  check('a local branch takes the newer remote date', () => assert.strictEqual(m.find(b => b.name === 'alex/fix/login')!.date, 9));
  check('folder counts are unique names across both', () =>
    assert.deepStrictEqual(levelOf(m, 'alex/').folders.map(f => `${f.prefix}:${f.count}`), ['alex/fix/:2']));
  check('a local leaf says local', () =>
    assert.ok(String(branchRowForTest(repo, local('alex/wip'), favsForRows).description).startsWith('local')));
  check('a remote-only leaf names its remote, not local', () => {
    const d = String(branchRowForTest(repo, remote('origin/alex/fix/crash'), favsForRows).description);
    assert.ok(d.startsWith('origin') && !d.includes('local'));
  });
}

console.log('pull request proven by commits, not by name');
const prCommits = ['c1', 'c2', 'c3', 'c4'];
check('same head commit is the same code', () => assert.deepStrictEqual(relate('c4', 'c4', prCommits, true, 0), { relation: 'same', distance: 0 }));
check('pr-2206-review: tip is one of the PR commits, 2 newer on GitHub', () =>
  assert.deepStrictEqual(relate('c2', 'c4', prCommits, false, 0), { relation: 'older', distance: 2 }));
check('PR head plus local work is "ahead"', () => assert.deepStrictEqual(relate('x9', 'c4', prCommits, true, 3), { relation: 'ahead', distance: 3 }));
check('a number in the name with unrelated commits is no PR', () => assert.strictEqual(relate('zz', 'c4', prCommits, false, 0), undefined));
check('hovering gives a plus, then three dots, and nothing else', () => {
  for (const b of [local('pr-2468'), local('main', { current: true, upstream: 'origin/main' }), remote('origin/fix/login')]) {
    const row = branchRowForTest(repo, b, favsForRows);
    assert.deepStrictEqual((row.buttons ?? []).map((x: any) => x.id), ['newFrom', 'more']);
  }
});

console.log('menu breadcrumb');
check('a local branch reads as its path', () =>
  assert.strictEqual(branchCrumb('web-app', local('alex/fix/deeplink-routing')),
    'web-app  \u203a  alex  \u203a  fix  \u203a  deeplink-routing'));
check('a remote branch names its remote', () =>
  assert.strictEqual(branchCrumb('web-app', remote('origin/alex/fix/deeplink-routing')),
    'web-app  \u203a  origin  \u203a  alex  \u203a  fix  \u203a  deeplink-routing'));
check('a top level branch is just repo and name', () =>
  assert.strictEqual(branchCrumb('web-app', local('master')), 'web-app  \u203a  master'));

console.log('repository picker');
check('a clean repository is just its branch', () => assert.strictEqual(headText(repo), 'main'));
check('uncommitted work adds an asterisk, nothing else', () =>
  assert.strictEqual(headText({ ...repo, dirty: 2 }), 'main*'));
check('no circles or symbols in the text', () =>
  assert.ok(!/[\u25cf\u26a0\u2022]/.test(headText({ ...repo, dirty: 5, conflicts: 1 }))));

console.log('search order');
const dated = [
  { name: 'lee/deeplinking', date: 100 },
  { name: 'sam/enhancement/search-deeplink', date: 900 },
  { name: 'alex/fix/deeplink-routing', date: 500 },
  { name: 'sam/fix/chat-deeplink-issue', date: 300 }
];
check('search puts the most recently updated branch first', () =>
  assert.deepStrictEqual(levelOf(dated, 'deeplink').deep.map(b => b.name),
    ['sam/enhancement/search-deeplink', 'alex/fix/deeplink-routing', 'sam/fix/chat-deeplink-issue', 'lee/deeplinking']));
check('folders being searched are ordered by their newest branch', () =>
  assert.deepStrictEqual(levelOf(dated, 's').folders.map(f => f.prefix), ['sam/']));
check('browsing a folder without letters keeps its own order', () =>
  assert.deepStrictEqual(levelOf(dated, '').folders.map(f => f.prefix), ['sam/', 'alex/', 'lee/']));

const favs = new Favorites(memento as any);

console.log('favourites');
check('star survives a round trip', async () => {
  void favs.toggle('/r', 'fix/login');
  assert.ok(favs.has('/r', 'fix/login'));
});
check('pruning forgets a deleted branch', async () => {
  void favs.prune('/r', new Set(['main']));
});

async function asyncChecks() {
  console.log('busy, for the spinning icons');
  const idle: Repo = { ...repo, root: '/busy', locals: [] };
  const host: any = { repos: () => [idle], refresh: async () => {}, content: {} };
  const running = sync(host, idle);
  const during = isBusy('/busy');
  await running;
  check('busy while a sync runs', () => assert.strictEqual(during, true));
  check('idle once it is done', () => assert.strictEqual(isBusy('/busy'), false));
  check('other repositories are not marked busy', () => assert.strictEqual(isBusy('/r'), false));
}

asyncChecks().then(() => {
  console.log(failures ? `\n${failures} failing` : '\nall passing');
  process.exit(failures ? 1 : 0);
});
