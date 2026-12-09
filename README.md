# Branch Navigator

Git branches grouped into folders, across every repository in your workspace. Browse them in a
sidebar, jump to one from a popup, and create new branches that never track the wrong remote.

The model will feel familiar if you have used the branches popup in JetBrains IDEs: branches
named `feature/login` and `feature/payments` live together in a `feature` folder, and you move
through folders instead of scrolling one long list.

![The Branch Navigator sidebar: repositories as groups, folders and branches as cards, and search across every repository](media/screenshots/sidebar.png)

## The sidebar

Open it from the Branch Navigator icon in the activity bar.

- **One search for every repository.** Results are grouped by repository, then by folder,
  newest first.
- **Local and remote in one list.** A branch you have locally appears once and says `local`
  (or `local (not on remote)`); a branch only on the remote names its remote, such as `origin`.
- **One group per repository**, headed by its name and the branch it is on. A `*` means
  uncommitted changes. Click the heading to fold it. Hover it for New Branch and Fetch.
- **Pinned and Recent** at the top of each repository: branches you pinned, then the branch
  you are on and the last three you switched from.
- **Folders and branches as cards.** A folder shows how many branches it holds and when the
  newest one changed. Click it to go in, and use the breadcrumb or Backspace to come back out.
  Each repository remembers where you were.
- **A branch** shows when it was last updated, `(not on remote)` if it was never pushed,
  `(remote gone)` if its remote branch was deleted, and how far ahead or behind it is.

Click a branch to check it out. Hover it for **＋** (new branch from here) and **⋯** (every
other action). Right-click does the same as **⋯**. Arrow keys and Enter work too.

## The popup

Click the branch name in the status bar, or press `Ctrl+Shift+``.

With nothing typed it shows Favourites, then Recent (the branch you are on and the last three
you switched from), then your folders. It works like a folder tree you type through. Type `fea` and only the `feature/` folder is
left. Press Enter, or type the slash, to go inside. A word that is not a folder at this level
finds every branch with that word in its name. While you search, the most recently updated
branch comes first.

Local and remote branches are one list. A branch you have locally appears once and says
`local` beside it (with `(not on remote)` if it was never pushed). A branch that exists only
on the remote names its remote, such as `origin`.

The popup and the status bar follow the repository of the file in the active editor. With no
file open, they follow the repository a file last changed in. The repository button next to the
search switches it by hand until you move to another editor.

The **⋯** menu on any branch:

Checkout · New Branch from here · Checkout and Rebase onto Current · Compare with Current ·
Show Diff with Working Tree · Merge into Current · Rebase Current onto Selected · Update ·
Push · Add to Favourites · Copy Branch Name · Rename · Delete

Checkout just switches. Only when your local changes are in the way does it ask, and then it
offers **Smart Checkout** (stash, switch, restore) or **Force Checkout** (discard the changes,
said plainly).

## Creating a branch

One list, nothing else to set. Type a name and the top row creates it from the project's
default branch (or from the branch you opened it on, with **＋**), then checks it out.

Below it, Local and remote together: type a slash and you walk into that folder, so a new
branch lands next to its siblings. If what you type already matches branches, they are listed
too, and picking one simply checks it out.

A half-written name, one ending in a slash or a dash, is left alone. Once the name is complete
and git would refuse it, the top row says why in a few words and creates nothing.

## Why a new branch will not spoil your remote

A branch made with `git checkout -b mine origin/main` quietly tracks `origin/main`. Months later
a plain `git push` from it can write to main. So Branch Navigator:

- always creates branches with `--no-track`, then reads the upstream back and unsets it if git
  set one anyway
- fetches the base first, so a branch never starts from a stale local `main`
- sets only the branch's own upstream when you publish it
- refuses a name that clashes with an existing ref path (`fix` and `fix/login` cannot both
  exist) before git runs
- never creates, renames or deletes a protected branch
- refuses to push while a branch is behind its upstream
- tells you before deleting whether a branch is merged, and how many of its commits exist
  nowhere else

**Branch Navigator: Check Upstream Tracking** scans every repository for branches that track a
remote branch with a different name, and offers to fix them.

## The status bar

Three items: the branch (with `*` for uncommitted changes), the sync arrows (`2↓ 1↑`, or a
cloud when the branch has never been pushed), and the branch's pull request on GitHub, if it
has one. The sync arrows pull, then push, and spin while they work.

The pull request is found with the [GitHub CLI](https://cli.github.com) (`gh`). It is matched by
the branch's name, then by a number in names like `pr-123`, then by the exact commit. A number in
a name is never trusted on its own: the branch's commit must belong to that pull request. If the
branch is an older copy, the item says `#123 (older)`. Without `gh`, the item simply does not
appear.

To avoid two sets of git items, hide the built-in ones: right-click the status bar and untick
**Source Control**.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `branchNavigator.checkoutOnCreate` | `true` | Check out a new branch right after creating it |
| `branchNavigator.fetchBaseBeforeBranching` | `true` | Fetch the base branch before branching from it |
| `branchNavigator.protectedBranches` | main, master, develop, release/\*, production, prod | Branches that are never created, renamed or deleted (globs allowed) |
| `branchNavigator.showRemoteBranches` | `true` | Show remote branches in the popup |
| `branchNavigator.statusBar` | `true` | Show the status bar items |
| `branchNavigator.lowercase` | `false` | Refuse capital letters in a new branch name |
| `branchNavigator.maxLength` | `100` | Longest branch name allowed |
| `branchNavigator.validationPattern` | empty | A regular expression every new branch name must match |

Every setting can be set per workspace folder, so two repositories in one window can follow
different rules.

## Requirements

- VS Code 1.85 or newer
- Git on your `PATH`
- Optional: the [GitHub CLI](https://cli.github.com), signed in, for the pull request item

## Privacy

Branch Navigator collects nothing and sends nothing anywhere. It runs `git` on your machine,
and `gh` only if you have it installed.

## Contributing

Issues and pull requests are welcome at
[github.com/thekarandeveloper/branch-navigator](https://github.com/thekarandeveloper/branch-navigator).

```
npm install
npm run build
npm test
```

Press F5 to run it in an Extension Development Host.

## License

[MIT](LICENSE)
